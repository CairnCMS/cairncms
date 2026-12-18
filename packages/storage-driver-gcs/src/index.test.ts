import { normalizePath } from '@cairncms/utils';
import { Bucket, Storage } from '@google-cloud/storage';
import {
	randDirectoryPath,
	randFilePath,
	randGitBranch as randBucket,
	randGitShortSha as randUnique,
	randNumber,
	randText,
	randUrl,
} from '@ngneat/falso';
import { PassThroughClient } from 'google-auth-library';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DriverGCSConfig } from './index.js';
import { DriverGCS } from './index.js';

vi.mock('@cairncms/utils/node');
vi.mock('@cairncms/utils');
vi.mock('@google-cloud/storage');
vi.mock('node:path');
vi.mock('node:stream/promises');

let sample: {
	config: Required<Pick<DriverGCSConfig, 'root' | 'bucket' | 'apiEndpoint'>>;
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
};

let driver: DriverGCS;

beforeEach(() => {
	sample = {
		config: {
			root: randDirectoryPath(),
			apiEndpoint: randUrl(),
			bucket: randBucket(),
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
			start: randNumber(),
			end: randNumber(),
		},
		stream: new PassThrough(),
		text: randText(),
	};

	driver = new DriverGCS({
		bucket: sample.config.bucket,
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
	beforeEach(() => {
		vi.stubEnv('STORAGE_EMULATOR_HOST', undefined);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test('Defaults root path to empty string', () => {
		expect(driver['root']).toBe('');
	});

	test('Normalizes config path when root is given', () => {
		new DriverGCS({
			bucket: sample.config.bucket,
			root: sample.config.root,
		});

		expect(normalizePath).toHaveBeenCalledWith(sample.config.root, { removeLeading: true });
	});

	test('Gives the client a fallback project ID and leaves credentials to the SDK', () => {
		new DriverGCS({ bucket: sample.config.bucket });

		expect(Storage).toHaveBeenCalledWith({ projectId: 'cairncms' });
	});

	test('Keeps a configured project ID', () => {
		new DriverGCS({ bucket: sample.config.bucket, projectId: 'operator-project' });

		expect(Storage).toHaveBeenCalledWith({ projectId: 'operator-project' });
	});

	test('Passes other configured options through to the client', () => {
		new DriverGCS({ bucket: sample.config.bucket, keyFilename: '/keys/storage.json' } as DriverGCSConfig);

		expect(Storage).toHaveBeenCalledWith({ keyFilename: '/keys/storage.json', projectId: 'cairncms' });
	});

	test.each([
		['a configured endpoint', { apiEndpoint: 'http://127.0.0.1:4443' }, undefined],
		['the standard endpoint, configured explicitly', { apiEndpoint: 'https://storage.googleapis.com' }, undefined],
		['an emulator host', {}, 'http://127.0.0.1:4443'],
		['an empty emulator host', {}, ''],
	])('Sends no credentials to %s', (_label, options, emulatorHost) => {
		if (emulatorHost !== undefined) vi.stubEnv('STORAGE_EMULATOR_HOST', emulatorHost);

		new DriverGCS({ bucket: sample.config.bucket, ...options });

		expect(Storage).toHaveBeenCalledWith({
			...options,
			projectId: 'cairncms',
			authClient: expect.any(PassThroughClient),
		});
	});

	test('Sends credentials to a custom endpoint when the operator opts in', () => {
		const options = { apiEndpoint: 'http://127.0.0.1:4443', useAuthWithCustomEndpoint: true };

		new DriverGCS({ bucket: sample.config.bucket, ...options });

		expect(Storage).toHaveBeenCalledWith({ ...options, projectId: 'cairncms' });
	});

	test('Creates bucket access instance', () => {
		const mockBucket = {};

		const mockStorage = {
			bucket: vi.fn().mockReturnValue(mockBucket),
		} as unknown as Storage;

		vi.mocked(Storage).mockImplementation(function () {
			return mockStorage;
		});

		const driver = new DriverGCS({
			bucket: sample.config.bucket,
		});

		expect(mockStorage.bucket).toHaveBeenCalledWith(sample.config.bucket);
		expect(driver['bucket']).toBe(mockBucket);
	});
});

describe('#fullPath', () => {
	beforeEach(() => {
		driver = new DriverGCS({ bucket: sample.config.bucket });
		driver['root'] = sample.config.root;

		vi.mocked(join).mockReturnValue(sample.path.src);
		vi.mocked(normalizePath).mockReturnValue(sample.path.inputFull);
	});

	test('Returns normalized joined path', () => {
		const result = driver['fullPath'](sample.path.input);

		expect(join).toHaveBeenCalledWith(sample.config.root, sample.path.input);
		expect(normalizePath).toHaveBeenCalledWith(sample.path.src);
		expect(result).toBe(sample.path.inputFull);
	});
});

describe('#file', () => {
	let mockFile: any;

	beforeEach(() => {
		mockFile = {};

		driver['bucket'] = {
			file: vi.fn().mockReturnValue(mockFile),
		} as unknown as Bucket;
	});

	test('Returns file instance', () => {
		const file = driver['file']('/path/to/file');
		expect(file).toBe(mockFile);
	});
});

describe('#read', () => {
	let mockFile: {
		createReadStream: Mock;
	};

	beforeEach(() => {
		mockFile = {
			createReadStream: vi.fn().mockReturnValue(sample.stream),
		};

		driver['file'] = vi.fn().mockReturnValue(mockFile);
	});

	test('Gets file reference', async () => {
		await driver.read(sample.path.input);
		expect(driver['file']).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Returns stream from createReadStream', async () => {
		const stream = await driver.read(sample.path.input);

		expect(stream).toBe(sample.stream);
		expect(mockFile.createReadStream).toHaveBeenCalledOnce();
		expect(mockFile.createReadStream).toHaveBeenCalledWith({});
		expect(mockFile.createReadStream.mock.lastCall?.[0]).toStrictEqual({});
	});

	test('Passes optional range to createReadStream', async () => {
		await driver.read('/path/to/file', { start: sample.range.start, end: undefined });
		expect(mockFile.createReadStream).toHaveBeenCalledWith({ start: sample.range.start, end: undefined });

		await driver.read('/path/to/file', sample.range);
		expect(mockFile.createReadStream).toHaveBeenCalledWith(sample.range);

		await driver.read('/path/to/file', { start: undefined, end: sample.range.end });
		expect(mockFile.createReadStream).toHaveBeenCalledWith({ start: undefined, end: sample.range.end });
	});

	test.each([
		[
			{ start: 0, end: 0 },
			{ start: 0, end: 0 },
		],
		[{ start: undefined, end: 0 }, { end: 0 }],
		[{ start: 0, end: undefined }, { start: 0 }],
		[{ start: 5, end: undefined }, { start: 5 }],
		[{ start: undefined, end: 5 }, { end: 5 }],
	])('passes only the defined bounds of %o', async (range, options) => {
		await driver.read('/path/to/file', range);

		expect(mockFile.createReadStream.mock.lastCall?.[0]).toStrictEqual(options);
	});
});

describe('#write', () => {
	let mockWriteStream: PassThrough;
	let mockCreateWriteStream: Mock;
	let mockSave: Mock;

	let mockFile: {
		createWriteStream: Mock;
		save: Mock;
	};

	beforeEach(() => {
		mockWriteStream = new PassThrough();

		mockCreateWriteStream = vi.fn().mockReturnValue(mockWriteStream);
		mockSave = vi.fn();

		mockFile = {
			createWriteStream: mockCreateWriteStream,
			save: mockSave,
		};

		driver['file'] = vi.fn().mockReturnValue(mockFile);
	});

	test('Gets file reference for filepath', async () => {
		await driver.write(sample.path.input, sample.stream);
		expect(driver['file']).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Pipes read stream into the default resumable upload', async () => {
		await driver.write(sample.path.inputFull, sample.stream);

		expect(mockCreateWriteStream).toHaveBeenCalledWith();
		expect(pipeline).toHaveBeenCalledWith(sample.stream, mockWriteStream);
	});

	test('Destroys the source with the reported error when the upload fails', async () => {
		const source = new PassThrough();

		source.on('error', vi.fn());

		vi.mocked(pipeline).mockImplementation(
			() => new Promise((_resolve, reject) => mockWriteStream.once('error', reject))
		);

		const writing = driver.write(sample.path.input, source);

		mockWriteStream.emit(
			'error',
			Object.assign(new Error('Request to https://storage.example.com/upload?upload_id=session-token failed'), {
				code: 403,
			})
		);

		const message = `Couldn't upload "${sample.path.input}" to Google Cloud Storage (HTTP 403)`;

		await expect(writing).rejects.toThrow(message);
		expect(source.destroyed).toBe(true);
		expect(source.errored?.message).toBe(message);
		expect(Object.keys(source.errored!)).toEqual([]);
	});

	test.each([
		['the error code', { code: 403 }, ' (HTTP 403)'],
		['the response', { response: { status: 503 } }, ' (HTTP 503)'],
		['no HTTP status', { code: 'ECONNRESET' }, ''],
	])('Reports a failed upload by file and %s only', async (_label, fields, suffix) => {
		const sessionUri = 'https://storage.example.com/upload?upload_id=session-token';

		vi.mocked(pipeline).mockRejectedValue(
			Object.assign(new Error(`Request to ${sessionUri} failed`), fields, {
				config: { url: sessionUri, body: Buffer.from('file contents') },
			})
		);

		const failure = await driver.write(sample.path.input, sample.stream).catch((error: Error) => error);

		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toBe(`Couldn't upload "${sample.path.input}" to Google Cloud Storage${suffix}`);
		expect((failure as Error).cause).toBeUndefined();
		expect(JSON.stringify(failure)).not.toContain('session-token');
		expect(Object.keys(failure as Error)).toEqual([]);
	});
});

describe('#delete', () => {
	let mockFile: {
		delete: Mock;
	};

	beforeEach(() => {
		mockFile = {
			delete: vi.fn(),
		};

		driver['file'] = vi.fn().mockReturnValue(mockFile);
	});

	test('Gets file reference', async () => {
		await driver.delete(sample.path.input);
		expect(driver['file']).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Calls delete on file, treating a missing object as deleted', async () => {
		await driver.delete(sample.path.input);

		expect(mockFile.delete).toHaveBeenCalledOnce();
		expect(mockFile.delete).toHaveBeenCalledWith({ ignoreNotFound: true });
	});
});

describe('#stat', () => {
	let mockFile: {
		getMetadata: Mock;
	};

	const updated = '2026-12-18T12:00:00.000Z';

	function metadata(fields: Record<string, unknown>) {
		mockFile.getMetadata.mockResolvedValue([fields]);
	}

	beforeEach(() => {
		mockFile = {
			getMetadata: vi.fn().mockResolvedValue([{ size: '7136', updated }]),
		};

		driver['file'] = vi.fn().mockReturnValue(mockFile);
	});

	test('Gets file reference', async () => {
		await driver.stat(sample.path.input);
		expect(driver['file']).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Calls getMetadata on file', async () => {
		await driver.stat(sample.path.input);

		expect(mockFile.getMetadata).toHaveBeenCalledOnce();
		expect(mockFile.getMetadata).toHaveBeenCalledWith();
	});

	test('Returns the size as a number and the update time as a date', async () => {
		const result = await driver.stat(sample.path.input);

		expect(result).toStrictEqual({ size: 7136, modified: new Date(updated) });
	});

	test('Keeps the size of an empty file', async () => {
		metadata({ size: '0', updated });

		expect(await driver.stat(sample.path.input)).toStrictEqual({ size: 0, modified: new Date(updated) });
	});

	test('Accepts a size that is already a number', async () => {
		metadata({ size: 42, updated });

		expect(await driver.stat(sample.path.input)).toStrictEqual({ size: 42, modified: new Date(updated) });
	});

	test.each([
		['a missing', undefined],
		['a null', null],
		['an empty', ''],
		['a blank', ' '],
		['a negative', '-1'],
		['a fractional', '1.5'],
		['a non-numeric', 'abc'],
		['a hexadecimal', '0x10'],
		['an unsafely large', '9007199254740992'],
		['a negative numeric', -1],
		['a fractional numeric', 1.5],
		['a NaN', Number.NaN],
	])('Rejects %s size', async (_label, size) => {
		metadata({ size, updated });

		await expect(driver.stat(sample.path.input)).rejects.toThrow(`Invalid metadata for "${sample.path.input}"`);
	});

	test.each([
		['a missing', undefined],
		['a null', null],
		['an empty', ''],
		['an unparseable', 'not a date'],
		['a numeric', 0],
	])('Rejects %s update time', async (_label, value) => {
		metadata({ size: '7136', updated: value });

		await expect(driver.stat(sample.path.input)).rejects.toThrow(`Invalid metadata for "${sample.path.input}"`);
	});
});

describe('#exists', () => {
	let mockFile: {
		exists: Mock;
	};

	beforeEach(() => {
		mockFile = {
			exists: vi.fn().mockResolvedValue([true]),
		};

		driver['file'] = vi.fn().mockReturnValue(mockFile);
	});

	test('Gets file reference', async () => {
		driver.exists(sample.path.input);
		expect(driver['file']).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Calls exists on file', async () => {
		driver.exists(sample.path.input);

		expect(mockFile.exists).toHaveBeenCalledOnce();
		expect(mockFile.exists).toHaveBeenCalledWith();
	});

	test('Returns boolean from response array', async () => {
		const result = await driver.exists(sample.path.input);
		expect(result).toBe(true);
	});
});

describe('#move', () => {
	let mockFileSrc: {
		move: Mock;
	};

	let mockFileDest: Record<string, any>;

	beforeEach(() => {
		mockFileSrc = {
			move: vi.fn(),
		};

		mockFileDest = {};

		driver['file'] = vi.fn().mockImplementation((path) => {
			if (path === sample.path.srcFull) return mockFileSrc;
			if (path === sample.path.destFull) return mockFileDest;
			return null;
		});
	});

	test('Gets file references', async () => {
		await driver.move(sample.path.src, sample.path.dest);

		expect(driver['file']).toHaveBeenCalledWith(sample.path.srcFull);
		expect(driver['file']).toHaveBeenCalledWith(sample.path.destFull);
	});

	test('Passes dest file ref to move function', async () => {
		await driver.move(sample.path.src, sample.path.dest);
		expect(mockFileSrc.move).toHaveBeenCalledWith(mockFileDest);
	});
});

describe('#copy', () => {
	let mockFileSrc: {
		copy: Mock;
	};

	let mockFileDest: Record<string, any>;

	beforeEach(() => {
		mockFileSrc = {
			copy: vi.fn(),
		};

		mockFileDest = {};

		driver['file'] = vi.fn().mockImplementation((path) => {
			if (path === sample.path.srcFull) return mockFileSrc;
			if (path === sample.path.destFull) return mockFileDest;
			return null;
		});
	});

	test('Gets file references', async () => {
		await driver.copy(sample.path.src, sample.path.dest);

		expect(driver['file']).toHaveBeenCalledWith(sample.path.srcFull);
		expect(driver['file']).toHaveBeenCalledWith(sample.path.destFull);
	});

	test('Passes dest file ref to copy function', async () => {
		await driver.copy(sample.path.src, sample.path.dest);

		expect(mockFileSrc.copy).toHaveBeenCalledWith(mockFileDest);
	});
});

describe('#list', () => {
	let mockFiles: string[];

	beforeEach(() => {
		mockFiles = randFilePath({ length: randNumber({ min: 1, max: 10 }) });

		driver['fullPath'] = vi.fn().mockImplementation((input) => {
			if (input === sample.path.input) return sample.path.inputFull;

			return '.';
		});

		driver['bucket'] = {
			getFiles: vi.fn(),
		} as unknown as Bucket;

		mockFiles.forEach((file, index) => {
			vi.mocked(driver['bucket'].getFiles).mockResolvedValueOnce([
				[{ name: file }],
				index === mockFiles.length - 1 ? undefined : {},
			] as unknown as void);
		});
	});

	test('Calls getFiles with correct options', async () => {
		await driver.list().next();

		expect(driver['bucket'].getFiles).toHaveBeenCalledWith({
			prefix: '',
			autoPaginate: false,
			maxResults: 500,
		});
	});

	test('Gets full path of optional prefix', async () => {
		await driver.list(sample.path.input).next();

		expect(driver['bucket'].getFiles).toHaveBeenCalledWith({
			prefix: sample.path.inputFull,
			autoPaginate: false,
			maxResults: 500,
		});
	});

	test('Yields all paginated files', async () => {
		const output = [];

		for await (const filepath of driver.list()) {
			output.push(filepath);
		}

		expect(output).toStrictEqual(mockFiles);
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
		const rooted = new DriverGCS({
			bucket: sample.config.bucket,
			...(root === undefined ? {} : { root }),
		});

		rooted['bucket'] = {
			getFiles: vi.fn().mockResolvedValue([[], undefined]),
		} as unknown as Bucket;

		return rooted;
	}

	function listingReturns(rooted: DriverGCS, names: string[]) {
		vi.mocked(rooted['bucket'].getFiles).mockResolvedValue([
			names.map((name) => ({ name })),
			undefined,
		] as unknown as void);
	}

	async function listAll(rooted: DriverGCS, prefix?: string) {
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
		expect(rooted['bucket'].getFiles).toHaveBeenCalledWith(expect.objectContaining({ prefix: prefixed }));
	});

	test.each(roots)('Lists the whole location from its directory for $label', async ({ root, directory }) => {
		const rooted = rootedDriver(root);

		await rooted.list().next();

		expect(rooted['bucket'].getFiles).toHaveBeenCalledWith(expect.objectContaining({ prefix: directory }));
	});

	test('Skips folder markers', async () => {
		const rooted = rootedDriver('uploads');

		listingReturns(rooted, ['uploads/', 'uploads/sub/', 'uploads/abc.png']);

		expect(await listAll(rooted)).toStrictEqual(['abc.png']);
	});
});
