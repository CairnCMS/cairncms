import { normalizePath, safeLogFragment } from '@cairncms/utils';
import {
	rand,
	randAlphaNumeric,
	randDirectoryPath,
	randFilePath,
	randFileType,
	randGitBranch as randCloudName,
	randGitCommitSha as randSha,
	randGitShortSha as randUnique,
	randNumber,
	randPastDate,
	randText,
	randWord,
} from '@ngneat/falso';
import { Blob } from 'node:buffer';
import type { Hash } from 'node:crypto';
import { createHash } from 'node:crypto';
import type { ParsedPath } from 'node:path';
import { extname, join, parse } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import type { Response } from 'undici';
import { fetch, FormData } from 'undici';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from './constants.js';
import type { DriverCloudinaryConfig } from './index.js';
import { DriverCloudinary } from './index.js';

vi.mock('@cairncms/utils/node');
vi.mock('@cairncms/utils');
vi.mock('node:path');
vi.mock('node:crypto');
vi.mock('undici');

const cloudinary = vi.hoisted(() => ({
	config: vi.fn(),
	url: vi.fn(),
	uploader: { explicit: vi.fn(), rename: vi.fn(), destroy: vi.fn() },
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
	fullSignature: string;
	basicAuth: string;
	timestamp: string;
	formUrlEncoded: string;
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
		fullSignature: randSha(),
		basicAuth: `Basic ${randSha()}`,
		timestamp: String(randPastDate().getTime()),
		formUrlEncoded: randAlphaNumeric({ length: 30 }).join(''),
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
	driver['getBasicAuth'] = vi.fn().mockReturnValue(sample.basicAuth);
	driver['getFullSignature'] = vi.fn().mockReturnValue(sample.fullSignature);
	driver['getTimestamp'] = vi.fn().mockReturnValue(sample.timestamp);
	driver['toFormUrlEncoded'] = vi.fn().mockReturnValue(sample.formUrlEncoded);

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

describe('#toFormUrlEncoded', () => {
	let mockProps: [string, string, string];
	let mockValues: [string, string, string];

	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
			accessMode: sample.config.accessMode,
		});

		mockProps = Array.from(Array(3), () => randAlphaNumeric({ length: randNumber({ min: 2, max: 15 }) }).join('')) as [
			string,
			string,
			string
		];

		mockValues = randWord({ length: 3 }) as [string, string, string];
	});

	test('Parses plain object of strings', () => {
		const result = driver['toFormUrlEncoded']({
			[mockProps[0]]: mockValues[0],
			[mockProps[1]]: mockValues[1],
			[mockProps[2]]: mockValues[2],
		});

		// The order isn't guaranteed
		expect(result).toContain(`${mockProps[0]}=${mockValues[0]}`);
		expect(result).toContain(`${mockProps[1]}=${mockValues[1]}`);
		expect(result).toContain(`${mockProps[2]}=${mockValues[2]}`);
	});

	test('Optionally sorts the properties alphabetically', () => {
		// Expected order should be 2-0-1
		mockProps[0] = `b_${mockProps[0]}`;
		mockProps[1] = `c_${mockProps[1]}`;
		mockProps[2] = `a_${mockProps[2]}`;

		expect(
			driver['toFormUrlEncoded'](
				{
					[mockProps[0]]: mockValues[0],
					[mockProps[1]]: mockValues[1],
					[mockProps[2]]: mockValues[2],
				},
				{ sort: true }
			)
		).toBe(`${mockProps[2]}=${mockValues[2]}&${mockProps[0]}=${mockValues[0]}&${mockProps[1]}=${mockValues[1]}`);
	});
});

