import { normalizePath, safeLogFragment } from '@cairncms/utils';
import {
	rand,
	randAlphaNumeric,
	randDirectoryPath,
	randFilePath,
	randFileType,
	randGitBranch as randCloudName,
	randGitShortSha as randUnique,
	randNumber,
	randPastDate,
	randText,
	randWord,
} from '@ngneat/falso';
import { randomUUID } from 'node:crypto';
import { Agent } from 'node:https';
import { extname, join, parse } from 'node:path/posix';
import { PassThrough, Readable } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from './constants.js';
import type { DriverCloudinaryConfig } from './index.js';
import { DriverCloudinary } from './index.js';

vi.mock('@cairncms/utils/node');
vi.mock('@cairncms/utils');
vi.mock('node:path/posix');
vi.mock('node:crypto');

const fetch = vi.fn<typeof globalThis.fetch>();

vi.stubGlobal('fetch', fetch);

const cloudinary = vi.hoisted(() => ({
	config: vi.fn(),
	url: vi.fn(),
	uploader: { explicit: vi.fn(), rename: vi.fn(), destroy: vi.fn(), upload: vi.fn() },
	search: { instance: vi.fn() },
}));

vi.mock('cloudinary', () => ({ v2: cloudinary }));

let sample: {
	config: Required<DriverCloudinaryConfig>;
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
	resourceType: 'image' | 'video' | 'raw';
	publicId: {
		input: string;
		src: string;
		dest: string;
	};
	signedUrl: string;
};

let driver: DriverCloudinary;

beforeEach(() => {
	sample = {
		config: {
			root: randDirectoryPath(),
			apiKey: randNumber({ length: 15 }).join(''),
			apiSecret: randAlphaNumeric({ length: 27 }).join(''),
			cloudName: randCloudName(),
			accessMode: rand(['public', 'authenticated']),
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
		file: {
			type: randFileType(),
			size: randNumber(),
			modified: randPastDate(),
		},
		resourceType: rand(['image', 'video', 'raw']),
		publicId: {
			input: randUnique() + randFilePath(),
			src: randUnique() + randFilePath(),
			dest: randUnique() + randFilePath(),
		},
		signedUrl: `https://res.cloudinary.com/${randWord()}/${randUnique()}`,
	};

	driver = new DriverCloudinary({
		cloudName: sample.config.cloudName,
		apiKey: sample.config.apiKey,
		apiSecret: sample.config.apiSecret,
		accessMode: sample.config.accessMode,
	});

	driver['fullPath'] = vi.fn().mockImplementation((input) => {
		if (input === sample.path.src) return sample.path.srcFull;
		if (input === sample.path.dest) return sample.path.destFull;
		if (input === sample.path.input) return sample.path.inputFull;

		return '';
	});

	driver['getPublicId'] = vi.fn().mockImplementation((input) => {
		if (input === sample.path.srcFull) return sample.publicId.src;
		if (input === sample.path.destFull) return sample.publicId.dest;
		if (input === sample.path.inputFull) return sample.publicId.input;

		return '';
	});

	driver['getResourceType'] = vi.fn().mockReturnValue(sample.resourceType);

	cloudinary.config.mockReturnValue({});
});

beforeEach(async () => {
	const actualUtils = await vi.importActual<typeof import('@cairncms/utils')>('@cairncms/utils');
	vi.mocked(safeLogFragment).mockImplementation(actualUtils.safeLogFragment);
});

afterEach(() => {
	vi.resetAllMocks();
});

describe('#constructor', () => {
	test('Saves apiKey internally', () => {
		expect(driver['apiKey']).toBe(sample.config.apiKey);
	});

	test('Saves apiSecret internally', () => {
		expect(driver['apiSecret']).toBe(sample.config.apiSecret);
	});

	test('Saves cloudName internally', () => {
		expect(driver['cloudName']).toBe(sample.config.cloudName);
	});

	test('Saves accessMode internally', () => {
		expect(driver['accessMode']).toBe(sample.config.accessMode);
	});

	test('Defaults root to empty string', () => {
		expect(driver['root']).toBe('');
	});

	test('Normalizes config path when root is given', () => {
		vi.mocked(normalizePath).mockReturnValue(sample.path.inputFull);

		new DriverCloudinary({
			cloudName: sample.config.cloudName,
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			root: sample.config.root,
			accessMode: sample.config.accessMode,
		});

		expect(normalizePath).toHaveBeenCalledWith(sample.config.root, { removeLeading: true });
	});
});

describe('#fullPath', () => {
	test('Returns normalized joined path', () => {
		vi.mocked(join).mockReturnValue(sample.path.inputFull);
		vi.mocked(normalizePath).mockReturnValue(sample.path.inputFull);

		const driver = new DriverCloudinary({
			cloudName: sample.config.cloudName,
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			accessMode: sample.config.accessMode,
		});

		driver['root'] = sample.config.root;

		const result = driver['fullPath'](sample.path.input);

		expect(join).toHaveBeenCalledWith(sample.config.root, sample.path.input);
		expect(normalizePath).toHaveBeenCalledWith(sample.path.inputFull, { removeLeading: true });
		expect(result).toBe(sample.path.inputFull);
	});
});

describe('#cloudinary', () => {
	test.each(['oauth_token', 'api_proxy', 'cname', 'secure_distribution'])(
		'Rejects when the SDK holds a global %s, naming the setting but not its value',
		async (setting) => {
			cloudinary.config.mockReturnValue({ [setting]: 'value-from-the-environment' });

			const error = await driver['cloudinary']().catch((err: Error) => err);

			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toContain(`"${setting}"`);
			expect((error as Error).message).not.toContain('value-from-the-environment');
		}
	);

	test('Rejects when the SDK holds another upload_prefix', async () => {
		cloudinary.config.mockReturnValue({ upload_prefix: 'http://elsewhere.example' });

		await expect(driver['cloudinary']()).rejects.toThrow('"upload_prefix"');
	});

	test('Accepts settings each call overrides', async () => {
		cloudinary.config.mockReturnValue({
			upload_prefix: 'https://api.cloudinary.com',
			private_cdn: true,
			cloud_name: 'another-cloud',
			api_key: 'another-key',
		});

		await expect(driver['cloudinary']()).resolves.toBe(cloudinary);
	});

	test.each([
		['cloudName', 'cloud name'],
		['apiKey', 'API key'],
		['apiSecret', 'API secret'],
	] as const)('Rejects before loading the SDK when the %s is missing', async (setting, name) => {
		const incomplete = new DriverCloudinary({ ...sample.config, root: '', [setting]: '' });

		await expect(incomplete['cloudinary']()).rejects.toThrow(`Cloudinary storage is missing its ${name}.`);
		expect(cloudinary.config).not.toHaveBeenCalled();
	});

	test('Names every missing credential', async () => {
		const incomplete = new DriverCloudinary({ ...sample.config, apiKey: '', apiSecret: '' });

		await expect(incomplete['cloudinary']()).rejects.toThrow('Cloudinary storage is missing its API key, API secret.');
	});

	test('Rejects with a plain message when the SDK fails to load', async () => {
		driver['sdk'] = Promise.reject(
			new Error(`Invalid CLOUDINARY_URL protocol for ${sample.config.apiSecret}. URL should begin with 'cloudinary://'`)
		);

		await expect(driver['cloudinary']()).rejects.toThrow(
			`Can't load the Cloudinary SDK: Invalid CLOUDINARY_URL protocol for --redact--. URL should begin with 'cloudinary://'`
		);
	});

	test('Reads the SDK configuration without setting it', async () => {
		await driver['cloudinary']();

		expect(cloudinary.config).toHaveBeenCalledWith();
	});
});

describe('#requestOptions', () => {
	test('Carries the location credentials, SHA-256 signing, the API host, no CDN settings, and no transformation', () => {
		expect(driver['requestOptions']('image')).toStrictEqual({
			cloud_name: sample.config.cloudName,
			api_key: sample.config.apiKey,
			api_secret: sample.config.apiSecret,
			signature_algorithm: 'sha256',
			signature_version: 2,
			secure: true,
			upload_prefix: 'https://api.cloudinary.com',
			private_cdn: false,
			cdn_subdomain: false,
			secure_cdn_subdomain: false,
			shorten: false,
			use_root_path: false,
			dpr: '',
			responsive_width: false,
			resource_type: 'image',
			type: 'upload',
		});
	});
});

describe('#deliveryOptions', () => {
	test('Sets every URL setting the SDK would otherwise read from its global configuration', () => {
		expect(driver['deliveryOptions']('video')).toStrictEqual({
			...driver['requestOptions']('video'),
			sign_url: true,
			force_version: false,
			urlAnalytics: false,
			auth_token: false,
			long_url_signature: false,
		});
	});
});

describe('#failure', () => {
	test('Keeps the operation, path, status, and Cloudinary message of a nested SDK error', () => {
		const error = driver['failure']('delete', 'a.png', {
			request_options: { auth: `${sample.config.apiKey}:${sample.config.apiSecret}` },
			error: { message: 'Resource not found - a', http_code: 404 },
		});

		expect(error.message).toBe(`Can't delete "a.png" in Cloudinary (HTTP 404): Resource not found - a`);
	});

	test('Reads a flat SDK error', () => {
		const error = driver['failure']('stat', 'a.png', { message: 'Invalid Signature', http_code: 401 });

		expect(error.message).toBe(`Can't stat "a.png" in Cloudinary (HTTP 401): Invalid Signature`);
	});

	test('Leaves the status out when there is none', () => {
		const error = driver['failure']('read', 'a.png', new Error('connection reset'));

		expect(error.message).toBe(`Can't read "a.png" in Cloudinary: connection reset`);
	});

	test('Drops the request options and keeps no cause', () => {
		const error = driver['failure']('delete', 'a.png', {
			request_options: { auth: `${sample.config.apiKey}:${sample.config.apiSecret}` },
			error: { message: 'Rate limited', http_code: 420 },
		});

		expect(error.cause).toBeUndefined();
		expect(JSON.stringify({ ...error, message: error.message })).not.toContain(sample.config.apiSecret);
		expect(JSON.stringify({ ...error, message: error.message })).not.toContain(sample.config.apiKey);
	});

	test('Replaces a key or secret that Cloudinary echoes in its message', () => {
		const error = driver['failure']('read', 'a.png', {
			error: { message: `Unknown api_key ${sample.config.apiKey} for ${sample.config.apiSecret}`, http_code: 401 },
		});

		expect(error.message).not.toContain(sample.config.apiKey);
		expect(error.message).not.toContain(sample.config.apiSecret);
		expect(error.message).toContain('Unknown api_key --redact-- for --redact--');
	});

	test('Keeps the message on one line', () => {
		const error = driver['failure']('read', 'a.png', { error: { message: 'first\nsecond', http_code: 400 } });

		expect(error.message).not.toContain('\n');
		expect(error.message).toContain('first?second');
	});

	test('Caps the message at 1,024 characters plus the truncation mark', () => {
		const error = driver['failure']('read', 'a.png', { error: { message: 'x'.repeat(5000), http_code: 400 } });
		const reason = error.message.split(': ').slice(1).join(': ');

		expect(reason).toBe(`${'x'.repeat(1024)}...`);
	});
});

describe('#getResourceType', () => {
	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
			accessMode: sample.config.accessMode,
		});
	});

	test('Returns "image" for extensions contained in the image extensions constant', () => {
		IMAGE_EXTENSIONS.forEach((ext) => {
			vi.mocked(extname).mockReturnValue(ext);
			const result = driver['getResourceType'](sample.path.inputFull);
			expect(extname).toHaveBeenCalledWith(sample.path.inputFull);
			expect(result).toBe('image');
		});
	});

	test('Returns "video" for extensions contained in the video extensions constant', () => {
		VIDEO_EXTENSIONS.forEach((ext) => {
			vi.mocked(extname).mockReturnValue(ext);
			const result = driver['getResourceType'](sample.path.inputFull);
			expect(extname).toHaveBeenCalledWith(sample.path.inputFull);
			expect(result).toBe('video');
		});
	});

	test('Returns "raw" for unknown / other extensions', () => {
		['.txt', '.csv', '.zip', '.TXT', ''].forEach((ext) => {
			vi.mocked(extname).mockReturnValue(ext);
			expect(driver['getResourceType'](sample.path.inputFull)).toBe('raw');
		});
	});

	test.each([
		['.JPG', 'image'],
		['.Png', 'image'],
		['.MOV', 'video'],
		['.Mp4', 'video'],
	])('Classifies %s regardless of case', (ext, resourceType) => {
		vi.mocked(extname).mockReturnValue(ext);
		expect(driver['getResourceType'](sample.path.inputFull)).toBe(resourceType);
	});
});

