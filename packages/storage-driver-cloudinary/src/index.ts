import type { Driver, Range } from '@cairncms/storage';
import { normalizePath, safeLogFragment } from '@cairncms/utils';
import { Blob, Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { extname, join, parse } from 'node:path';
import { Readable } from 'node:stream';
import PQueue from 'p-queue';
import type { RequestInit } from 'undici';
import { fetch, FormData } from 'undici';
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from './constants.js';

type Cloudinary = typeof import('cloudinary').v2;

const API_HOST = 'https://api.cloudinary.com';

const NON_OVERRIDABLE_SETTINGS = ['oauth_token', 'api_proxy', 'cname', 'secure_distribution'] as const;

export type DriverCloudinaryConfig = {
	root?: string;
	cloudName: string;
	apiKey: string;
	apiSecret: string;
	accessMode: 'public' | 'authenticated';
};

export class DriverCloudinary implements Driver {
	private root: string;
	private apiKey: string;
	private apiSecret: string;
	private cloudName: string;
	private accessMode: 'public' | 'authenticated';
	private sdk: Promise<Cloudinary> | undefined;

	constructor(config: DriverCloudinaryConfig) {
		this.root = config.root ? normalizePath(config.root, { removeLeading: true }) : '';
		this.apiKey = config.apiKey;
		this.apiSecret = config.apiSecret;
		this.cloudName = config.cloudName;
		this.accessMode = config.accessMode;
	}

	private fullPath(filepath: string) {
		return normalizePath(join(this.root, filepath), { removeLeading: true });
	}

	/** The SDK parses CLOUDINARY_URL on import. An invalid URL can prevent other storage locations from registering. */
	private async cloudinary(): Promise<Cloudinary> {
		// The SDK fills any credential a call leaves out from its global configuration, which may
		// belong to another account.
		const missing = [
			['cloud name', this.cloudName],
			['API key', this.apiKey],
			['API secret', this.apiSecret],
		]
			.filter(([, value]) => !value)
			.map(([name]) => name);

		if (missing.length > 0) {
			throw new Error(`Cloudinary storage is missing its ${missing.join(', ')}.`);
		}

		this.sdk ??= import('cloudinary').then((module) => module.v2);

		let v2: Cloudinary;

		try {
			v2 = await this.sdk;
		} catch (error) {
			throw new Error(`Can't load the Cloudinary SDK: ${this.describeFailure(error).reason}`);
		}

		const settings = v2.config() as Record<string, unknown>;

		const conflicting =
			NON_OVERRIDABLE_SETTINGS.find((setting) => settings[setting]) ??
			(settings['upload_prefix'] && settings['upload_prefix'] !== API_HOST ? 'upload_prefix' : undefined);

		if (conflicting) {
			throw new Error(
				`Cloudinary storage can't run with the SDK's global "${conflicting}" setting. Remove it from CLOUDINARY_URL or the SDK configuration.`
			);
		}

		return v2;
	}

	private requestOptions(resourceType: 'image' | 'video' | 'raw') {
		return {
			cloud_name: this.cloudName,
			api_key: this.apiKey,
			api_secret: this.apiSecret,
			signature_algorithm: 'sha256' as const,
			secure: true,
			upload_prefix: API_HOST,
			private_cdn: false,
			cdn_subdomain: false,
			secure_cdn_subdomain: false,
			shorten: false,
			use_root_path: false,
			resource_type: resourceType,
			type: 'upload' as const,
		};
	}

	private deliveryOptions(resourceType: 'image' | 'video' | 'raw') {
		return {
			...this.requestOptions(resourceType),
			sign_url: true,
			force_version: false,
			urlAnalytics: false,
			auth_token: false,
			long_url_signature: false,
			dpr: '',
			responsive_width: false,
		};
	}

	/** Cloudinary Admin API errors can contain the API key and secret in request_options.auth. */
	private failure(action: string, filepath: string, error: unknown): Error {
		const { reason, status } = this.describeFailure(error);
		return new Error(`Can't ${action} "${filepath}" in Cloudinary${status}: ${reason}`);
	}

	private describeFailure(error: unknown) {
		const detail = (error as { error?: unknown } | null)?.error ?? error;
		const { message, http_code } = (detail ?? {}) as { message?: unknown; http_code?: unknown };

		let reason = String(message ?? detail ?? 'Unknown error');

		for (const credential of [this.apiKey, this.apiSecret]) {
			if (credential) reason = reason.split(credential).join('--redact--');
		}

		return {
			reason: safeLogFragment(reason, 1024),
			status: typeof http_code === 'number' ? ` (HTTP ${http_code})` : '',
		};
	}

	private withoutExtension(filepath: string) {
		const { dir, name } = parse(filepath);
		return dir ? `${dir}/${name}` : name;
	}

	private toFormUrlEncoded(obj: Record<string, string>, options?: { sort: boolean }) {
		let entries = Object.entries(obj);

		if (options?.sort) {
			entries = entries.sort(([keyA], [keyB]) => keyA.localeCompare(keyB));
		}

		return new URLSearchParams(entries).toString();
	}

	/**
	 * Generate the Cloudinary sha256 signature for the given payload.
	 */
	private getFullSignature(payload: Record<string, string>) {
		const denylist = ['file', 'cloud_name', 'resource_type', 'api_key'];

		const signaturePayload = Object.fromEntries(
			Object.entries(payload).filter(([key]) => denylist.includes(key) === false)
		);

		const signaturePayloadString = this.toFormUrlEncoded(signaturePayload, { sort: true });

		return createHash('sha256')
			.update(signaturePayloadString + this.apiSecret)
			.digest('hex');
	}

	private getTimestamp() {
		return String(new Date().getTime());
	}

	/**
	 * Used to guess what resource type is appropriate for a given filepath.
	 */
	private getResourceType(filepath: string) {
		const fileExtension = extname(filepath);
		if (IMAGE_EXTENSIONS.includes(fileExtension)) return 'image';
		if (VIDEO_EXTENSIONS.includes(fileExtension)) return 'video';
		return 'raw';
	}

	/**
	 * For Cloudinary Admin APIs, the file extension needs to be omitted for images and videos. Raw
	 * on the other hand requires the extension to be present.
	 */
	private getPublicId(filepath: string) {
		const resourceType = this.getResourceType(filepath);
		if (resourceType === 'raw') return filepath;
		return parse(filepath).name;
	}

	/**
	 * Generates the Authorization header value for Cloudinary's basic auth endpoints
	 */
	private getBasicAuth() {
		const creds = `${this.apiKey}:${this.apiSecret}`;
		const base64 = Buffer.from(creds).toString('base64');
		return `Basic ${base64}`;
	}

	async read(filepath: string, range?: Range) {
		const v2 = await this.cloudinary();
		const fullPath = this.fullPath(filepath);
		const resourceType = this.getResourceType(fullPath);

		// A delivery URL's extension selects Cloudinary's output format, so images and videos are
		// requested without one to receive the original bytes.
		const source = resourceType === 'raw' ? fullPath : this.withoutExtension(fullPath);

		let url: string;

		try {
			url = v2.url(source, this.deliveryOptions(resourceType));
		} catch (error) {
			throw this.failure('read', filepath, error);
		}

		const requestInit: RequestInit = { method: 'GET', redirect: 'error' };

		if (range) {
			requestInit.headers = {
				Range: `bytes=${range.start ?? ''}-${range.end ?? ''}`,
			};
		}

		let response;

		try {
			response = await fetch(url, requestInit);
		} catch (error) {
			throw this.failure('read', filepath, error);
		}

		if (response.status >= 400 || !response.body) {
			throw new Error(`Can't read "${filepath}" in Cloudinary (HTTP ${response.status})`);
		}

		return Readable.fromWeb(response.body);
	}

	async stat(filepath: string) {
		const v2 = await this.cloudinary();
		const fullPath = this.fullPath(filepath);

		try {
			const { bytes, created_at } = await v2.uploader.explicit(
				this.getPublicId(fullPath),
				this.requestOptions(this.getResourceType(fullPath))
			);

			return { size: bytes as number, modified: new Date(created_at) };
		} catch (error) {
			throw this.failure('stat', filepath, error);
		}
	}

	async exists(filepath: string) {
		try {
			await this.stat(filepath);
			return true;
		} catch {
			return false;
		}
	}

	async move(src: string, dest: string) {
		const v2 = await this.cloudinary();
		const fullSrc = this.fullPath(src);
		const fullDest = this.fullPath(dest);

		try {
			await v2.uploader.rename(
				this.getPublicId(fullSrc),
				this.getPublicId(fullDest),
				this.requestOptions(this.getResourceType(fullSrc))
			);
		} catch (error) {
			throw this.failure('move', src, error);
		}
	}

	async copy(src: string, dest: string) {
		const stream = await this.read(src);
		await this.write(dest, stream);
	}

	async write(filepath: string, content: Readable) {
		const fullPath = this.fullPath(filepath);
		const resourceType = this.getResourceType(fullPath);

		const uploadParameters = {
			timestamp: this.getTimestamp(),
			api_key: this.apiKey,
			type: 'upload',
			access_mode: this.accessMode,
			public_id: this.getPublicId(fullPath),
		};

		const signature = this.getFullSignature(uploadParameters);

		let currentChunkSize = 0;
		let totalSize = 0;
		let uploaded = 0;
		let error: Error | null = null;

		const queue = new PQueue({ concurrency: 10 });

		const chunks: Buffer[] = [];

		for await (const chunk of content) {
			chunks.push(chunk);
			currentChunkSize += chunk.length;

			// Cloudinary requires each chunk to be at least 5MB. We'll submit the chunk as soon as we
			// reach 5.5MB to be safe
			if (currentChunkSize >= 5.5e6) {
				const uploadChunkParams: Parameters<typeof this.uploadChunk>[0] = {
					resourceType,
					blob: new Blob(chunks),
					bytesOffset: uploaded,
					bytesTotal: -1,
					parameters: {
						signature,
						...uploadParameters,
					},
				};

				queue
					.add(() => this.uploadChunk(uploadChunkParams))
					.catch((err) => {
						error = err;
					});

				uploaded += currentChunkSize;
				currentChunkSize = 0;
				chunks.length = 0; // empty the array of chunks
			}

			totalSize += chunk.length;
		}

		queue
			.add(() =>
				this.uploadChunk({
					resourceType,
					blob: new Blob(chunks),
					bytesOffset: uploaded,
					bytesTotal: totalSize,
					parameters: {
						signature,
						...uploadParameters,
					},
				})
			)
			.catch((err) => {
				error = err;
			});

		await queue.onIdle();

		if (error) {
			throw new Error(`Can't upload file "${filepath}": ${(error as Error).message}`, { cause: error });
		}
	}

	private async uploadChunk({
		resourceType,
		blob,
		bytesOffset,
		bytesTotal,
		parameters,
	}: {
		resourceType: string;
		blob: Blob;
		bytesOffset: number;
		bytesTotal: number;
		parameters: {
			timestamp: string;
			[key: string]: string;
		};
	}) {
		const formData = new FormData();

		formData.set('file', blob);

		for (const [key, value] of Object.entries(parameters)) {
			formData.set(key, value);
		}

		const response = await fetch(`https://api.cloudinary.com/v1_1/${this.cloudName}/${resourceType}/upload`, {
			method: 'POST',
			body: formData,
			headers: {
				// X-Unique-Upload-Id and Content-Range are required by Cloudinary's chunked upload protocol.
				'X-Unique-Upload-Id': parameters.timestamp,
				'Content-Range': `bytes ${bytesOffset}-${bytesOffset + blob.size - 1}/${bytesTotal}`,
			},
		});

		if (response.status >= 400) {
			const responseData = (await response.json()) as { error?: { message?: string } };
			throw new Error(responseData?.error?.message ?? 'Unknown');
		}
	}

	async delete(filepath: string) {
		const v2 = await this.cloudinary();
		const fullPath = this.fullPath(filepath);

		try {
			await v2.uploader.destroy(this.getPublicId(fullPath), this.requestOptions(this.getResourceType(fullPath)));
		} catch (error) {
			throw this.failure('delete', filepath, error);
		}
	}

	async *list(prefix = '') {
		const fullPath = this.fullPath(prefix);
		const publicId = this.getPublicId(fullPath);

		let nextCursor = '';

		do {
			const response = await fetch(
				`https://api.cloudinary.com/v1_1/${this.cloudName}/resources/search?expression=${publicId}*&next_cursor=${nextCursor}`,
				{
					method: 'GET',
					headers: {
						Authorization: this.getBasicAuth(),
					},
				}
			);

			const json = (await response.json()) as {
				next_cursor: string;
				resources: {
					public_id: string;
				}[];
			};

			if (response.status >= 400) {
				const responseData = (await response.json()) as { error?: { message?: string } };
				throw new Error(`Can't list for prefix "${prefix}": ${responseData?.error?.message ?? 'Unknown'}`);
			}

			nextCursor = json.next_cursor;

			for (const file of json.resources) {
				yield file.public_id;
			}
		} while (nextCursor);
	}
}

export default DriverCloudinary;
