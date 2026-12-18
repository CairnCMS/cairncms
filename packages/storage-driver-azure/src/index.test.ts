import type { BlobUploadCommonResponse, ContainerClient, Pipeline } from '@azure/storage-blob';
import type { Mock } from 'vitest';
import { BlobServiceClient, BlockBlobClient, newPipeline, StorageSharedKeyCredential } from '@azure/storage-blob';
import { normalizePath } from '@cairncms/utils';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi, beforeEach } from 'vitest';
import { DriverAzure } from './index.js';
import type { DriverAzureConfig } from './index.js';
import {
	randAlphaNumeric,
	randDirectoryPath,
	randDomainName,
	randFilePath,
	randGitBranch as randContainer,
	randNumber,
	randPastDate,
	randWord,
	randText,
	randFileType,
	randUrl,
	randGitShortSha as randUnique,
} from '@ngneat/falso';

vi.mock('@cairncms/utils');
vi.mock('@azure/storage-blob');
vi.mock('node:path');

let sample: {
	config: Required<DriverAzureConfig>;
	path: {
		input: string;
		inputFull: string;
		src: string;
		srcFull: string;
		dest: string;
		destFull: string;
	};
	range: {
		start: number;
		end: number;
	};
	stream: PassThrough;
	text: string;
	file: {
		type: string;
		size: number;
		modified: Date;
	};
};

let driver: DriverAzure;

beforeEach(() => {
	sample = {
		config: {
			containerName: randContainer(),
			accountName: randWord(),
			accountKey: randAlphaNumeric({ length: 40 }).join(''),
			root: randDirectoryPath(),
			endpoint: `https://${randDomainName()}`,
		},
		path: {
			input: randUnique() + randFilePath(),
			inputFull: randUnique() + randFilePath(),
			src: randUnique() + randFilePath(),
			srcFull: randUnique() + randFilePath(),
			dest: randUnique() + randFilePath(),
			destFull: randUnique() + randFilePath(),
		},
		range: {
			start: 2,
			end: 6,
		},
		stream: new PassThrough(),
		text: randText(),
		file: {
			type: randFileType(),
			size: randNumber(),
			modified: randPastDate(),
		},
	};

	driver = new DriverAzure({
		containerName: sample.config.containerName,
		accountKey: sample.config.accountKey,
		accountName: sample.config.accountName,
	});

	driver['fullPath'] = vi.fn().mockImplementation((input) => {
		if (input === sample.path.src) return sample.path.srcFull;
		if (input === sample.path.dest) return sample.path.destFull;
		if (input === sample.path.input) return sample.path.inputFull;

		return '';
	});
});

afterEach(() => {
	vi.resetAllMocks();
});