describe('#mayBeStoredAsRaw', () => {
	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
		});
	});

	test.each([
		['.JPG', true],
		['.Jpg', true],
		['.MOV', true],
		['.jpg', false],
		['.mov', false],
		['.TXT', false],
		['.txt', false],
	])('Returns %s as %s', (ext, expected) => {
		vi.mocked(extname).mockReturnValue(ext);
		expect(driver['mayBeStoredAsRaw'](sample.path.inputFull)).toBe(expected);
	});
});

describe('#getPublicId', () => {
	let mockWithoutExtension: string;

	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
			accessMode: sample.config.accessMode,
		});

		driver['getResourceType'] = vi.fn().mockReturnValue(sample.resourceType);

		mockWithoutExtension = randDirectoryPath();
		driver['withoutExtension'] = vi.fn().mockReturnValue(mockWithoutExtension);
	});

	test('Gets resourceType for given filepath', () => {
		driver['getPublicId'](sample.path.input);
		expect(driver['getResourceType']).toHaveBeenCalledWith(sample.path.input);
	});

	test('Returns original file path if type is raw', () => {
		driver['getResourceType'] = vi.fn().mockReturnValue('raw');
		const publicId = driver['getPublicId'](sample.path.input);
		expect(publicId).toBe(sample.path.input);
	});

	test('Returns the full path without its extension for images and videos', () => {
		driver['getResourceType'] = vi.fn().mockReturnValue(rand(['image', 'video']));
		const publicId = driver['getPublicId'](sample.path.input);
		expect(driver['withoutExtension']).toHaveBeenCalledWith(sample.path.input);
		expect(publicId).toBe(mockWithoutExtension);
	});
});

async function useRealPathFunctions() {
	const actualPath = await vi.importActual<typeof import('node:path/posix')>('node:path/posix');
	const actualUtils = await vi.importActual<typeof import('@cairncms/utils')>('@cairncms/utils');

	vi.mocked(join).mockImplementation(actualPath.join);
	vi.mocked(parse).mockImplementation(actualPath.parse);
	vi.mocked(extname).mockImplementation(actualPath.extname);
	vi.mocked(normalizePath).mockImplementation(actualUtils.normalizePath);
}

