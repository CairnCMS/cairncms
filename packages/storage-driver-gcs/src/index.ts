/// <reference types="node" preserve="true" />

import type { Driver, Range } from '@cairncms/storage';
import { normalizePath } from '@cairncms/utils';
import type { Bucket, CreateReadStreamOptions, File, GetFilesOptions, StorageOptions } from '@google-cloud/storage';
import { Storage } from '@google-cloud/storage';
import type { JWTInput } from 'google-auth-library';
import { JWT, PassThroughClient } from 'google-auth-library';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type DriverGCSConfig = {
	root?: string;
	bucket: string;
	apiEndpoint?: string;
	projectId?: string;
	keyFilename?: string;
	useAuthWithCustomEndpoint?: boolean;
};

// Object requests never carry the project ID, but the SDK resolves one before every request.
const FALLBACK_PROJECT_ID = 'cairncms';

const READ_WRITE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';

/**
 * An upload error naming only the file and the HTTP status. The SDK's own upload errors can carry the request body
 * or the resumable session URI, which works as a credential.
 */
function uploadFailure(filepath: string, error: unknown) {
	const { code, status, response } = (error ?? {}) as {
		code?: unknown;
		status?: unknown;
		response?: { status?: unknown };
	};

	const httpStatus = [response?.status, status, code].find(
		(value) => typeof value === 'number' && value >= 100 && value < 600
	);

	return new Error(`Couldn't upload "${filepath}" to Google Cloud Storage${httpStatus ? ` (HTTP ${httpStatus})` : ''}`);
}

async function serviceAccountKey(keyFilename: string): Promise<JWTInput | undefined> {
	let key: unknown;

	try {
		key = JSON.parse(await readFile(keyFilename, 'utf8'));
	} catch {
		return undefined;
	}

	return typeof key === 'object' && key !== null && (key as JWTInput).type === 'service_account'
		? (key as JWTInput)
		: undefined;
}

export class DriverGCS implements Driver {
	private root: string;
	private bucketName: string;
	private options: Omit<DriverGCSConfig, 'bucket' | 'root'>;
	private bucket: Promise<Bucket> | undefined;

	constructor(config: DriverGCSConfig) {
		const { bucket, root, ...options } = config;

		this.root = root ? normalizePath(root, { removeLeading: true }) : '';
		this.bucketName = bucket;
		this.options = options;
	}

	/**
	 * The bucket client, created on first use so that a broken key file fails only this location's operations. If
	 * creating the client fails, the next operation tries again.
	 */
	private storageBucket(): Promise<Bucket> {
		this.bucket ??= this.storageOptions()
			.then((options) => new Storage(options).bucket(this.bucketName))
			.catch((error: unknown) => {
				this.bucket = undefined;
				throw error;
			});

		return this.bucket;
	}

	/**
	 * The SDK authenticates custom endpoints even when `useAuthWithCustomEndpoint` is false, so an emulator host or any
	 * configured endpoint gets a client that sends no credentials unless the operator opts in. A service account key
	 * file is loaded here, because passing it to the SDK as `keyFilename` prints a deprecation warning.
	 */
	private async storageOptions(): Promise<StorageOptions> {
		const { keyFilename, ...options } = this.options;
		const customEndpoint = typeof process.env['STORAGE_EMULATOR_HOST'] === 'string' || Boolean(options.apiEndpoint);

		if (customEndpoint && options.useAuthWithCustomEndpoint !== true) {
			return { ...options, projectId: options.projectId ?? FALLBACK_PROJECT_ID, authClient: new PassThroughClient() };
		}

		const key = keyFilename ? await serviceAccountKey(keyFilename) : undefined;

		if (!key) {
			return {
				...options,
				...(keyFilename ? { keyFilename } : {}),
				projectId: options.projectId ?? FALLBACK_PROJECT_ID,
			};
		}

		const authClient = new JWT({ scopes: [READ_WRITE_SCOPE] });
		authClient.fromJSON(key);

		return { ...options, projectId: options.projectId ?? key.project_id ?? FALLBACK_PROJECT_ID, authClient };
	}

	private fullPath(filepath: string) {
		return normalizePath(join(this.root, filepath));
	}

	/**
	 * The name prefix shared by every stored file, derived from `fullPath` so it matches the names writes use.
	 */
	private listDirectory() {
		const directory = this.fullPath('');
		if (directory === '.') return '';
		return directory.endsWith('/') ? directory : `${directory}/`;
	}

	private async file(filepath: string) {
		return (await this.storageBucket()).file(filepath);
	}

	async read(filepath: string, range?: Range) {
		const options: CreateReadStreamOptions = {};
		if (range?.start !== undefined) options.start = range.start;
		if (range?.end !== undefined) options.end = range.end;
		return (await this.file(this.fullPath(filepath))).createReadStream(options);
	}

	async write(filepath: string, content: Readable) {
		let sourceError: unknown;
		const onSourceError = (error: unknown) => (sourceError ??= error);

		// The source can fail while the client is created, before pipeline() listens to it.
		content.on('error', onSourceError);

		let file: File;

		try {
			file = await this.file(this.fullPath(filepath));
			if (sourceError) throw uploadFailure(filepath, sourceError);
		} catch (error) {
			content.destroy();
			throw error;
		} finally {
			content.off('error', onSourceError);
		}

		const upload = file.createWriteStream();

		// pipeline() destroys the source with the upload's own error, and callers can read the source's error.
		upload.once('error', (error) => content.destroy(uploadFailure(filepath, error)));

		try {
			await pipeline(content, upload);
		} catch (error) {
			throw uploadFailure(filepath, error);
		}
	}

	async delete(filepath: string) {
		await (await this.file(this.fullPath(filepath))).delete({ ignoreNotFound: true });
	}

	async stat(filepath: string) {
		const [{ size, updated }] = await (await this.file(this.fullPath(filepath))).getMetadata();

		// Number() also accepts blank strings and hexadecimal notation, which aren't valid GCS sizes.
		const bytes =
			typeof size === 'number' || (typeof size === 'string' && String(Number(size)) === size) ? Number(size) : NaN;

		const modified = typeof updated === 'string' && updated !== '' ? new Date(updated) : undefined;

		if (!Number.isSafeInteger(bytes) || bytes < 0 || !modified || Number.isNaN(modified.getTime())) {
			throw new Error(`Invalid metadata for "${filepath}"`);
		}

		return { size: bytes, modified };
	}

	async exists(filepath: string) {
		return (await (await this.file(this.fullPath(filepath))).exists())[0];
	}

	async move(src: string, dest: string) {
		await (await this.file(this.fullPath(src))).move(await this.file(this.fullPath(dest)));
	}

	async copy(src: string, dest: string) {
		await (await this.file(this.fullPath(src))).copy(await this.file(this.fullPath(dest)));
	}

	async *list(prefix = '') {
		const directory = this.listDirectory();
		const bucket = await this.storageBucket();

		let query: GetFilesOptions = {
			prefix: prefix ? this.fullPath(prefix) : directory,
			autoPaginate: false,
			maxResults: 500,
		};

		// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The storage client returns a null next-page query on the last page, despite its type.
		while (query) {
			const [files, nextQuery] = await bucket.getFiles(query);

			for (const file of files) {
				if (file.name.endsWith('/')) continue;
				yield file.name.slice(directory.length);
			}

			query = nextQuery;
		}
	}
}

export default DriverGCS;
