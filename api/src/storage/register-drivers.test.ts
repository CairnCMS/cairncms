import type { Driver, StorageManager } from '@cairncms/storage';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getEnv } from '../env.js';
import { getStorageDriver } from './get-storage-driver.js';
import { registerDrivers } from './register-drivers.js';

vi.mock('./get-storage-driver.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('./get-storage-driver.js')>()),
	getStorageDriver: vi.fn(),
}));

// A factory prevents the real env module from processing the developer's .env during test setup.
vi.mock('../env.js', () => ({ getEnv: vi.fn() }));

let storage: StorageManager;

beforeEach(() => {
	storage = { registerDriver: vi.fn() } as unknown as StorageManager;

	vi.mocked(getStorageDriver).mockImplementation(async (name) => ({ name } as unknown as typeof Driver));
});

afterEach(() => {
	vi.resetAllMocks();
});

function configure(env: Record<string, unknown>) {
	vi.mocked(getEnv).mockReturnValue(env);
}

test('loads the driver of each listed location once', async () => {
	configure({
		STORAGE_LOCATIONS: 'local, s3 ,backup',
		STORAGE_LOCAL_DRIVER: 'local',
		STORAGE_S3_DRIVER: 's3',
		STORAGE_BACKUP_DRIVER: 's3',
	});

	const failures = await registerDrivers(storage);

	expect(vi.mocked(getStorageDriver).mock.calls).toStrictEqual([['local'], ['s3']]);
	expect(storage.registerDriver).toHaveBeenCalledWith('local', { name: 'local' });
	expect(storage.registerDriver).toHaveBeenCalledWith('s3', { name: 's3' });
	expect(failures).toStrictEqual(new Map());
});

test('ignores the driver of a location that is not listed', async () => {
	configure({ STORAGE_LOCATIONS: 'local', STORAGE_LOCAL_DRIVER: 'local', STORAGE_OLD_DRIVER: 'bogus' });

	const failures = await registerDrivers(storage);

	expect(vi.mocked(getStorageDriver).mock.calls).toStrictEqual([['local']]);
	expect(failures).toStrictEqual(new Map());
});

test('reports a driver that does not exist without loading it, and still registers the others', async () => {
	configure({
		STORAGE_LOCATIONS: 'broken,local',
		STORAGE_BROKEN_DRIVER: 'constructor',
		STORAGE_LOCAL_DRIVER: 'local',
	});

	const failures = await registerDrivers(storage);

	expect(vi.mocked(getStorageDriver).mock.calls).toStrictEqual([['local']]);
	expect(storage.registerDriver).toHaveBeenCalledExactlyOnceWith('local', { name: 'local' });
	expect(failures).toStrictEqual(new Map([['constructor', { reason: 'unknown' }]]));
});

test('loads nothing for a driver setting that is not a string, and still registers the others', async () => {
	configure({
		STORAGE_LOCATIONS: 'object,array,local',
		STORAGE_OBJECT_DRIVER: { toString: 'not callable' },
		STORAGE_ARRAY_DRIVER: ['s3'],
		STORAGE_LOCAL_DRIVER: 'local',
	});

	const failures = await registerDrivers(storage);

	expect(vi.mocked(getStorageDriver).mock.calls).toStrictEqual([['local']]);
	expect(failures).toStrictEqual(new Map());
});

test('reports a driver that fails to load, and still registers the others', async () => {
	const error = new Error('load failed');

	vi.mocked(getStorageDriver).mockImplementation(async (name) => {
		if (name === 's3') throw error;
		return { name } as unknown as typeof Driver;
	});

	configure({ STORAGE_LOCATIONS: 's3,local', STORAGE_S3_DRIVER: 's3', STORAGE_LOCAL_DRIVER: 'local' });

	const failures = await registerDrivers(storage);

	expect(storage.registerDriver).toHaveBeenCalledExactlyOnceWith('local', { name: 'local' });
	expect(failures).toStrictEqual(new Map([['s3', { reason: 'unloadable', error }]]));
});

test('loads nothing for a listed location without a driver', async () => {
	configure({ STORAGE_LOCATIONS: 'broken', STORAGE_BROKEN_ROOT: './broken' });

	const failures = await registerDrivers(storage);

	expect(getStorageDriver).not.toHaveBeenCalled();
	expect(failures).toStrictEqual(new Map());
});