function rooted(root: string | undefined) {
	return new DriverCloudinary({
		cloudName: sample.config.cloudName,
		apiKey: sample.config.apiKey,
		apiSecret: sample.config.apiSecret,
		...(root === undefined ? {} : { root }),
	});
}

describe('Public IDs with the real path functions', () => {
	const roots = [
		{ label: 'uploads', root: 'uploads', image: 'uploads/a', raw: 'uploads/a.txt' },
		{ label: 'uploads/', root: 'uploads/', image: 'uploads/a', raw: 'uploads/a.txt' },
		{ label: '/uploads/', root: '/uploads/', image: 'uploads/a', raw: 'uploads/a.txt' },
		{ label: './uploads', root: './uploads', image: 'uploads/a', raw: 'uploads/a.txt' },
		{ label: '/', root: '/', image: 'a', raw: 'a.txt' },
		{ label: '.', root: '.', image: 'a', raw: 'a.txt' },
		{ label: 'no root', root: undefined, image: 'a', raw: 'a.txt' },
	];

	beforeEach(useRealPathFunctions);

	test.each(roots)('Keeps the root in public IDs for $label', ({ root, image, raw }) => {
		const location = rooted(root);

		expect(location['getPublicId'](location['fullPath']('a.png'))).toBe(image);
		expect(location['getPublicId'](location['fullPath']('a.mp4'))).toBe(image);
		expect(location['getPublicId'](location['fullPath']('a.txt'))).toBe(raw);
	});

	test('Keeps nested folders in public IDs', () => {
		const location = rooted('uploads');

		expect(location['getPublicId'](location['fullPath']('sub/a.png'))).toBe('uploads/sub/a');
	});

	test('Stats, deletes, reads, and moves under the root', async () => {
		const location = rooted('uploads');

		cloudinary.uploader.explicit.mockResolvedValue({ bytes: 1, created_at: new Date().toISOString() });
		cloudinary.uploader.destroy.mockResolvedValue({ result: 'ok' });
		cloudinary.uploader.rename.mockResolvedValue({});
		cloudinary.url.mockReturnValue(sample.signedUrl);
		vi.mocked(fetch).mockResolvedValue({ status: 200, body: new ReadableStream() } as Response);

		await location.stat('a.png');
		await location.delete('a.png');
		await location.read('a.png');
		await location.move('a.png', 'b.png');

		expect(cloudinary.uploader.explicit).toHaveBeenCalledWith('uploads/a', location['requestOptions']('image'));
		expect(cloudinary.uploader.destroy).toHaveBeenCalledWith('uploads/a', location['requestOptions']('image'));
		expect(cloudinary.url).toHaveBeenCalledWith('uploads/a', location['deliveryOptions']('image'));

		expect(cloudinary.uploader.rename).toHaveBeenCalledWith(
			'uploads/a',
			'uploads/b',
			location['requestOptions']('image')
		);
	});

	test('Reads a raw file under the root with its extension', async () => {
		const location = rooted('uploads');

		cloudinary.url.mockReturnValue(sample.signedUrl);
		vi.mocked(fetch).mockResolvedValue({ status: 200, body: new ReadableStream() } as Response);

		await location.read('a.txt');

		expect(cloudinary.url).toHaveBeenCalledWith('uploads/a.txt', location['deliveryOptions']('raw'));
	});

	test.each([
		{ file: 'a.png', publicId: 'uploads/a', resourceType: 'image' },
		{ file: 'a.mp4', publicId: 'uploads/a', resourceType: 'video' },
		{ file: 'a.txt', publicId: 'uploads/a.txt', resourceType: 'raw' },
	])('Writes $file under the root', async ({ file, publicId, resourceType }) => {
		const location = rooted('uploads');

		cloudinary.uploader.upload.mockResolvedValue({});

		await location.write(file, Readable.from(['small']));

		expect(cloudinary.uploader.upload.mock.calls[0]![1]).toMatchObject({
			public_id: publicId,
			resource_type: resourceType,
		});
	});
});

