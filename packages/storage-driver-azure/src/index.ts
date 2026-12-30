/// <reference types="node" preserve="true" />

import type {
	BlockBlobStageBlockOptions,
	BlockBlobStageBlockResponse,
	HttpRequestBody,
	Pipeline,
} from '@azure/storage-blob';
import {
	BlobServiceClient,
	BlockBlobClient,
	ContainerClient,
	newPipeline,
	StorageSharedKeyCredential,
} from '@azure/storage-blob';
import type { Driver, Range } from '@cairncms/storage';
import { normalizePath } from '@cairncms/utils';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

export type DriverAzureConfig = {
	containerName: string;
	accountName: string;
	accountKey: string;
	root?: string;
	endpoint?: string;
};

/**
 * The client for one upload. When `uploadStream` fails, it neither cancels nor waits for the block uploads it has
 * already started, so every block goes through here to be cancelled and awaited.
 */
class UploadClient extends BlockBlobClient {
	private controller = new AbortController();
	private pending = new Set<Promise<BlockBlobStageBlockResponse>>();

	override stageBlock(
		blockId: string,
		body: HttpRequestBody,
		contentLength: number,
		options: BlockBlobStageBlockOptions = {}
	): Promise<BlockBlobStageBlockResponse> {
		const staged = super.stageBlock(blockId, body, contentLength, { ...options, abortSignal: this.controller.signal });

		this.pending.add(staged);

		staged.then(
			() => this.pending.delete(staged),
			() => {
				this.pending.delete(staged);
				this.cancel();
			}
		);

		return staged;
	}

	cancel() {
		this.controller.abort();
	}

	async settled() {
		while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
	}
}

export class DriverAzure implements Driver {
	private containerClient: ContainerClient;
	private signedCredentials: StorageSharedKeyCredential;
	private pipeline: Pipeline;
	private root: string;

	constructor(config: DriverAzureConfig) {
		this.signedCredentials = new StorageSharedKeyCredential(config.accountName, config.accountKey);
		this.pipeline = newPipeline(this.signedCredentials);

		const client = new BlobServiceClient(
			config.endpoint ?? `https://${config.accountName}.blob.core.windows.net`,
			this.pipeline
		);

		this.containerClient = client.getContainerClient(config.containerName);
		this.root = config.root ? normalizePath(config.root, { removeLeading: true }) : '';
	}

	private fullPath(filepath: string) {
		return normalizePath(join(this.root, filepath));
	}

	/**
	 * The blob name prefix shared by every stored file, derived from `fullPath` so it matches the names writes use.
	 */
	private listDirectory() {
		const directory = this.fullPath('');
		if (directory === '.') return '';
		return directory.endsWith('/') ? directory : `${directory}/`;
	}

	async read(filepath: string, range?: Range) {
		const { readableStreamBody } = await this.containerClient
			.getBlobClient(this.fullPath(filepath))
			.download(range?.start, range?.end !== undefined ? range.end - (range.start ?? 0) + 1 : undefined);

		if (!readableStreamBody) {
			throw new Error(`No stream returned for file "${filepath}"`);
		}

		return readableStreamBody as Readable;
	}

	async write(filepath: string, content: Readable, type = 'application/octet-stream') {
		// The SDK's uploader only listens for the source's future events, so it would wait forever on a source that has
		// already failed, or one that closes without an error.
		if (content.readableAborted) {
			await finished(content, { writable: false });
		}

		const client = new UploadClient(
			this.containerClient.getBlockBlobClient(this.fullPath(filepath)).url,
			this.pipeline
		);

		try {
			await Promise.all([
				client.uploadStream(content, undefined, undefined, { blobHTTPHeaders: { blobContentType: type } }),
				finished(content, { writable: false }),
			]);
		} catch (error) {
			content.destroy();
			client.cancel();
			await client.settled();
			throw error;
		}
	}

	async delete(filepath: string) {
		await this.containerClient.getBlockBlobClient(this.fullPath(filepath)).deleteIfExists();
	}

	async stat(filepath: string) {
		const props = await this.containerClient.getBlobClient(this.fullPath(filepath)).getProperties();

		return {
			size: props.contentLength as number,
			modified: props.lastModified as Date,
		};
	}

	async exists(filepath: string) {
		return await this.containerClient.getBlockBlobClient(this.fullPath(filepath)).exists();
	}

	async move(src: string, dest: string) {
		await this.copy(src, dest);
		await this.containerClient.getBlockBlobClient(this.fullPath(src)).deleteIfExists();
	}

	async copy(src: string, dest: string) {
		const source = this.containerClient.getBlockBlobClient(this.fullPath(src));
		const target = this.containerClient.getBlockBlobClient(this.fullPath(dest));

		const poller = await target.beginCopyFromURL(source.url);
		await poller.pollUntilDone();
	}

	async *list(prefix = '') {
		const directory = this.listDirectory();

		const blobs = this.containerClient.listBlobsFlat({
			prefix: prefix ? this.fullPath(prefix) : directory,
		});

		for await (const blob of blobs) {
			if (blob.name.endsWith('/')) continue;
			yield blob.name.slice(directory.length);
		}
	}
}

export default DriverAzure;