describe('#constructor', () => {
	test('Creates signed credentials', () => {
		expect(StorageSharedKeyCredential).toHaveBeenCalledWith(sample.config.accountName, sample.config.accountKey);
		expect(driver['signedCredentials']).toBeInstanceOf(StorageSharedKeyCredential);
	});

	test('Creates blob service client and sets containerClient', () => {
		const mockSignedCredentials = {} as StorageSharedKeyCredential;

		vi.mocked(StorageSharedKeyCredential).mockImplementationOnce(function () {
			return mockSignedCredentials;
		});

		const mockPipeline = {} as Pipeline;

		vi.mocked(newPipeline).mockReturnValueOnce(mockPipeline);

		const mockContainerClient = {} as ContainerClient;

		const mockBlobServiceClient = {
			getContainerClient: vi.fn().mockReturnValue(mockContainerClient),
		} as unknown as BlobServiceClient;

		vi.mocked(BlobServiceClient).mockImplementation(function () {
			return mockBlobServiceClient;
		});

		const driver = new DriverAzure({
			containerName: sample.config.containerName,
			accountName: sample.config.accountName,
			accountKey: sample.config.accountKey,
		});

		expect(vi.mocked(newPipeline).mock.lastCall![0]).toBe(mockSignedCredentials);

		const [url, pipeline] = vi.mocked(BlobServiceClient).mock.lastCall!;

		expect(url).toBe(`https://${sample.config.accountName}.blob.core.windows.net`);
		expect(pipeline).toBe(mockPipeline);
		expect(driver['pipeline']).toBe(mockPipeline);
		expect(mockBlobServiceClient.getContainerClient).toHaveBeenCalledWith(sample.config.containerName);
		expect(driver['containerClient']).toBe(mockContainerClient);
	});

	describe('Allows overriding endpoint with optional setting', () => {
		test('Creates blob service client and sets containerClient', () => {
			const mockSignedCredentials = {} as StorageSharedKeyCredential;

			vi.mocked(StorageSharedKeyCredential).mockImplementationOnce(function () {
				return mockSignedCredentials;
			});

			const mockPipeline = {} as Pipeline;

			vi.mocked(newPipeline).mockReturnValueOnce(mockPipeline);

			const mockContainerClient = {} as ContainerClient;

			const mockBlobServiceClient = {
				getContainerClient: vi.fn().mockReturnValue(mockContainerClient),
			} as unknown as BlobServiceClient;

			vi.mocked(BlobServiceClient).mockImplementation(function () {
				return mockBlobServiceClient;
			});

			const driver = new DriverAzure({
				containerName: sample.config.containerName,
				accountName: sample.config.accountName,
				accountKey: sample.config.accountKey,
				endpoint: sample.config.endpoint,
			});

			expect(vi.mocked(newPipeline).mock.lastCall![0]).toBe(mockSignedCredentials);

			const [url, pipeline] = vi.mocked(BlobServiceClient).mock.lastCall!;

			expect(url).toBe(sample.config.endpoint);
			expect(pipeline).toBe(mockPipeline);
			expect(driver['pipeline']).toBe(mockPipeline);

			expect(mockBlobServiceClient.getContainerClient).toHaveBeenCalledWith(sample.config.containerName);
			expect(driver['containerClient']).toBe(mockContainerClient);
		});
	});

	test('Defaults root path to empty string', () => {
		expect(driver['root']).toBe('');
	});

	test('Normalizes config path when root is given', () => {
		vi.mocked(normalizePath).mockReturnValue(sample.path.inputFull);

		new DriverAzure({
			containerName: sample.config.containerName,
			accountName: sample.config.accountName,
			accountKey: sample.config.accountKey,
			root: sample.path.input,
		});

		expect(normalizePath).toHaveBeenCalledWith(sample.path.input, { removeLeading: true });
	});
});

describe('#fullPath', () => {
	test('Returns normalized joined path', () => {
		vi.mocked(join).mockReturnValue(sample.path.inputFull);
		vi.mocked(normalizePath).mockReturnValue(sample.path.inputFull);

		const driver = new DriverAzure({
			containerName: sample.config.containerName,
			accountName: sample.config.accountName,
			accountKey: sample.config.accountKey,
		});

		driver['root'] = sample.config.root;

		const result = driver['fullPath'](sample.path.input);

		expect(join).toHaveBeenCalledWith(sample.config.root, sample.path.input);
		expect(normalizePath).toHaveBeenCalledWith(sample.path.inputFull);
		expect(result).toBe(sample.path.inputFull);
	});
});

describe('#read', () => {
	let mockDownload: Mock;

	beforeEach(async () => {
		mockDownload = vi.fn().mockResolvedValue({ readableStreamBody: sample.stream });

		const mockBlobClient = vi.fn().mockReturnValue({
			download: mockDownload,
		});

		driver['containerClient'] = {
			getBlobClient: mockBlobClient,
		} as unknown as ContainerClient;
	});

	test('Uses blobClient at full path', async () => {
		await driver.read(sample.path.input);

		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.input);
		expect(driver['containerClient'].getBlobClient).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Calls download with undefined undefined when no range is passed', async () => {
		await driver.read(sample.path.input);

		expect(mockDownload).toHaveBeenCalledWith(undefined, undefined);
	});

	test('Calls download with offset if start range is provided', async () => {
		await driver.read(sample.path.input, { start: sample.range.start, end: undefined });

		expect(mockDownload).toHaveBeenCalledWith(sample.range.start, undefined);
	});

	test('Calls download with an inclusive count if end range is provided', async () => {
		await driver.read(sample.path.input, { start: undefined, end: sample.range.end });

		expect(mockDownload).toHaveBeenCalledWith(undefined, 7);
	});

	test('Calls download with offset and an inclusive count if start and end ranges are provided', async () => {
		await driver.read(sample.path.input, sample.range);

		expect(mockDownload).toHaveBeenCalledWith(2, 5);
	});

	test('Calls download for one byte when the range starts and ends at zero', async () => {
		await driver.read(sample.path.input, { start: 0, end: 0 });

		expect(mockDownload).toHaveBeenCalledWith(0, 1);
	});

	test('Calls download for one byte when the range ends at zero', async () => {
		await driver.read(sample.path.input, { start: undefined, end: 0 });

		expect(mockDownload).toHaveBeenCalledWith(undefined, 1);
	});

	test('Throws error when no readable stream is returned', async () => {
		mockDownload.mockResolvedValue({ readableStreamBody: undefined });

		try {
			await driver.read(sample.path.input);
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe(`No stream returned for file "${sample.path.input}"`);
		}
	});
});