describe('Files with uppercase extensions', () => {
	const missing = { message: 'Resource not found - uploads/A', http_code: 404 };
	let location: DriverCloudinary;

	beforeEach(async () => {
		await useRealPathFunctions();
		location = rooted('uploads');
	});

	function delivered(status: number) {
		const body = new ReadableStream();
		vi.spyOn(body, 'cancel');
		return { status, body } as unknown as Response;
	}

	test.each([
		['A.JPG', 'uploads/A', 'image'],
		['A.MOV', 'uploads/A', 'video'],
		['a.Png', 'uploads/a', 'image'],
		['A.TXT', 'uploads/A.TXT', 'raw'],
	])('Uploads %s as %s with the %s type', async (file, publicId, resourceType) => {
		cloudinary.uploader.upload.mockResolvedValue({});

		await location.write(file, Readable.from([Buffer.from('small')]));

		expect(cloudinary.uploader.upload.mock.calls[0]![1]).toMatchObject({
			public_id: publicId,
			resource_type: resourceType,
		});
	});

	describe('Failed reads', () => {
		beforeEach(() => {
			cloudinary.url.mockReturnValue(sample.signedUrl);
		});

		test.each([401, 500])('Releases the body of a %i before throwing', async (status) => {
			const response = delivered(status);
			vi.mocked(fetch).mockResolvedValue(response);

			await expect(location.read('a.txt')).rejects.toThrow(`Can't read "a.txt" in Cloudinary (HTTP ${status})`);

			expect(response.body!.cancel).toHaveBeenCalledOnce();
		});

		test('Releases both bodies when the raw retry also misses, even if the first release fails', async () => {
			const first = delivered(404);
			const second = delivered(404);
			vi.mocked(first.body!.cancel).mockRejectedValue(new Error('cancel failed'));
			vi.mocked(fetch).mockResolvedValueOnce(first).mockResolvedValueOnce(second);

			await expect(location.read('A.JPG')).rejects.toThrow(`Can't read "A.JPG" in Cloudinary (HTTP 404)`);

			expect(first.body!.cancel).toHaveBeenCalledOnce();
			expect(second.body!.cancel).toHaveBeenCalledOnce();
		});

		test('Keeps the HTTP status when releasing the body fails', async () => {
			const response = delivered(401);
			vi.mocked(response.body!.cancel).mockRejectedValue(new Error('cancel failed'));
			vi.mocked(fetch).mockResolvedValue(response);

			await expect(location.read('a.txt')).rejects.toThrow(`Can't read "a.txt" in Cloudinary (HTTP 401)`);
		});

		test('Leaves a successful body unread', async () => {
			const response = delivered(200);
			vi.mocked(fetch).mockResolvedValue(response);
			vi.spyOn(Readable, 'fromWeb').mockReturnValue(sample.stream);

			await expect(location.read('a.txt')).resolves.toBe(sample.stream);

			expect(response.body!.cancel).not.toHaveBeenCalled();
			expect(Readable.fromWeb).toHaveBeenCalledWith(response.body);
		});
	});

	test('Never retries a rejected upload as raw', async () => {
		cloudinary.uploader.upload.mockRejectedValue({ message: 'Invalid image file', http_code: 400 });

		await expect(location.write('A.JPG', Readable.from([Buffer.from('small')]))).rejects.toThrow(
			`Can't upload "A.JPG" in Cloudinary (HTTP 400): Invalid image file`
		);

		expect(cloudinary.uploader.upload).toHaveBeenCalledOnce();
	});

	describe('Stored as raw before', () => {
		const created = new Date().toISOString();
		const isRaw = (options: { resource_type?: string }) => options.resource_type === 'raw';
		let responses: Response[];

		beforeEach(() => {
			responses = [];

			cloudinary.url.mockImplementation(
				(publicId: string, options: { resource_type: string }) =>
					`https://res.cloudinary.com/${options.resource_type}/${publicId}`
			);

			vi.mocked(fetch).mockImplementation(async (url) => {
				const response = delivered(String(url).includes('/raw/') ? 206 : 404);
				responses.push(response);
				return response;
			});

			vi.spyOn(Readable, 'fromWeb').mockReturnValue(sample.stream);

			cloudinary.uploader.explicit.mockImplementation(async (_publicId: string, options: { resource_type: string }) => {
				if (!isRaw(options)) throw missing;
				return { bytes: 5, created_at: created };
			});

			cloudinary.uploader.rename.mockImplementation(
				async (_from: string, _to: string, options: { resource_type: string }) => {
					if (!isRaw(options)) throw missing;
					return {};
				}
			);

			cloudinary.uploader.destroy.mockImplementation(async (_publicId: string, options: { resource_type: string }) => ({
				result: isRaw(options) ? 'ok' : 'not found',
			}));
		});

		test('Reads as raw, with the same range', async () => {
			await expect(location.read('A.MOV', { start: 100, end: 1099 })).resolves.toBe(sample.stream);

			expect(cloudinary.url).toHaveBeenLastCalledWith('uploads/A.MOV', location['deliveryOptions']('raw'));

			expect(fetch).toHaveBeenLastCalledWith('https://res.cloudinary.com/raw/uploads/A.MOV', {
				method: 'GET',
				redirect: 'error',
				headers: { Range: 'bytes=100-1099' },
			});

			expect(Readable.fromWeb).toHaveBeenCalledWith(responses.at(-1)!.body);
		});

		test('Stats as raw', async () => {
			await expect(location.stat('A.JPG')).resolves.toStrictEqual({ size: 5, modified: new Date(created) });

			expect(cloudinary.uploader.explicit).toHaveBeenLastCalledWith('uploads/A.JPG', location['requestOptions']('raw'));
		});

		test('Exists as raw', async () => {
			await expect(location.exists('A.JPG')).resolves.toBe(true);
		});

		test('Deletes as raw', async () => {
			await location.delete('A.JPG');

			expect(cloudinary.uploader.destroy).toHaveBeenLastCalledWith('uploads/A.JPG', location['requestOptions']('raw'));
		});

		test('Moves as raw, keeping both extensions', async () => {
			await location.move('A.JPG', 'B.JPG');

			expect(cloudinary.uploader.rename).toHaveBeenLastCalledWith(
				'uploads/A.JPG',
				'uploads/B.JPG',
				location['requestOptions']('raw')
			);
		});

		test('Tries the type of the extension first, then raw once', async () => {
			await location.read('A.MOV');
			await location.stat('A.JPG');
			await location.delete('A.JPG');
			await location.move('A.JPG', 'B.JPG');

			expect(cloudinary.url.mock.calls).toStrictEqual([
				['uploads/A', location['deliveryOptions']('video')],
				['uploads/A.MOV', location['deliveryOptions']('raw')],
			]);

			expect(cloudinary.uploader.explicit.mock.calls).toStrictEqual([
				['uploads/A', location['requestOptions']('image')],
				['uploads/A.JPG', location['requestOptions']('raw')],
			]);

			expect(cloudinary.uploader.destroy.mock.calls).toStrictEqual([
				['uploads/A', location['requestOptions']('image')],
				['uploads/A.JPG', location['requestOptions']('raw')],
			]);

			expect(cloudinary.uploader.rename.mock.calls).toStrictEqual([
				['uploads/A', 'uploads/B', location['requestOptions']('image')],
				['uploads/A.JPG', 'uploads/B.JPG', location['requestOptions']('raw')],
			]);
		});

		test('Releases the first delivery response before reading as raw', async () => {
			await location.read('A.MOV');

			const cancel = vi.mocked(responses[0]!.body!.cancel);

			expect(responses.map((response) => response.status)).toStrictEqual([404, 206]);
			expect(cancel).toHaveBeenCalledOnce();
			expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(fetch).mock.invocationCallOrder[1]!);
			expect(responses[1]!.body!.cancel).not.toHaveBeenCalled();
		});

		test('Reports the raw miss when the file is missing as both types', async () => {
			cloudinary.uploader.explicit.mockImplementation(async (publicId: string) => {
				throw { message: `Resource not found - ${publicId}`, http_code: 404 };
			});

			const error = await location.stat('A.JPG').catch((err: Error) => err);

			expect((error as Error).message).toBe(
				`Can't stat "A.JPG" in Cloudinary (HTTP 404): Resource not found - uploads/A.JPG`
			);

			expect(cloudinary.uploader.explicit).toHaveBeenCalledTimes(2);
		});
	});

	describe('Without a confirmed miss', () => {
		test.each([
			['a 401', { message: 'Invalid Signature', http_code: 401 }, ' (HTTP 401): Invalid Signature'],
			['a 420', { message: 'Rate Limit Exceeded', http_code: 420 }, ' (HTTP 420): Rate Limit Exceeded'],
			['a 500', { message: 'General Error', http_code: 500 }, ' (HTTP 500): General Error'],
			['a timeout', { error: { message: 'Request Timeout', http_code: 499 } }, ' (HTTP 499): Request Timeout'],
			['a network error', { error: new Error('socket hang up') }, ': socket hang up'],
		])('Stats and moves throw on %s without trying raw', async (_label, error, message) => {
			cloudinary.uploader.explicit.mockRejectedValue(error);
			cloudinary.uploader.rename.mockRejectedValue(error);

			await expect(location.stat('A.JPG')).rejects.toThrow(`Can't stat "A.JPG" in Cloudinary${message}`);

			await expect(location.move('A.JPG', 'B.JPG')).rejects.toThrow(`Can't move "A.JPG" in Cloudinary`);
			await expect(location.exists('A.JPG')).resolves.toBe(false);

			expect(cloudinary.uploader.explicit).toHaveBeenCalledTimes(2);
			expect(cloudinary.uploader.rename).toHaveBeenCalledOnce();
		});

		test.each([401, 500])('Reads throw on a delivery %i without trying raw', async (status) => {
			cloudinary.url.mockReturnValue(sample.signedUrl);
			vi.mocked(fetch).mockResolvedValue(delivered(status));

			await expect(location.read('A.JPG')).rejects.toThrow(`Can't read "A.JPG" in Cloudinary (HTTP ${status})`);

			expect(fetch).toHaveBeenCalledOnce();
		});

		test('Reads throw on a network error without trying raw', async () => {
			cloudinary.url.mockReturnValue(sample.signedUrl);
			vi.mocked(fetch).mockRejectedValue(new Error('fetch failed'));

			await expect(location.read('A.JPG')).rejects.toThrow(`Can't read "A.JPG" in Cloudinary: fetch failed`);

			expect(fetch).toHaveBeenCalledOnce();
		});

		test('Deletes once when the first destroy reports ok', async () => {
			cloudinary.uploader.destroy.mockResolvedValue({ result: 'ok' });

			await location.delete('A.JPG');

			expect(cloudinary.uploader.destroy).toHaveBeenCalledOnce();
		});

		test.each([
			['401', { message: 'Invalid Signature', http_code: 401 }],
			['500', { message: 'General Error', http_code: 500 }],
		])('Rejects without trying raw when the first destroy fails with a %s', async (status, error) => {
			cloudinary.uploader.destroy.mockImplementation(async (_publicId: string, options: { resource_type: string }) => {
				if (options.resource_type === 'raw') return { result: 'not found' };
				throw error;
			});

			await expect(location.delete('A.JPG')).rejects.toThrow(
				`Can't delete "A.JPG" in Cloudinary (HTTP ${status}): ${error.message}`
			);

			expect(cloudinary.uploader.destroy.mock.calls).toStrictEqual([
				['uploads/A', location['requestOptions']('image')],
			]);
		});

		test('Rejects without trying raw when the first destroy reports another result', async () => {
			cloudinary.uploader.destroy.mockResolvedValue({ result: 'error' });

			await expect(location.delete('A.JPG')).rejects.toThrow(
				`Can't delete "A.JPG" in Cloudinary: Unexpected result "error"`
			);

			expect(cloudinary.uploader.destroy).toHaveBeenCalledOnce();
		});

		test.each([
			['not found', undefined],
			['error', 'Unexpected result "error"'],
		])('Checks the raw destroy result too, %s', async (result, message) => {
			cloudinary.uploader.destroy.mockResolvedValueOnce({ result: 'not found' }).mockResolvedValueOnce({ result });

			const deleting = location.delete('A.JPG');

			if (message) await expect(deleting).rejects.toThrow(`Can't delete "A.JPG" in Cloudinary: ${message}`);
			else await expect(deleting).resolves.toBeUndefined();

			expect(cloudinary.uploader.destroy).toHaveBeenCalledTimes(2);
		});

		test.each(['a.jpg', 'A.TXT'])('Never tries raw for %s, whose type ignores case the same way', async (file) => {
			cloudinary.uploader.explicit.mockRejectedValue(missing);
			cloudinary.uploader.rename.mockRejectedValue(missing);
			cloudinary.uploader.destroy.mockResolvedValue({ result: 'not found' });
			cloudinary.url.mockReturnValue(sample.signedUrl);
			vi.mocked(fetch).mockResolvedValue(delivered(404));

			await expect(location.stat(file)).rejects.toThrow('(HTTP 404)');
			await expect(location.move(file, 'b.jpg')).rejects.toThrow('(HTTP 404)');
			await expect(location.read(file)).rejects.toThrow('(HTTP 404)');
			await location.delete(file);

			expect(cloudinary.uploader.explicit).toHaveBeenCalledOnce();
			expect(cloudinary.uploader.rename).toHaveBeenCalledOnce();
			expect(fetch).toHaveBeenCalledOnce();
			expect(cloudinary.uploader.destroy).toHaveBeenCalledOnce();
		});
	});
});