describe('#getFullSignature', () => {
	let mockPayload: Record<string, string>;

	let mockCreateHash: {
		update: Mock;
		digest: Mock;
	};

	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
			accessMode: sample.config.accessMode,
		});

		mockCreateHash = {
			update: vi.fn().mockReturnThis(),
			digest: vi.fn().mockReturnThis(),
		};

		vi.mocked(createHash).mockReturnValue(mockCreateHash as unknown as Hash);

		driver['toFormUrlEncoded'] = vi.fn();

		const randLength = randNumber({ min: 1, max: 10 });

		const props = randWord({ length: randLength });
		const values = randWord({ length: randLength });

		mockPayload = Object.fromEntries(props.map((key, index) => [key, values[index]!]));
	});

	test('Ignores Cloudinary denylist of keys', () => {
		const payload = {
			...mockPayload,

			// Ignored properties:
			file: randText(),
			cloud_name: randCloudName(),
			resource_type: randWord(),
			api_key: randAlphaNumeric({ length: 15 }).join(''),
		};

		driver['getFullSignature'](payload);

		expect(driver['toFormUrlEncoded']).toHaveBeenCalledWith(mockPayload, { sort: true });
	});

	test('Creates sha256 hash', () => {
		driver['getFullSignature'](mockPayload);
		expect(createHash).toHaveBeenCalledWith('sha256');
	});

	test('Updates sha256 hash with signature payload + api secret', () => {
		const mockFormUrlEncoded = randWord();
		vi.mocked(driver['toFormUrlEncoded']).mockReturnValue(mockFormUrlEncoded);

		driver['getFullSignature'](mockPayload);

		expect(mockCreateHash.update).toHaveBeenCalledWith(mockFormUrlEncoded + sample.config.apiSecret);
	});

	test('Digests hash as hex', () => {
		driver['getFullSignature'](mockPayload);
		expect(mockCreateHash.digest).toHaveBeenCalledWith('hex');
	});

	test('Returns digested hash', () => {
		const mockHash = randSha();
		mockCreateHash.digest.mockReturnValue(mockHash);

		const hash = driver['getFullSignature'](mockPayload);

		expect(hash).toBe(mockHash);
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
	test('Carries the location credentials, SHA-256, the API host, and no CDN settings', () => {
		expect(driver['requestOptions']('image')).toStrictEqual({
			cloud_name: sample.config.cloudName,
			api_key: sample.config.apiKey,
			api_secret: sample.config.apiSecret,
			signature_algorithm: 'sha256',
			secure: true,
			upload_prefix: 'https://api.cloudinary.com',
			private_cdn: false,
			cdn_subdomain: false,
			secure_cdn_subdomain: false,
			shorten: false,
			use_root_path: false,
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
			dpr: '',
			responsive_width: false,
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

describe('#getTimestamp', () => {
	let mockDate: Date;

	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
			accessMode: sample.config.accessMode,
		});

		mockDate = randPastDate();
		vi.useFakeTimers();
		vi.setSystemTime(mockDate);
	});

	test('Returns unix timestamp for current time', () => {
		expect(driver['getTimestamp']()).toBe(String(mockDate.getTime()));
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
		randWord({ length: 5 }).forEach((filepath) => expect(driver['getResourceType'](filepath)).toBe('raw'));
	});
});

describe('#getPublicId', () => {
	let mockParsedPath: string;

	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
			accessMode: sample.config.accessMode,
		});

		driver['getResourceType'] = vi.fn().mockReturnValue(sample.resourceType);

		mockParsedPath = randDirectoryPath();
		vi.mocked(parse).mockReturnValue({ name: mockParsedPath } as ParsedPath);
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

	test('Parsed base path if other type', () => {
		driver['getResourceType'] = vi.fn().mockReturnValue(rand(['image', 'video']));
		const publicId = driver['getPublicId'](sample.path.input);
		expect(publicId).toBe(mockParsedPath);
	});
});

