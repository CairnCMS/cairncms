import type { Driver, Range } from '@cairncms/storage';
import { normalizePath } from '@cairncms/utils';
import type { Bucket, CreateReadStreamOptions, GetFilesOptions, StorageOptions } from '@google-cloud/storage';
import { Storage } from '@google-cloud/storage';
import { PassThroughClient } from 'google-auth-library';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type DriverGCSConfig = {
	root?: string;
	bucket: string;
	apiEndpoint?: string;
	projectId?: string;
	useAuthWithCustomEndpoint?: boolean;
};

// Object requests never carry the project ID, but the SDK resolves one before every request.
const FALLBACK_PROJECT_ID = 'cairncms';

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

export class DriverGCS implements Driver {
	private root: string;
	private bucket: Bucket;

	constructor(config: DriverGCSConfig) {
		const { bucket, root, ...storageOptions } = config;

		this.root = root ? normalizePath(root, { removeLeading: true }) : '';

		const storage = new Storage(this.storageOptions(storageOptions));
		this.bucket = storage.bucket(bucket);
	}

	/**
	 * The SDK authenticates custom endpoints even when `useAuthWithCustomEndpoint` is false, so an emulator host or any
	 * configured endpoint gets a client that sends no credentials unless the operator opts in.
	 */
	private storageOptions(options: Omit<DriverGCSConfig, 'bucket' | 'root'>): StorageOptions {
		const customEndpoint = typeof process.env['STORAGE_EMULATOR_HOST'] === 'string' || Boolean(options.apiEndpoint);
		const withoutCredentials = customEndpoint && options.useAuthWithCustomEndpoint !== true;

		return {
			...options,
			projectId: options.projectId ?? FALLBACK_PROJECT_ID,
			...(withoutCredentials ? { authClient: new PassThroughClient() } : {}),
		};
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

	private file(filepath: string) {
		return this.bucket.file(filepath);
	}

	async read(filepath: string, range?: Range) {
		const options: CreateReadStreamOptions = {};
		if (range?.start !== undefined) options.start = range.start;
		if (range?.end !== undefined) options.end = range.end;
		return this.file(this.fullPath(filepath)).createReadStream(options);
	}

	async write(filepath: string, content: Readable) {
		const upload = this.file(this.fullPath(filepath)).createWriteStream();

		// pipeline() destroys the source with the upload's own error, and callers can read the source's error.
		upload.once('error', (error) => content.destroy(uploadFailure(filepath, error)));

		try {
			await pipeline(content, upload);
		} catch (error) {
			throw uploadFailure(filepath, error);
		}
	}

	async delete(filepath: string) {
		await this.file(this.fullPath(filepath)).delete({ ignoreNotFound: true });
	}

	async stat(filepath: string) {
		const [{ size, updated }] = await this.file(this.fullPath(filepath)).getMetadata();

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
		return (await this.file(this.fullPath(filepath)).exists())[0];
	}

	async move(src: string, dest: string) {
		await this.file(this.fullPath(src)).move(this.file(this.fullPath(dest)));
	}

	async copy(src: string, dest: string) {
		await this.file(this.fullPath(src)).copy(this.file(this.fullPath(dest)));
	}

	async *list(prefix = '') {
		const directory = this.listDirectory();

		let query: GetFilesOptions = {
			prefix: prefix ? this.fullPath(prefix) : directory,
			autoPaginate: false,
			maxResults: 500,
		};

		while (query) {
			const [files, nextQuery] = await this.bucket.getFiles(query);

			for (const file of files) {
				if (file.name.endsWith('/')) continue;
				yield file.name.slice(directory.length);
			}

			query = nextQuery;
		}
	}
}

export default DriverGCS;