describe('#read', () => {
	let mockResponse: {
		status: number;
		body: ReadableStream | null;
	};

	beforeEach(() => {
		mockResponse = {
			status: 200,
			body: new ReadableStream(),
		};

		vi.mocked(fetch).mockResolvedValue(mockResponse as Response);
		vi.spyOn(Readable, 'fromWeb').mockReturnValue(sample.stream);
		cloudinary.url.mockReturnValue(sample.signedUrl);
	});

	test('Signs the URL of the public ID with the delivery options', async () => {
		await driver.read(sample.path.input);

		expect(driver['getPublicId']).toHaveBeenCalledWith(sample.path.inputFull, sample.resourceType);
		expect(cloudinary.url).toHaveBeenCalledWith(sample.publicId.input, driver['deliveryOptions'](sample.resourceType));
	});

	test('Throws a translated error when the SDK fails to build the URL', async () => {
		cloudinary.url.mockImplementation(() => {
			throw new RangeError('Maximum call stack size exceeded');
		});

		await expect(driver.read(sample.path.input)).rejects.toThrow(
			`Can't read "${sample.path.input}" in Cloudinary: Maximum call stack size exceeded`
		);

		expect(fetch).not.toHaveBeenCalled();
	});

	test('Fetches the signed URL without following redirects', async () => {
		await driver.read(sample.path.input);

		expect(fetch).toHaveBeenCalledWith(sample.signedUrl, { method: 'GET', redirect: 'error' });
	});

	test('Adds optional Range header for start', async () => {
		await driver.read(sample.path.input, { start: sample.range.start, end: undefined });

		expect(fetch).toHaveBeenCalledWith(sample.signedUrl, {
			method: 'GET',
			redirect: 'error',
			headers: { Range: `bytes=${sample.range.start}-` },
		});
	});

	test('Adds optional Range header for end', async () => {
		await driver.read(sample.path.input, { start: undefined, end: sample.range.end });

		expect(fetch).toHaveBeenCalledWith(sample.signedUrl, {
			method: 'GET',
			redirect: 'error',
			headers: { Range: `bytes=-${sample.range.end}` },
		});
	});

	test('Adds optional Range header for start and end', async () => {
		await driver.read(sample.path.input, sample.range);

		expect(fetch).toHaveBeenCalledWith(sample.signedUrl, {
			method: 'GET',
			redirect: 'error',
			headers: { Range: `bytes=${sample.range.start}-${sample.range.end}` },
		});
	});

	test('Throws error when response has status >= 400', async () => {
		mockResponse.status = randNumber({ min: 400, max: 599 });

		await expect(driver.read(sample.path.input)).rejects.toThrow(
			`Can't read "${sample.path.input}" in Cloudinary (HTTP ${mockResponse.status})`
		);
	});

	test('Throws error when response has no readable body', async () => {
		mockResponse.body = null;

		await expect(driver.read(sample.path.input)).rejects.toThrow(`Can't read "${sample.path.input}" in Cloudinary`);
	});

	test('Throws a translated error when the request fails', async () => {
		vi.mocked(fetch).mockRejectedValue(new Error('connection reset'));

		await expect(driver.read(sample.path.input)).rejects.toThrow(
			`Can't read "${sample.path.input}" in Cloudinary: connection reset`
		);
	});

	test('Rejects without a request when the SDK environment is unusable', async () => {
		cloudinary.config.mockReturnValue({ oauth_token: 'token-from-the-environment' });

		await expect(driver.read(sample.path.input)).rejects.toThrow('"oauth_token"');
		expect(fetch).not.toHaveBeenCalled();
	});

	test('Returns readable stream from web stream', async () => {
		const stream = await driver.read(sample.path.input);
		expect(Readable.fromWeb).toHaveBeenCalledWith(mockResponse.body);
		expect(stream).toBe(sample.stream);
	});
});

describe('#stat', () => {
	beforeEach(() => {
		cloudinary.uploader.explicit.mockResolvedValue({
			bytes: sample.file.size,
			created_at: sample.file.modified.toISOString(),
		});
	});

	test('Asks for the public ID with the location options', async () => {
		await driver.stat(sample.path.input);

		expect(driver['getPublicId']).toHaveBeenCalledWith(sample.path.inputFull, sample.resourceType);

		expect(cloudinary.uploader.explicit).toHaveBeenCalledWith(
			sample.publicId.input,
			driver['requestOptions'](sample.resourceType)
		);
	});

	test('Throws a translated error when Cloudinary rejects', async () => {
		cloudinary.uploader.explicit.mockRejectedValue({
			request_options: { auth: `${sample.config.apiKey}:${sample.config.apiSecret}` },
			error: { message: 'Resource not found - a', http_code: 404 },
		});

		const error = await driver.stat(sample.path.input).catch((err: Error) => err);

		expect((error as Error).message).toBe(
			`Can't stat "${sample.path.input}" in Cloudinary (HTTP 404): Resource not found - a`
		);
	});

	test('Returns size/modified from bytes/created_at from Cloudinary', async () => {
		const result = await driver.stat(sample.path.input);

		expect(result).toStrictEqual({
			size: sample.file.size,
			modified: sample.file.modified,
		});
	});
});