describe('#write', () => {
	const blobUrl = 'https://account.blob.core.windows.net/container/blob.png';

	let mockBlockBlobClient: Mock;
	let mockPipeline: Pipeline;
	let source: PassThrough;

	beforeEach(() => {
		mockBlockBlobClient = vi.fn().mockReturnValue({ url: blobUrl });
		mockPipeline = {} as Pipeline;
		source = new PassThrough();
		source.end(sample.text);

		driver['containerClient'] = {
			getBlockBlobClient: mockBlockBlobClient,
		} as unknown as ContainerClient;

		driver['pipeline'] = mockPipeline;

		vi.mocked(BlockBlobClient.prototype.uploadStream).mockImplementation(async (stream) => {
			stream.resume();
			return {} as BlobUploadCommonResponse;
		});
	});

	test('Creates the upload client from the blob URL and the shared pipeline', async () => {
		await driver.write(sample.path.input, source);

		expect(mockBlockBlobClient).toHaveBeenCalledWith(sample.path.inputFull);

		const [url, pipeline] = vi.mocked(BlockBlobClient).mock.lastCall!;

		expect(url).toBe(blobUrl);
		expect(pipeline).toBe(mockPipeline);
	});

	test('Uploads stream through uploadStream', async () => {
		await driver.write(sample.path.input, source);

		expect(BlockBlobClient.prototype.uploadStream).toHaveBeenCalledWith(source, undefined, undefined, {
			blobHTTPHeaders: { blobContentType: 'application/octet-stream' },
		});
	});

	test('Allows optional mime type to be set', async () => {
		await driver.write(sample.path.input, source, sample.file.type);

		expect(BlockBlobClient.prototype.uploadStream).toHaveBeenCalledWith(source, undefined, undefined, {
			blobHTTPHeaders: { blobContentType: sample.file.type },
		});
	});
});

describe('#delete', () => {
	let mockDeleteIfExists: Mock;

	beforeEach(() => {
		mockDeleteIfExists = vi.fn().mockResolvedValue(true);

		const mockBlockBlobClient = vi.fn().mockReturnValue({
			deleteIfExists: mockDeleteIfExists,
		});

		driver['containerClient'] = {
			getBlockBlobClient: mockBlockBlobClient,
		} as unknown as ContainerClient;
	});

	test('Uses blobClient at full path', async () => {
		await driver.delete(sample.path.input);

		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.input);
		expect(driver['containerClient'].getBlockBlobClient).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Returns delete result', async () => {
		await driver.delete(sample.path.input);

		expect(mockDeleteIfExists).toHaveBeenCalled();
	});
});

describe('#stat', () => {
	beforeEach(() => {
		const mockGetProperties = vi.fn().mockReturnValue({
			contentLength: sample.file.size,
			lastModified: sample.file.modified,
		});

		const mockBlobClient = vi.fn().mockReturnValue({
			getProperties: mockGetProperties,
		});

		driver['containerClient'] = {
			getBlobClient: mockBlobClient,
		} as unknown as ContainerClient;
	});

	test('Uses blobClient at full path', async () => {
		await driver.stat(sample.path.input);

		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.input);
		expect(driver['containerClient'].getBlobClient).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Returns contentLength/lastModified as size/modified from getProperties', async () => {
		const result = await driver.stat(sample.path.input);

		expect(result).toStrictEqual({
			size: sample.file.size,
			modified: sample.file.modified,
		});
	});
});