describe('#getBasicAuth', () => {
	let mockToString: Mock;

	beforeEach(() => {
		driver = new DriverCloudinary({
			apiKey: sample.config.apiKey,
			apiSecret: sample.config.apiSecret,
			cloudName: sample.config.cloudName,
			accessMode: sample.config.accessMode,
		});

		mockToString = vi.fn();

		vi.spyOn(Buffer, 'from').mockReturnValue({ toString: mockToString } as unknown as Buffer);
	});

	test('Creates base64 hash of key:secret', () => {
		driver['getBasicAuth']();

		expect(Buffer.from).toHaveBeenCalledWith(`${sample.config.apiKey}:${sample.config.apiSecret}`);
		expect(mockToString).toHaveBeenCalledWith('base64');
	});

	test(`Returns 'Basic <base64>'`, () => {
		const mockBase64 = randSha();
		mockToString.mockReturnValue(mockBase64);

		const result = driver['getBasicAuth']();

		expect(result).toBe(`Basic ${mockBase64}`);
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
		driver['withoutExtension'] = vi.fn().mockReturnValue(sample.publicId.input);
	});

	test.each(['image', 'video'] as const)('Signs the %s URL without its extension', async (resourceType) => {
		driver['getResourceType'] = vi.fn().mockReturnValue(resourceType);

		await driver.read(sample.path.input);

		expect(driver['withoutExtension']).toHaveBeenCalledWith(sample.path.inputFull);

		expect(cloudinary.url).toHaveBeenCalledWith(sample.publicId.input, driver['deliveryOptions'](resourceType));
	});

	test('Signs a raw URL with its extension', async () => {
		driver['getResourceType'] = vi.fn().mockReturnValue('raw');

		await driver.read(sample.path.input);

		expect(cloudinary.url).toHaveBeenCalledWith(sample.path.inputFull, driver['deliveryOptions']('raw'));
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

		expect(driver['getPublicId']).toHaveBeenCalledWith(sample.path.inputFull);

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
	let stream: Readable;
	let chunks: string[];

	beforeEach(async () => {
		chunks = randUnique({ length: randNumber({ min: 1, max: 10 }) });

		async function* generate() {
			for (const chunk of chunks) {
				yield chunk;
			}
		}

		stream = Readable.from(generate());

		driver['uploadChunk'] = vi.fn();
	});

	test('Gets full path for input', async () => {
		await driver.write(sample.path.input, stream);

		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.input);
	});

	test('Gets resource type for full path', async () => {
		await driver.write(sample.path.input, stream);

		expect(driver['getResourceType']).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Constructs signature from correct upload parameters', async () => {
		await driver.write(sample.path.input, stream);

		expect(driver['getFullSignature']).toHaveBeenCalledWith({
			timestamp: sample.timestamp,
			api_key: sample.config.apiKey,
			type: 'upload',
			access_mode: sample.config.accessMode,
			public_id: sample.publicId.input,
		});
	});

	test('Queues upload once stream has buffered', async () => {
		await driver.write(sample.path.input, stream);

		expect(driver['uploadChunk']).toHaveBeenCalledOnce();

		expect(driver['uploadChunk']).toHaveBeenCalledWith({
			resourceType: sample.resourceType,
			blob: new Blob(chunks),
			bytesOffset: 0,
			bytesTotal: new Blob(chunks).size,
			parameters: {
				timestamp: sample.timestamp,
				access_mode: sample.config.accessMode,
				api_key: sample.config.apiKey,
				public_id: sample.publicId.input,
				signature: sample.fullSignature,
				type: 'upload',
			},
		});
	});

	test('Queues chunk upload each time chunks add up to at least 5.5MB of data', async () => {
		const chunk1 = Buffer.alloc(3e6).toString(); // nothing happens yet
		const chunk2 = Buffer.alloc(3e6).toString(); // adds up to 6MB together with chunk1, so sent as chunk
		const chunk3 = Buffer.alloc(1e6).toString(); // sent as separate final request

		chunks = [chunk1, chunk2, chunk3];

		await driver.write(sample.path.input, stream);

		expect(driver['uploadChunk']).toHaveBeenCalledTimes(2);

		expect(driver['uploadChunk']).toHaveBeenCalledWith({
			resourceType: sample.resourceType,
			blob: new Blob([chunk1, chunk2]),
			bytesOffset: 0,
			bytesTotal: -1,
			parameters: {
				timestamp: sample.timestamp,
				access_mode: sample.config.accessMode,
				api_key: sample.config.apiKey,
				public_id: sample.publicId.input,
				signature: sample.fullSignature,
				type: 'upload',
			},
		});
	});

	test('Sends final chunk with total size information', async () => {
		const chunk1 = Buffer.alloc(3e6).toString(); // nothing happens yet
		const chunk2 = Buffer.alloc(3e6).toString(); // adds up to 6MB together with chunk1, so sent as chunk
		const chunk3 = Buffer.alloc(1e6).toString(); // sent as separate final request

		chunks = [chunk1, chunk2, chunk3];

		await driver.write(sample.path.input, stream);

		expect(driver['uploadChunk']).toHaveBeenCalledTimes(2);

		expect(driver['uploadChunk']).toHaveBeenCalledWith({
			resourceType: sample.resourceType,
			blob: new Blob([chunk3]),
			bytesOffset: 6e6,
			bytesTotal: 7e6,
			parameters: {
				timestamp: sample.timestamp,
				access_mode: sample.config.accessMode,
				api_key: sample.config.apiKey,
				public_id: sample.publicId.input,
				signature: sample.fullSignature,
				type: 'upload',
			},
		});
	});

	test('Throws error if one of the chunks failed to upload', async () => {
		const chunk1 = Buffer.alloc(3e6).toString(); // nothing happens yet
		const chunk2 = Buffer.alloc(3e6).toString(); // adds up to 6MB together with chunk1, so sent as chunk
		const chunk3 = Buffer.alloc(1e6).toString(); // sent as separate final request

		chunks = [chunk1, chunk2, chunk3];

		const mockErrorMessage = randText();
		vi.mocked(driver['uploadChunk']).mockRejectedValueOnce(new Error(mockErrorMessage));
		vi.mocked(driver['uploadChunk']).mockResolvedValueOnce();

		try {
			await driver.write(sample.path.input, stream);
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe(`Can't upload file "${sample.path.input}": ${mockErrorMessage}`);
		}
	});

	test('Throws error if last chunk failed to upload', async () => {
		const chunk1 = Buffer.alloc(3e6).toString(); // nothing happens yet
		const chunk2 = Buffer.alloc(3e6).toString(); // adds up to 6MB together with chunk1, so sent as chunk
		const chunk3 = Buffer.alloc(1e6).toString(); // sent as separate final request

		chunks = [chunk1, chunk2, chunk3];

		const mockErrorMessage = randText();
		vi.mocked(driver['uploadChunk']).mockResolvedValueOnce();
		vi.mocked(driver['uploadChunk']).mockRejectedValueOnce(new Error(mockErrorMessage));

		try {
			await driver.write(sample.path.input, stream);
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe(`Can't upload file "${sample.path.input}": ${mockErrorMessage}`);
		}
	});
});

describe('#uploadChunk', () => {
	let mockResponse: { json: Mock; status: number };

	let mockResponseBody: {
		error?: { message?: string };
	};

	let mockFormData: {
		set: Mock;
	};

	let input: Parameters<(typeof driver)['uploadChunk']>[0];

	beforeEach(() => {
		mockResponseBody = {};

		mockResponse = {
			json: vi.fn().mockResolvedValue(mockResponseBody),
			status: 200,
		};

		mockFormData = {
			set: vi.fn(),
		};

		input = {
			resourceType: sample.resourceType,
			blob: { size: randNumber({ min: 0, max: 1500 }) } as Blob,
			bytesOffset: randNumber({ min: 0, max: 500 }),
			bytesTotal: randNumber(),
			parameters: {
				timestamp: sample.timestamp,
			},
		};

		vi.mocked(fetch).mockResolvedValue(mockResponse as unknown as Response);

		vi.mocked(FormData).mockImplementation(function () {
			return mockFormData as unknown as FormData;
		});
	});

	test('Creates FormData object', async () => {
		await driver['uploadChunk'](input);

		expect(FormData).toHaveBeenCalledOnce();
		expect(FormData).toHaveBeenCalledWith();
	});

	test('Saves all passed parameters to form data', async () => {
		const keys = randUnique({ length: randNumber({ min: 1, max: 10 }) });
		const values = randUnique({ length: randNumber({ min: 1, max: 10 }) });

		keys.forEach((key, index) => {
			input.parameters[key] = values[index]!;
		});

		await driver['uploadChunk'](input);

		keys.forEach((key, index) => {
			expect(mockFormData.set).toHaveBeenCalledWith(key, values[index]!);
		});
	});

	test('Calls fetch with formData an range header', async () => {
		await driver['uploadChunk'](input);

		expect(fetch).toHaveBeenCalledWith(
			`https://api.cloudinary.com/v1_1/${sample.config.cloudName}/${sample.resourceType}/upload`,
			{
				method: 'POST',
				body: mockFormData,
				headers: {
					'X-Unique-Upload-Id': sample.timestamp,
					'Content-Range': `bytes ${input.bytesOffset}-${input.bytesOffset + input.blob.size - 1}/${input.bytesTotal}`,
				},
			}
		);
	});

	test('Throws an error when the response statusCode is >=400', async () => {
		mockResponse.status = randNumber({ min: 400, max: 599 });

		try {
			await driver['uploadChunk'](input);
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe('Unknown');
		}
	});

	test('Defaults to Unknown if Cloudinary API response error message is not known', async () => {
		mockResponse.status = randNumber({ min: 400, max: 599 });
		mockResponseBody.error = {};

		try {
			await driver['uploadChunk'](input);
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe('Unknown');
		}
	});

	test('Sets error message to Cloudinary return message', async () => {
		mockResponse.status = randNumber({ min: 400, max: 599 });
		mockResponseBody.error = { message: randWord() };

		try {
			await driver['uploadChunk'](input);
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe(mockResponseBody.error.message);
		}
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
});

describe('#list', () => {
	let mockResponse: {
		status: number;
		json: Mock;
	};

	let mockFilePaths: string[];

	let mockResponseBody: {
		resources: { public_id: string }[];
		error?: {
			message?: string;
		};
		next_cursor?: string;
	};

	beforeEach(() => {
		mockFilePaths = randFilePath({ length: randNumber({ min: 1, max: 10 }) });

		mockResponseBody = {
			resources: mockFilePaths.map((filepath) => ({
				public_id: filepath,
			})),
		};

		mockResponse = {
			status: 200,
			json: vi.fn().mockResolvedValue(mockResponseBody),
		};

		vi.mocked(fetch).mockResolvedValue(mockResponse as unknown as Response);
	});

	test('Gets full path for prefix', async () => {
		await driver.list(sample.path.input).next();
		expect(driver['fullPath']).toHaveBeenCalledWith(sample.path.input);
	});

	test('Gets public id for prefix', async () => {
		await driver.list(sample.path.input).next();
		expect(driver['getPublicId']).toHaveBeenCalledWith(sample.path.inputFull);
	});

	test('Fetches search api results', async () => {
		await driver.list(sample.path.input).next();

		expect(fetch).toHaveBeenCalledWith(
			`https://api.cloudinary.com/v1_1/${sample.config.cloudName}/resources/search?expression=${sample.publicId.input}*&next_cursor=`,
			{
				method: 'GET',
				headers: {
					Authorization: sample.basicAuth,
				},
			}
		);
	});

	test('Yields resource public IDs from response', async () => {
		const output: string[] = [];

		for await (const path of driver.list(sample.path.input)) {
			output.push(path);
		}

		expect(output.length).toBe(mockResponseBody.resources.length);
		expect(output).toStrictEqual(mockFilePaths);
	});

	test('Keeps calling fetch as long as a next_cursor is returned', async () => {
		const mockNextCursor = randSha();

		mockResponse.json.mockResolvedValueOnce({
			...mockResponseBody,
			next_cursor: mockNextCursor,
		});

		const output: string[] = [];

		for await (const path of driver.list(sample.path.input)) {
			output.push(path);
		}

		expect(fetch).toHaveBeenCalledTimes(2);

		expect(fetch).toHaveBeenCalledWith(
			`https://api.cloudinary.com/v1_1/${sample.config.cloudName}/resources/search?expression=${sample.publicId.input}*&next_cursor=${mockNextCursor}`,
			{
				method: 'GET',
				headers: {
					Authorization: sample.basicAuth,
				},
			}
		);
	});

	test('Throws error if search api fails', async () => {
		mockResponse.status = randNumber({ min: 400, max: 599 });

		try {
			await driver.list(sample.path.input).next();
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe(`Can't list for prefix "${sample.path.input}": Unknown`);
		}
	});

	test('Defaults to Unknown error if the error response does not contain a message', async () => {
		mockResponse.status = randNumber({ min: 400, max: 599 });
		mockResponseBody.error = {};

		try {
			await driver.list(sample.path.input).next();
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe(`Can't list for prefix "${sample.path.input}": Unknown`);
		}
	});

	test('Provides Cloudinary error message', async () => {
		mockResponse.status = randNumber({ min: 400, max: 599 });
		mockResponseBody.error = { message: randText() };

		try {
			await driver.list(sample.path.input).next();
		} catch (err: any) {
			expect(err).toBeInstanceOf(Error);
			expect(err.message).toBe(`Can't list for prefix "${sample.path.input}": ${mockResponseBody.error.message}`);
		}
	});
});