describe('#exists', () => {
	beforeEach(() => {
		driver['stat'] = vi.fn().mockResolvedValue({ size: sample.file.size, modified: sample.file.modified });
	});

	test('Calls stat', async () => {
		await driver.exists(sample.path.input);
		expect(driver['stat']).toHaveBeenCalledWith(sample.path.input);
	});

	test('Returns true if stat returns the stats', async () => {
		const exists = await driver.exists(sample.path.input);
		expect(exists).toBe(true);
	});

	test('Returns false if stat throws an error', async () => {
		vi.mocked(driver.stat).mockRejectedValue(new Error());
		const exists = await driver.exists(sample.path.input);
		expect(exists).toBe(false);
	});
});

describe('#move', () => {
	beforeEach(() => {
		cloudinary.uploader.rename.mockResolvedValue({});
	});

	test('Renames the source public ID to the destination public ID with the source type', async () => {
		await driver.move(sample.path.src, sample.path.dest);

		expect(driver['getResourceType']).toHaveBeenCalledWith(sample.path.srcFull);
		expect(driver['getPublicId']).toHaveBeenCalledWith(sample.path.srcFull, sample.resourceType);
		expect(driver['getPublicId']).toHaveBeenCalledWith(sample.path.destFull, sample.resourceType);

		expect(cloudinary.uploader.rename).toHaveBeenCalledWith(
			sample.publicId.src,
			sample.publicId.dest,
			driver['requestOptions'](sample.resourceType)
		);
	});

	test('Throws a translated error when Cloudinary rejects', async () => {
		cloudinary.uploader.rename.mockRejectedValue({ error: { message: 'Resource not found - a', http_code: 404 } });

		await expect(driver.move(sample.path.src, sample.path.dest)).rejects.toThrow(
			`Can't move "${sample.path.src}" in Cloudinary (HTTP 404): Resource not found - a`
		);
	});
});

describe('#copy', () => {
	beforeEach(() => {
		driver.read = vi.fn().mockResolvedValue(sample.stream);
		driver.write = vi.fn();
	});

	test('Calls read with input path', async () => {
		await driver.copy(sample.path.src, sample.path.dest);
		expect(driver.read).toHaveBeenCalledWith(sample.path.src);
	});

	test('Calls write with dest path and read stream', async () => {
		await driver.copy(sample.path.src, sample.path.dest);
		expect(driver.write).toHaveBeenCalledWith(sample.path.dest, sample.stream);
	});
});