describe('#exists', () => {
	let mockExists: Mock;

	beforeEach(() => {
		mockExists = vi.fn().mockResolvedValue(true);

		const mockBlockBlobClient = vi.fn().mockReturnValue({
			exists: mockExists,
		});

		driver['containerClient'] = {
			getBlockBlobClient: mockBlockBlobClient,
		} as unknown as ContainerClient;
	});

	test('Uses blobClient at full path', async () => {
		await driver.exists(sample.path.input);

		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.input);
		expect(driver['containerClient'].getBlockBlobClient).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Returns exists result', async () => {
		const result = await driver.exists(sample.path.input);

		expect(mockExists).toHaveBeenCalled();
		expect(result).toBe(true);
	});
});

describe('#move', () => {
	let mockDeleteIfExists: Mock;
	let mockBlockBlobClient: Mock;

	beforeEach(() => {
		mockDeleteIfExists = vi.fn();

		mockBlockBlobClient = vi.fn().mockReturnValue({
			deleteIfExists: mockDeleteIfExists,
		});

		driver['containerClient'] = {
			getBlockBlobClient: mockBlockBlobClient,
		} as unknown as ContainerClient;

		driver.copy = vi.fn();
	});

	test('Calls #copy with src and dest', async () => {
		await driver.move(sample.path.src, sample.path.dest);

		expect(driver.copy).toHaveBeenCalledWith(sample.path.src, sample.path.dest);
	});

	test('Deletes src file after copy is completed', async () => {
		await driver.move(sample.path.src, sample.path.dest);

		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.src);
		expect(mockBlockBlobClient).toHaveBeenCalledWith(sample.path.srcFull);
		expect(mockDeleteIfExists).toHaveBeenCalledOnce();
	});
});

describe('#copy', () => {
	let mockPollUntilDone: Mock;
	let mockBeginCopyFromUrl: Mock;
	let mockBlockBlobClient: Mock;
	let mockUrl: string;

	beforeEach(() => {
		mockPollUntilDone = vi.fn();

		mockBeginCopyFromUrl = vi.fn().mockResolvedValue({
			pollUntilDone: mockPollUntilDone,
		});

		mockUrl = randUrl();

		mockBlockBlobClient = vi
			.fn()
			.mockReturnValueOnce({
				url: mockUrl,
			})
			.mockReturnValueOnce({
				beginCopyFromURL: mockBeginCopyFromUrl,
			});

		driver['containerClient'] = {
			getBlockBlobClient: mockBlockBlobClient,
		} as unknown as ContainerClient;
	});

	test('Gets BlockBlobClient for src and dest', async () => {
		await driver.copy(sample.path.src, sample.path.dest);

		expect(driver['fullPath']).toHaveBeenCalledTimes(2);
		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.src);
		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.dest);

		expect(mockBlockBlobClient).toHaveBeenCalledTimes(2);
		expect(mockBlockBlobClient).toHaveBeenCalledWith(sample.path.srcFull);
		expect(mockBlockBlobClient).toHaveBeenCalledWith(sample.path.destFull);
	});

	test('Calls beginCopyFromUrl with source url', async () => {
		await driver.copy(sample.path.src, sample.path.dest);

		expect(mockBeginCopyFromUrl).toHaveBeenCalledOnce();
		expect(mockBeginCopyFromUrl).toHaveBeenCalledWith(mockUrl);
	});

	test('Waits for the polling to be done', async () => {
		await driver.copy(sample.path.src, sample.path.dest);

		expect(mockPollUntilDone).toHaveBeenCalledOnce();
	});
});

