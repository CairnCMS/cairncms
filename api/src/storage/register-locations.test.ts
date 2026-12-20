import { StorageManager, type Driver } from '@cairncms/storage';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { getEnv } from '../env.js';
import { registerLocations } from './register-locations.js';

// A factory prevents the real env module from processing the developer's .env during test setup.
vi.mock('../env.js', () => ({ getEnv: vi.fn() }));

class LocalStub {
	constructor(readonly options: Record<string, unknown>) {}
}

class S3Stub {
	constructor(readonly options: Record<string, unknown>) {}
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

async function register(locations: string | string[]) {
	vi.mocked(getEnv).mockReturnValue({ ...settings, STORAGE_LOCATIONS: locations });

	const storage = new StorageManager();
	storage.registerDriver('local', LocalStub as unknown as typeof Driver);
	storage.registerDriver('s3', S3Stub as unknown as typeof Driver);

	await registerLocations(storage);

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