describe('#write', () => {
	const pattern = (size: number, seed: number) => Buffer.alloc(size, seed % 256);

	const uploadedBytes = () => Buffer.concat(cloudinary.uploader.upload.mock.calls.map(([part]) => part as Buffer));

	function megabytes(count: number) {
		return Array.from({ length: count }, (_value, index) => pattern(1_000_000, index));
	}

	beforeEach(() => {
		vi.mocked(randomUUID).mockReturnValue('upload-one-0000-0000-000000000000');
		cloudinary.uploader.upload.mockResolvedValue({});
	});

	test('Uploads a file that fits in one part as a single plain request', async () => {
		await driver.write(sample.path.input, Readable.from([Buffer.from('small file')]));

		expect(cloudinary.uploader.upload).toHaveBeenCalledOnce();

		expect(cloudinary.uploader.upload).toHaveBeenCalledWith(Buffer.from('small file'), {
			...driver['requestOptions'](sample.resourceType),
			public_id: sample.publicId.input,
			access_mode: sample.config.accessMode,
		});
	});

	test('Uploads an empty source as one plain request of no bytes', async () => {
		await driver.write(sample.path.input, Readable.from([]));

		expect(cloudinary.uploader.upload).toHaveBeenCalledOnce();
		expect(cloudinary.uploader.upload.mock.calls[0]![0]).toStrictEqual(Buffer.alloc(0));
		expect(cloudinary.uploader.upload.mock.calls[0]![1]).not.toHaveProperty('content_range');
	});

	test('Rejects with the translated response when Cloudinary refuses an empty source', async () => {
		cloudinary.uploader.upload.mockRejectedValue({ message: 'Empty file', http_code: 400 });

		await expect(driver.write(sample.path.input, Readable.from([]))).rejects.toThrow(
			`Can't upload "${sample.path.input}" in Cloudinary (HTTP 400): Empty file`
		);
	});

	test('Uploads string chunks as their bytes', async () => {
		await driver.write(sample.path.input, Readable.from(['check', ' probe']));

		expect(cloudinary.uploader.upload.mock.calls[0]![0]).toStrictEqual(Buffer.from('check probe'));
	});

	test('Leaves access_mode out when none is configured', async () => {
		driver['accessMode'] = undefined;

		await driver.write(sample.path.input, Readable.from([Buffer.from('small file')]));

		expect(cloudinary.uploader.upload.mock.calls[0]![1]).not.toHaveProperty('access_mode');
	});

	test('Sends an exact multiple of the part size as full parts, with no empty part', async () => {
		const chunks = [pattern(3_000_000, 1), pattern(3_000_000, 2), pattern(3_000_000, 3), pattern(2_000_000, 4)];

		await driver.write(sample.path.input, Readable.from(chunks));

		const calls = cloudinary.uploader.upload.mock.calls;

		expect(calls).toHaveLength(2);

		expect(calls[0]![1]).toMatchObject({
			x_unique_upload_id: 'upload-one-0000-0000-000000000000',
			content_range: 'bytes 0-5499999/-1',
		});

		expect(calls[1]![1]).toMatchObject({
			x_unique_upload_id: 'upload-one-0000-0000-000000000000',
			content_range: 'bytes 5500000-10999999/11000000',
		});

		expect(uploadedBytes().equals(Buffer.concat(chunks))).toBe(true);
	});

	test('Sends 12 MB in three parts, in order', async () => {
		const chunks = megabytes(12);

		await driver.write(sample.path.input, Readable.from(chunks));

		const ranges = cloudinary.uploader.upload.mock.calls.map(([, options]) => options.content_range);

		expect(ranges).toStrictEqual([
			'bytes 0-5499999/-1',
			'bytes 5500000-10999999/-1',
			'bytes 11000000-11999999/12000000',
		]);

		expect(uploadedBytes().equals(Buffer.concat(chunks))).toBe(true);
	});

	test('Gives each upload its own upload ID', async () => {
		vi.mocked(randomUUID)
			.mockReturnValueOnce('upload-one-0000-0000-000000000000')
			.mockReturnValueOnce('upload-two-0000-0000-000000000000');

		await driver.write(sample.path.input, Readable.from(megabytes(6)));
		await driver.write(sample.path.input, Readable.from(megabytes(6)));

		const ids = cloudinary.uploader.upload.mock.calls.map(([, options]) => options.x_unique_upload_id);

		expect(ids).toStrictEqual([
			'upload-one-0000-0000-000000000000',
			'upload-one-0000-0000-000000000000',
			'upload-two-0000-0000-000000000000',
			'upload-two-0000-0000-000000000000',
		]);
	});

	test('Stops reading the source while a part is pending', async () => {
		let reads = 0;

		async function* source() {
			for (const chunk of megabytes(20)) {
				reads++;
				yield chunk;
			}
		}

		let release!: () => void;

		cloudinary.uploader.upload.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({});
				})
		);

		const writing = driver.write(sample.path.input, Readable.from(source(), { highWaterMark: 1 }));

		await vi.waitFor(() => expect(cloudinary.uploader.upload).toHaveBeenCalledOnce());
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(reads).toBeLessThanOrEqual(8);

		release();
		await writing;

		expect(reads).toBe(20);
	});

	test('Settles only after the last reply', async () => {
		let release!: () => void;
		let settled = false;

		cloudinary.uploader.upload.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({});
				})
		);

		const writing = driver.write(sample.path.input, Readable.from([Buffer.from('small file')])).then(() => {
			settled = true;
		});

		await vi.waitFor(() => expect(cloudinary.uploader.upload).toHaveBeenCalledOnce());
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(settled).toBe(false);

		release();
		await writing;

		expect(settled).toBe(true);
	});

	test('Stops at a rejected first part and destroys the source', async () => {
		cloudinary.uploader.upload.mockRejectedValueOnce({ message: 'Invalid Signature', http_code: 401 });

		const content = Readable.from(megabytes(12), { highWaterMark: 1 });
		const error = await driver.write(sample.path.input, content).catch((err: Error) => err);

		expect((error as Error).message).toBe(
			`Can't upload "${sample.path.input}" in Cloudinary (HTTP 401): Invalid Signature`
		);

		expect(cloudinary.uploader.upload).toHaveBeenCalledOnce();
		expect(content.destroyed).toBe(true);
	});

	test('Rejects when the last part is rejected', async () => {
		cloudinary.uploader.upload
			.mockResolvedValueOnce({})
			.mockRejectedValueOnce({ message: 'Rate limited', http_code: 420 });

		const error = await driver.write(sample.path.input, Readable.from(megabytes(11))).catch((err: Error) => err);

		expect((error as Error).message).toBe(`Can't upload "${sample.path.input}" in Cloudinary (HTTP 420): Rate limited`);
		expect(cloudinary.uploader.upload).toHaveBeenCalledTimes(2);
	});

	test('Rejects on a source error without another request', async () => {
		async function* source() {
			yield pattern(6_000_000, 1);
			throw new Error('source broke');
		}

		const error = await driver.write(sample.path.input, Readable.from(source())).catch((err: Error) => err);

		expect((error as Error).message).toBe(`Can't upload "${sample.path.input}" in Cloudinary: source broke`);
		expect(cloudinary.uploader.upload.mock.calls.length).toBeLessThanOrEqual(1);
	});

	test('Slices one large chunk into parts without copying it', async () => {
		const source = Buffer.alloc(12_600_000);

		for (let index = 0; index < source.length; index++) source[index] = index % 251;

		await driver.write(sample.path.input, Readable.from([source]));

		const parts = cloudinary.uploader.upload.mock.calls.map(([part]) => part as Buffer);

		expect(parts.map((part) => part.length)).toStrictEqual([5_500_000, 5_500_000, 1_600_000]);
		expect(parts.every((part) => part.buffer === source.buffer)).toBe(true);
		expect(uploadedBytes().equals(source)).toBe(true);
	});

	test('Copies only the bytes of a part that spans chunks', async () => {
		const chunks = [pattern(4_000_000, 1), pattern(4_000_000, 2), pattern(4_000_000, 3)];

		await driver.write(sample.path.input, Readable.from(chunks));

		const parts = cloudinary.uploader.upload.mock.calls.map(([part]) => part as Buffer);

		expect(parts.map((part) => part.length)).toStrictEqual([5_500_000, 5_500_000, 1_000_000]);
		expect(parts.map((part) => part.buffer.byteLength)).toStrictEqual([5_500_000, 5_500_000, 4_000_000]);
		expect(uploadedBytes().equals(Buffer.concat(chunks))).toBe(true);
	});

	test.each([
		['destroyed', undefined, 'The upload source closed before it ended.'],
		['errored', new Error('source broke'), 'source broke'],
	])('Sends no further part of a large chunk once the source is %s', async (_state, cause, message) => {
		let release!: () => void;

		cloudinary.uploader.upload.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({});
				})
		);

		const content = new PassThrough();
		const writing = driver.write(sample.path.input, content).catch((err: Error) => err);

		content.write(Buffer.alloc(12_600_000, 1));

		await vi.waitFor(() => expect(cloudinary.uploader.upload).toHaveBeenCalledOnce());

		content.destroy(cause);
		release();

		expect(((await writing) as Error).message).toBe(`Can't upload "${sample.path.input}" in Cloudinary: ${message}`);
		expect(cloudinary.uploader.upload).toHaveBeenCalledOnce();
	});

	test('Sends nothing more after the source is destroyed with a part pending', async () => {
		let release!: () => void;

		cloudinary.uploader.upload.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({});
				})
		);

		const content = Readable.from(megabytes(20), { highWaterMark: 1 });
		const writing = driver.write(sample.path.input, content).catch((err: Error) => err);

		await vi.waitFor(() => expect(cloudinary.uploader.upload).toHaveBeenCalledOnce());

		content.destroy();
		release();

		expect(await writing).toBeInstanceOf(Error);
		expect(cloudinary.uploader.upload).toHaveBeenCalledOnce();
	});

	test('Rejects without reading the source when the SDK environment is unusable', async () => {
		cloudinary.config.mockReturnValue({ oauth_token: 'token-from-the-environment' });

		const content = Readable.from([Buffer.from('small file')]);

		await expect(driver.write(sample.path.input, content)).rejects.toThrow('"oauth_token"');
		expect(cloudinary.uploader.upload).not.toHaveBeenCalled();
		expect(content.destroyed).toBe(true);
	});
});

describe('#delete', () => {
	beforeEach(() => {
		cloudinary.uploader.destroy.mockResolvedValue({ result: 'ok' });
	});

	test('Destroys the public ID with the location options', async () => {
		await driver.delete(sample.path.input);

		expect(driver['getResourceType']).toHaveBeenCalledWith(sample.path.inputFull);

		expect(cloudinary.uploader.destroy).toHaveBeenCalledWith(
			sample.publicId.input,
			driver['requestOptions'](sample.resourceType)
		);
	});

	test('Throws a translated error when Cloudinary rejects', async () => {
		cloudinary.uploader.destroy.mockRejectedValue({
			request_options: { auth: `${sample.config.apiKey}:${sample.config.apiSecret}` },
			error: { message: 'Invalid Signature', http_code: 401 },
		});

		const error = await driver.delete(sample.path.input).catch((err: Error) => err);

		expect((error as Error).message).toBe(
			`Can't delete "${sample.path.input}" in Cloudinary (HTTP 401): Invalid Signature`
		);

		expect((error as Error).cause).toBeUndefined();
	});

	test('Resolves when the file is already gone', async () => {
		cloudinary.uploader.destroy.mockResolvedValue({ result: 'not found' });

		await expect(driver.delete(sample.path.input)).resolves.toBeUndefined();
	});

	test.each([
		['an unexpected result', { result: 'error' }, ': Unexpected result "error"'],
		['no result', {}, ': Unexpected result "undefined"'],
	])('Rejects on %s', async (_label, reply, message) => {
		cloudinary.uploader.destroy.mockResolvedValue(reply);

		await expect(driver.delete(sample.path.input)).rejects.toThrow(
			`Can't delete "${sample.path.input}" in Cloudinary${message}`
		);
	});

	test.each([
		['a 420', { error: { message: 'Rate Limit Exceeded', http_code: 420 } }, ' (HTTP 420): Rate Limit Exceeded'],
		['a network error', { error: new Error('socket hang up') }, ': socket hang up'],
	])('Rejects on %s', async (_label, error, message) => {
		cloudinary.uploader.destroy.mockRejectedValue(error);

		await expect(driver.delete(sample.path.input)).rejects.toThrow(
			`Can't delete "${sample.path.input}" in Cloudinary${message}`
		);
	});
});

