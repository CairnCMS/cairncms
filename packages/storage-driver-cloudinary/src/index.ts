/// <reference types="node" preserve="true" />

import type { Driver, Range } from '@cairncms/storage';
import { normalizePath, safeLogFragment } from '@cairncms/utils';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import type { ClientRequestArgs } from 'node:http';
import { Agent } from 'node:https';
import { extname, join, parse } from 'node:path/posix';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from './constants.js';

type Cloudinary = typeof import('cloudinary').v2;

type SearchPage = {
	resources: { public_id: string; resource_type: string; format?: string }[];
	next_cursor?: string;
};

const SEARCH_SYNTAX = /[!(){}[\]*^~?:\\=&><"\s]/g;

const SEARCH_TIMEOUT = 60_000;

const SEARCH_CONNECT_TIMEOUT = 10_000;

/** The SDK sets a timeout on search requests but never closes a request that reaches it. */
class SearchAgent extends Agent {
	override createConnection(
		options: ClientRequestArgs,
		callback?: (err: Error | null, stream: Duplex) => void
	): Duplex | null | undefined {
		const socket = super.createConnection(options, callback);

		socket?.on('timeout', () => socket.destroy(new Error('Cloudinary did not answer in time.')));

		return socket;
	}
}

const SEARCH_AGENT = new SearchAgent({ timeout: SEARCH_CONNECT_TIMEOUT });

const API_HOST = 'https://api.cloudinary.com';

/** Cloudinary requires every chunk of an upload but the last to be at least 5 MB. */
const PART_SIZE = 5_500_000;

const NON_OVERRIDABLE_SETTINGS = ['oauth_token', 'api_proxy', 'cname', 'secure_distribution'] as const;

export type DriverCloudinaryConfig = {
	root?: string;
	cloudName: string;
	apiKey: string;
	apiSecret: string;
	accessMode?: 'public' | 'authenticated';
};

export class DriverCloudinary implements Driver {
	private root: string;
	private apiKey: string;
	private apiSecret: string;
	private cloudName: string;
	private accessMode: 'public' | 'authenticated' | undefined;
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

	private listDirectory() {
		const directory = this.fullPath('');
		if (directory === '.' || directory === '/') return '';
		return directory.endsWith('/') ? directory : `${directory}/`;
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
			// eslint-disable-next-line preserve-caught-error -- The SDK load error can include credentials from CLOUDINARY_URL.
			throw new Error(`Can't load the Cloudinary SDK: ${this.describeFailure(error).reason}`);
		}

		const settings = v2.config() as Record<string, unknown>;

		const conflicting =
			NON_OVERRIDABLE_SETTINGS.find((setting) => settings[setting] != null) ??
			(settings['upload_prefix'] && settings['upload_prefix'] !== API_HOST ? 'upload_prefix' : undefined);

		if (conflicting) {
			throw new Error(
				`Cloudinary storage can't run with the SDK's global "${conflicting}" setting. Remove it from CLOUDINARY_URL or the SDK configuration.`
			);
		}

		return v2;
	}

	private locationOptions() {
		return {
			cloud_name: this.cloudName,
			api_key: this.apiKey,
			api_secret: this.apiSecret,
			signature_algorithm: 'sha256' as const,
			signature_version: 2,
			secure: true,
			upload_prefix: API_HOST,
			private_cdn: false,
			cdn_subdomain: false,
			secure_cdn_subdomain: false,
			shorten: false,
			use_root_path: false,
			dpr: '',
			responsive_width: false,
		};
	}

	private requestOptions(resourceType: 'image' | 'video' | 'raw') {
		return {
			...this.locationOptions(),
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
		};
	}

	/** Cloudinary Admin API errors can contain the API key and secret in request_options.auth. */
	private failure(action: string, filepath: string, error: unknown): Error {
		const { reason, status } = this.describeFailure(error);
		return new Error(`Can't ${action} "${filepath}" in Cloudinary${status}: ${reason}`);
	}

	private describeFailure(error: unknown) {
		const detail = (error as { error?: unknown } | null)?.error ?? error;
		const { message } = (detail ?? {}) as { message?: unknown };
		const httpStatus = this.httpStatus(error);

		let reason = String(message ?? detail ?? 'Unknown error');

		for (const credential of [this.apiKey, this.apiSecret]) {
			if (credential) reason = reason.split(credential).join('--redact--');
		}

		return {
			reason: safeLogFragment(reason, 1024),
			status: httpStatus === undefined ? '' : ` (HTTP ${httpStatus})`,
		};
	}

	private httpStatus(error: unknown) {
		const detail = (error as { error?: unknown } | null)?.error ?? error;
		const { http_code } = (detail ?? {}) as { http_code?: unknown };
		return typeof http_code === 'number' ? http_code : undefined;
	}

	private withoutExtension(filepath: string) {
		const { dir, name } = parse(filepath);
		return dir ? `${dir}/${name}` : name;
	}

	private getResourceType(filepath: string) {
		return this.typeOfExtension(extname(filepath).toLowerCase());
	}

	/** Files whose image or video extension isn't lowercase can be stored as raw, with the extension in their public ID. */
	private mayBeStoredAsRaw(filepath: string) {
		return this.typeOfExtension(extname(filepath)) !== this.getResourceType(filepath);
	}

	private typeOfExtension(extension: string) {
		if (IMAGE_EXTENSIONS.includes(extension)) return 'image';
		if (VIDEO_EXTENSIONS.includes(extension)) return 'video';
		return 'raw';
	}

	/** Cloudinary public IDs leave the extension off images and videos, and keep it on raw files. */
	private getPublicId(filepath: string, resourceType = this.getResourceType(filepath)) {
		if (resourceType === 'raw') return filepath;
		return this.withoutExtension(filepath);
	}

	private async withRawFallback<T>(
		fullPath: string,
		request: (resourceType: 'image' | 'video' | 'raw') => Promise<T>
	): Promise<T> {
		try {
			return await request(this.getResourceType(fullPath));
		} catch (error) {
			if (this.httpStatus(error) !== 404 || !this.mayBeStoredAsRaw(fullPath)) throw error;
			return await request('raw');
		}
	}

	async read(filepath: string, range?: Range) {
		const v2 = await this.cloudinary();
		const fullPath = this.fullPath(filepath);
		const requestInit: RequestInit = { method: 'GET', redirect: 'error' };

		if (range) {
			requestInit.headers = {
				Range: `bytes=${range.start ?? ''}-${range.end ?? ''}`,
			};
		}

		const fetchAs = async (resourceType: 'image' | 'video' | 'raw') => {
			try {
				// A delivery URL's extension selects Cloudinary's output format, so images and videos are
				// requested by their extensionless public ID to receive the original bytes.
				const url = v2.url(this.getPublicId(fullPath, resourceType), this.deliveryOptions(resourceType));

				return await fetch(url, requestInit);
			} catch (error) {
				throw this.failure('read', filepath, error);
			}
		};

		let response = await fetchAs(this.getResourceType(fullPath));

		if (response.status === 404 && this.mayBeStoredAsRaw(fullPath)) {
			await response.body?.cancel().catch(() => undefined);
			response = await fetchAs('raw');
		}

		if (response.status >= 400 || !response.body) {
			await response.body?.cancel().catch(() => undefined);
			throw new Error(`Can't read "${filepath}" in Cloudinary (HTTP ${response.status})`);
		}

		return Readable.fromWeb(response.body);
	}

	async stat(filepath: string) {
		const v2 = await this.cloudinary();
		const fullPath = this.fullPath(filepath);

		try {
			const { bytes, created_at } = await this.withRawFallback(fullPath, (resourceType) =>
				v2.uploader.explicit(this.getPublicId(fullPath, resourceType), this.requestOptions(resourceType))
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
			await this.withRawFallback(fullSrc, (resourceType) =>
				v2.uploader.rename(
					this.getPublicId(fullSrc, resourceType),
					this.getPublicId(fullDest, resourceType),
					this.requestOptions(resourceType)
				)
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
		try {
			const v2 = await this.cloudinary();
			const fullPath = this.fullPath(filepath);

			const options = {
				...this.requestOptions(this.getResourceType(fullPath)),
				public_id: this.getPublicId(fullPath),
				...(this.accessMode ? { access_mode: this.accessMode } : {}),
			};

			const uploadId = randomUUID();
			const parts: Buffer[] = [];
			let buffered = 0;
			let offset = 0;

			const takePart = () => {
				const pieces: Buffer[] = [];
				let needed = PART_SIZE;

				while (needed > 0) {
					const head = parts[0]!;

					if (head.length <= needed) {
						pieces.push(head);
						parts.shift();
						needed -= head.length;
					} else {
						pieces.push(head.subarray(0, needed));
						parts[0] = head.subarray(needed);
						needed = 0;
					}
				}

				buffered -= PART_SIZE;
				return pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces, PART_SIZE);
			};

			const send = async (part: Buffer, last: boolean) => {
				// A chunk can hold several parts, so the source isn't read again between them.
				if (content.readableAborted) {
					throw content.errored ?? new Error('The upload source closed before it ended.');
				}

				if (offset === 0 && last) {
					await v2.uploader.upload(part, options);
					return;
				}

				await v2.uploader.upload(part, {
					...options,
					x_unique_upload_id: uploadId,
					content_range: `bytes ${offset}-${offset + part.length - 1}/${last ? offset + part.length : -1}`,
				});

				offset += part.length;
			};

			for await (const chunk of content) {
				const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

				parts.push(data);
				buffered += data.length;

				// A full part is sent only once more bytes follow it, so a multipart upload never ends with an empty part.
				while (buffered > PART_SIZE) {
					await send(takePart(), false);
				}
			}

			const lastPart = parts.length === 1 ? parts[0]! : Buffer.concat(parts, buffered);

			parts.length = 0;

			await send(lastPart, true);
		} catch (error) {
			content.destroy();
			throw this.failure('upload', filepath, error);
		}
	}

	async delete(filepath: string) {
		const v2 = await this.cloudinary();
		const fullPath = this.fullPath(filepath);

		const destroy = (resourceType: 'image' | 'video' | 'raw') =>
			v2.uploader.destroy(this.getPublicId(fullPath, resourceType), this.requestOptions(resourceType));

		try {
			let { result } = await destroy(this.getResourceType(fullPath));

			if (result === 'not found' && this.mayBeStoredAsRaw(fullPath)) ({ result } = await destroy('raw'));

			if (result !== 'ok' && result !== 'not found') throw new Error(`Unexpected result "${result}"`);
		} catch (error) {
			throw this.failure('delete', filepath, error);
		}
	}

	async *list(prefix = '') {
		const v2 = await this.cloudinary();
		const directory = this.listDirectory();
		const start = `${directory}${prefix}`;

		let nextCursor: string | undefined;

		do {
			let page: SearchPage;

			try {
				const search = v2.search.instance().fields('format').max_results(500);

				if (start) search.expression(`public_id:${start.replace(SEARCH_SYNTAX, '\\$&')}*`);
				if (nextCursor) search.next_cursor(nextCursor);

				// The SDK's type for execute() leaves out the per-call options its implementation takes.
				page = await (search as unknown as { execute(options: object): Promise<SearchPage> }).execute({
					...this.locationOptions(),
					agent: SEARCH_AGENT,
					timeout: SEARCH_TIMEOUT,
				});
			} catch (error) {
				throw this.failure('list', prefix, error);
			}

			for (const { public_id, resource_type, format } of page.resources) {
				const name = public_id.slice(directory.length);
				yield resource_type === 'raw' || !format ? name : `${name}.${format}`;
			}

			nextCursor = page.next_cursor;
		} while (nextCursor);
	}
}

export default DriverCloudinary;
