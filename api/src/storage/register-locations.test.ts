import { StorageManager, type Driver } from '@cairncms/storage';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { getEnv } from '../env.js';
import logger from '../logger.js';
import type { DriverFailure } from './register-drivers.js';
import { registerLocations } from './register-locations.js';

// A factory prevents the real env module from processing the developer's .env during test setup.
vi.mock('../env.js', () => ({ getEnv: vi.fn() }));
vi.mock('../logger.js', () => ({ default: { error: vi.fn() } }));

class LocalStub {
	constructor(readonly options: Record<string, unknown>) {}
}

class S3Stub {
	constructor(readonly options: Record<string, unknown>) {}
}

const canary = 'canary-setting-value';

class RejectingStub {
	constructor() {
		const error = new TypeError(`The "root" argument must be a path. Received type string ('${canary}')`);
		throw Object.assign(error, { code: 'ERR_INVALID_ARG_TYPE' });
	}
}

const settings = {
	STORAGE_LOCAL_DRIVER: 'local',
	STORAGE_LOCAL_ROOT: './uploads',
	STORAGE_S3_DRIVER: 's3',
	STORAGE_S3_BUCKET: 'media',
	STORAGE_S3_FORCE_PATH_STYLE: true,
	STORAGE_S3_TAGS__TEAM: 'content',
	STORAGE_BACKUP_DRIVER: 's3',
	STORAGE_BACKUP_BUCKET: 'archive',
};

async function register(
	locations: string | string[],
	extra: Record<string, unknown> = {},
	driverFailures: Map<string, DriverFailure> = new Map()
) {
	vi.mocked(getEnv).mockReturnValue({ ...settings, ...extra, STORAGE_LOCATIONS: locations });

	const storage = new StorageManager();
	storage.registerDriver('local', LocalStub as unknown as typeof Driver);
	storage.registerDriver('s3', S3Stub as unknown as typeof Driver);
	storage.registerDriver('rejecting', RejectingStub as unknown as typeof Driver);

	await registerLocations(storage, driverFailures);

	return storage;
}

function optionsOf(storage: StorageManager, location: string) {
	return (storage.location(location) as unknown as LocalStub | S3Stub).options;
}

afterEach(() => {
	vi.resetAllMocks();
});

describe.each([
	['a string', 'local, s3 ,backup'],
	['the array env.ts makes of a comma-separated value', ['local', ' s3 ', 'backup']],
])('STORAGE_LOCATIONS as %s', (_form, locations) => {
	test('registers each listed location under its trimmed name', async () => {
		const storage = await register(locations);

		expect(storage.location('local')).toBeInstanceOf(LocalStub);
		expect(storage.location('s3')).toBeInstanceOf(S3Stub);
		expect(storage.location('backup')).toBeInstanceOf(S3Stub);
		expect(() => storage.location(' s3 ')).toThrow(`Location " s3 " doesn't exist.`);
	});

	test('gives each location only its own settings, without the driver key', async () => {
		const storage = await register(locations);

		expect(optionsOf(storage, 'local')).toStrictEqual({ root: './uploads' });

		expect(optionsOf(storage, 's3')).toStrictEqual({
			bucket: 'media',
			forcePathStyle: true,
			tags: { team: 'content' },
		});

		expect(optionsOf(storage, 'backup')).toStrictEqual({ bucket: 'archive' });
	});
});

test('registers only the valid names, leaving invalid entries to the startup check', async () => {
	const storage = await register(['', 'local', '  ', null as unknown as string, 'local']);

	expect(storage.location('local')).toBeInstanceOf(LocalStub);
	expect(() => storage.location('')).toThrow(`Location "" doesn't exist.`);
	expect(logger.error).not.toHaveBeenCalled();
});

describe('A listed location that cannot be set up', () => {
	test.each([
		[
			'has no driver set',
			{ STORAGE_BROKEN_ROOT: './broken' },
			new Map<string, DriverFailure>(),
			`STORAGE_BROKEN_DRIVER isn't set`,
		],
		[
			'names a driver that does not exist',
			{ STORAGE_BROKEN_DRIVER: 'bogus' },
			new Map<string, DriverFailure>([['bogus', { reason: 'unknown' }]]),
			`its driver "bogus" doesn't exist`,
		],
		[
			'uses a driver that failed to load',
			{ STORAGE_BROKEN_DRIVER: 'gcs' },
			new Map<string, DriverFailure>([
				['gcs', { reason: 'unloadable', error: Object.assign(new Error('missing'), { code: 'ERR_MODULE_NOT_FOUND' }) }],
			]),
			`the "gcs" driver couldn't be loaded (Error ERR_MODULE_NOT_FOUND)`,
		],
		[
			'has an object as its driver setting',
			{ STORAGE_BROKEN_DRIVER: { toString: 'not callable' } },
			new Map<string, DriverFailure>(),
			`STORAGE_BROKEN_DRIVER isn't a driver name`,
		],
		[
			'has an array as its driver setting',
			{ STORAGE_BROKEN_DRIVER: ['local'] },
			new Map<string, DriverFailure>(),
			`STORAGE_BROKEN_DRIVER isn't a driver name`,
		],
		[
			'has settings its driver rejects',
			{ STORAGE_BROKEN_DRIVER: 'rejecting' },
			new Map<string, DriverFailure>(),
			`the "rejecting" driver rejected its STORAGE_BROKEN_* settings (TypeError ERR_INVALID_ARG_TYPE)`,
		],
	])('is unavailable on its own when it %s', async (_case, extra, driverFailures, reason) => {
		const message = `Storage location "broken" is unavailable: ${reason}.`;
		const storage = await register('broken,local', extra, driverFailures);

		expect(storage.location('local')).toBeInstanceOf(LocalStub);
		await expect(storage.location('broken').stat('file.txt')).rejects.toThrow(message);
		expect(logger.error).toHaveBeenCalledExactlyOnceWith(message);
	});

	test('is set up and logged once when it is listed twice', async () => {
		const message = `Storage location "broken" is unavailable: its driver "bogus" doesn't exist.`;

		const storage = await register(
			'broken, broken,local',
			{ STORAGE_BROKEN_DRIVER: 'bogus' },
			new Map([['bogus', { reason: 'unknown' }]])
		);

		expect(storage.location('local')).toBeInstanceOf(LocalStub);
		await expect(storage.location('broken').stat('file.txt')).rejects.toThrow(message);
		expect(logger.error).toHaveBeenCalledExactlyOnceWith(message);
	});

	test("keeps the driver's own message, which can carry a setting value, out of the log and the errors", async () => {
		const storage = await register('broken', { STORAGE_BROKEN_DRIVER: 'rejecting' });
		const broken = storage.location('broken');
		const failure = await broken.read('file.txt').catch((error: Error) => error);

		expect(String(vi.mocked(logger.error).mock.calls[0]?.[0])).not.toContain(canary);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).not.toContain(canary);
	});
});