describe('#list', () => {
	type Page = { resources: { public_id: string; resource_type: string; format?: string }[]; next_cursor?: string };
	type Search = {
		expression?: string;
		fields: unknown[];
		maxResults: unknown[];
		cursors: unknown[];
		options?: unknown;
	};

	let searches: Search[];
	let pages: (Page | Error | object)[];

	beforeEach(async () => {
		await useRealPathFunctions();

		searches = [];
		pages = [];

		cloudinary.search.instance.mockImplementation(() => {
			const search: Search = { fields: [], maxResults: [], cursors: [] };

			const builder = {
				expression: (value: string) => ((search.expression = value), builder),
				fields: (value: unknown) => (search.fields.push(value), builder),
				max_results: (value: unknown) => (search.maxResults.push(value), builder),
				next_cursor: (value: unknown) => (search.cursors.push(value), builder),
				execute: async (options: unknown) => {
					search.options = options;
					const page = pages.shift();
					if (page && !('resources' in page)) throw page;
					return page ?? { resources: [] };
				},
			};

			searches.push(search);
			return builder;
		});
	});

	async function listed(location: DriverCloudinary, prefix?: string) {
		const output: string[] = [];
		for await (const path of location.list(prefix)) output.push(path);
		return output;
	}

	test.each([
		{ label: 'uploads', root: 'uploads', directory: 'uploads/' },
		{ label: 'uploads/', root: 'uploads/', directory: 'uploads/' },
		{ label: '/uploads/', root: '/uploads/', directory: 'uploads/' },
		{ label: './uploads', root: './uploads', directory: 'uploads/' },
		{ label: '/', root: '/', directory: '' },
		{ label: '.', root: '.', directory: '' },
		{ label: 'no root', root: undefined, directory: '' },
	])('Lists by public ID prefix and yields paths relative to $label', async ({ root, directory }) => {
		const location = rooted(root);

		pages.push({
			resources: [
				{ public_id: `${directory}abc.txt`, resource_type: 'raw', format: 'txt' },
				{ public_id: `${directory}abc`, resource_type: 'image', format: 'png' },
				{ public_id: `${directory}abc-1`, resource_type: 'video', format: 'mp4' },
				{ public_id: `${directory}ABC.JPG`, resource_type: 'raw' },
			],
		});

		await expect(listed(location, 'abc')).resolves.toStrictEqual(['abc.txt', 'abc.png', 'abc-1.mp4', 'ABC.JPG']);

		expect(searches).toStrictEqual([
			{
				expression: `public_id:${directory}abc*`,
				fields: ['format'],
				maxResults: [500],
				cursors: [],
				options: { ...location['locationOptions'](), agent: expect.any(Agent), timeout: 60_000 },
			},
		]);
	});

	test('Lists the whole directory without a prefix', async () => {
		await listed(rooted('uploads'));

		expect(searches[0]!.expression).toBe('public_id:uploads/*');
	});

	test.each([
		{ label: 'no root', root: undefined },
		{ label: '/', root: '/' },
		{ label: '.', root: '.' },
	])('Lists every asset without an expression for $label and no prefix', async ({ root }) => {
		pages.push({
			resources: [
				{ public_id: 'a.txt', resource_type: 'raw' },
				{ public_id: 'folder/b', resource_type: 'image', format: 'png' },
			],
		});

		await expect(listed(rooted(root))).resolves.toStrictEqual(['a.txt', 'folder/b.png']);

		expect(searches).toHaveLength(1);
		expect(searches[0]).not.toHaveProperty('expression');
		expect(searches[0]).toMatchObject({ fields: ['format'], maxResults: [500] });
	});

	test('Escapes every character Cloudinary search treats as syntax', async () => {
		await listed(rooted('a!b(c)d{e}f[g]h*i^j~k?l:m=n&o>p<q"r s\tt'), 'u\\v');

		expect(searches[0]!.expression).toBe(
			'public_id:a\\!b\\(c\\)d\\{e\\}f\\[g\\]h\\*i\\^j\\~k\\?l\\:m\\=n\\&o\\>p\\<q\\"r\\ s\\\tt/u\\\\v*'
		);
	});

	test('Follows next_cursor across pages', async () => {
		pages.push(
			{ resources: [{ public_id: 'uploads/a-1.txt', resource_type: 'raw' }], next_cursor: 'second' },
			{ resources: [{ public_id: 'uploads/a-2.txt', resource_type: 'raw' }], next_cursor: 'third' },
			{ resources: [{ public_id: 'uploads/a-3.txt', resource_type: 'raw' }] }
		);

		await expect(listed(rooted('uploads'), 'a')).resolves.toStrictEqual(['a-1.txt', 'a-2.txt', 'a-3.txt']);

		expect(searches.map((search) => search.cursors)).toStrictEqual([[], ['second'], ['third']]);
		expect(new Set(searches.map((search) => search.expression))).toStrictEqual(new Set(['public_id:uploads/a*']));
	});

	test('Yields the bare name of an image Cloudinary reports no format for', async () => {
		pages.push({ resources: [{ public_id: 'uploads/abc', resource_type: 'image' }] });

		await expect(listed(rooted('uploads'))).resolves.toStrictEqual(['abc']);
	});

	test('Throws a translated error when the search fails', async () => {
		pages.push({
			request_options: { auth: `${sample.config.apiKey}:${sample.config.apiSecret}` },
			error: { message: `Rate Limit Exceeded for ${sample.config.apiKey}`, http_code: 420 },
		});

		const error = await listed(rooted('uploads'), 'abc').catch((err: Error) => err);

		expect((error as Error).message).toBe(
			`Can't list "abc" in Cloudinary (HTTP 420): Rate Limit Exceeded for --redact--`
		);

		expect((error as Error).cause).toBeUndefined();
	});

	test('Routes listed paths back to their own type for deletes', async () => {
		const location = rooted('uploads');

		pages.push({
			resources: [
				{ public_id: 'uploads/abc', resource_type: 'image', format: 'png' },
				{ public_id: 'uploads/abc-1', resource_type: 'video', format: 'mov' },
				{ public_id: 'uploads/abc.txt', resource_type: 'raw', format: 'txt' },
				{ public_id: 'uploads/ABC.JPG', resource_type: 'raw' },
			],
		});

		cloudinary.uploader.destroy.mockImplementation(async (_publicId: string, options: { resource_type: string }) => ({
			result: options.resource_type === 'image' && _publicId === 'uploads/ABC' ? 'not found' : 'ok',
		}));

		for (const path of await listed(location, 'abc')) await location.delete(path);

		expect(cloudinary.uploader.destroy.mock.calls).toStrictEqual([
			['uploads/abc', location['requestOptions']('image')],
			['uploads/abc-1', location['requestOptions']('video')],
			['uploads/abc.txt', location['requestOptions']('raw')],
			['uploads/ABC', location['requestOptions']('image')],
			['uploads/ABC.JPG', location['requestOptions']('raw')],
		]);
	});

	test('Rejects without searching when the SDK environment is unusable', async () => {
		cloudinary.config.mockReturnValue({ oauth_token: 'token' });

		await expect(listed(rooted('uploads'))).rejects.toThrow('oauth_token');

		expect(cloudinary.search.instance).not.toHaveBeenCalled();
	});
});
