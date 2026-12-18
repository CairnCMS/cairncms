import type { Driver, Range } from '@cairncms/storage';
import { normalizePath } from '@cairncms/utils';
import type { Bucket, CreateReadStreamOptions, GetFilesOptions } from '@google-cloud/storage';
import { Storage } from '@google-cloud/storage';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type DriverGCSConfig = {
	root?: string;
	bucket: string;
	apiEndpoint?: string;
};

export class DriverGCS implements Driver {
	private root: string;
	private bucket: Bucket;

	constructor(config: DriverGCSConfig) {
		const { bucket, root, ...storageOptions } = config;

		this.root = root ? normalizePath(root, { removeLeading: true }) : '';

		const storage = new Storage(storageOptions);
		this.bucket = storage.bucket(bucket);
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
		const file = this.file(this.fullPath(filepath));
		const stream = file.createWriteStream({ resumable: false });
		await pipeline(content, stream);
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