describe('#list', () => {
	let mockListBlobsFlat: Mock;

	beforeEach(() => {
		mockListBlobsFlat = vi.fn().mockReturnValue([]);

		driver['fullPath'] = vi.fn().mockImplementation((input) => {
			if (input === sample.path.input) return sample.path.inputFull;

			return '.';
		});

		driver['containerClient'] = {
			listBlobsFlat: mockListBlobsFlat,
		} as unknown as ContainerClient;
	});

	test('Uses listBlobsFlat at default empty path', async () => {
		await driver.list().next();

		expect(driver['fullPath']).toHaveBeenCalledWith('');

		expect(mockListBlobsFlat).toHaveBeenCalledWith({
			prefix: '',
		});
	});

	test('Allows for optional prefix', async () => {
		await driver.list(sample.path.input).next();

		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.input);

		expect(mockListBlobsFlat).toHaveBeenCalledWith({
			prefix: sample.path.inputFull,
		});
	});

	test('Returns blob.name for each returned blob', async () => {
		const mockFile = randFilePath();
		mockListBlobsFlat.mockReturnValue([{ name: mockFile }]);

		const output = [];

		for await (const filepath of driver.list()) {
			output.push(filepath);
		}

		expect(output).toStrictEqual([mockFile]);
	});
});

describe('#list with a configured root', () => {
	const roots = [
		{ label: 'uploads', root: 'uploads', directory: 'uploads/', prefixed: 'uploads/abc' },
		{ label: 'uploads/', root: 'uploads/', directory: 'uploads/', prefixed: 'uploads/abc' },
		{ label: '/uploads/', root: '/uploads/', directory: 'uploads/', prefixed: 'uploads/abc' },
		{ label: './uploads', root: './uploads', directory: 'uploads/', prefixed: 'uploads/abc' },
		{ label: '/', root: '/', directory: '/', prefixed: '/abc' },
		{ label: '.', root: '.', directory: '', prefixed: 'abc' },
		{ label: 'no root', root: undefined, directory: '', prefixed: 'abc' },
	];

	beforeEach(async () => {
		const actualPath = await vi.importActual<typeof import('node:path')>('node:path');
		const actualUtils = await vi.importActual<typeof import('@cairncms/utils')>('@cairncms/utils');

		vi.mocked(join).mockImplementation(actualPath.join);
		vi.mocked(normalizePath).mockImplementation(actualUtils.normalizePath);
	});

	function rootedDriver(root: string | undefined) {
		const rooted = new DriverAzure({
			containerName: sample.config.containerName,
			accountKey: sample.config.accountKey,
			accountName: sample.config.accountName,
			...(root === undefined ? {} : { root }),
		});

		rooted['containerClient'] = {
			listBlobsFlat: vi.fn().mockReturnValue([]),
		} as unknown as ContainerClient;

		return rooted;
	}

	function listingReturns(rooted: DriverAzure, names: string[]) {
		vi.mocked(rooted['containerClient'].listBlobsFlat).mockReturnValue(
			names.map((name) => ({ name })) as unknown as ReturnType<ContainerClient['listBlobsFlat']>
		);
	}

	async function listAll(rooted: DriverAzure, prefix?: string) {
		const output: string[] = [];

		for await (const filepath of rooted.list(prefix)) {
			output.push(filepath);
		}

		return output;
	}

	test.each(roots)('Lists stored files relative to the root for $label', async ({ root }) => {
		const rooted = rootedDriver(root);

		listingReturns(rooted, [rooted['fullPath']('abc.png'), rooted['fullPath']('sub/abc.png')]);

		expect(await listAll(rooted)).toStrictEqual(['abc.png', 'sub/abc.png']);
	});

	test.each(roots)('Lists a prefix under the root for $label', async ({ root, prefixed }) => {
		const rooted = rootedDriver(root);

		listingReturns(rooted, [rooted['fullPath']('abc.png'), rooted['fullPath']('abc-replacement.png')]);

		expect(await listAll(rooted, 'abc')).toStrictEqual(['abc.png', 'abc-replacement.png']);
		expect(rooted['containerClient'].listBlobsFlat).toHaveBeenCalledWith({ prefix: prefixed });
	});

	test.each(roots)('Lists the whole location from its directory for $label', async ({ root, directory }) => {
		const rooted = rootedDriver(root);

		await rooted.list().next();

		expect(rooted['containerClient'].listBlobsFlat).toHaveBeenCalledWith({ prefix: directory });
	});

	test('Skips folder markers', async () => {
		const rooted = rootedDriver('uploads');

		listingReturns(rooted, ['uploads/', 'uploads/sub/', 'uploads/abc.png']);

		expect(await listAll(rooted)).toStrictEqual(['abc.png']);
	});
});
