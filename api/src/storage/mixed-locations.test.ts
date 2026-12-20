import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));

vi.mock('../env.js', () => ({ default: hoisted.env, getEnv: () => hoisted.env }));

vi.mock('../logger.js', () => ({
	default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() },
}));

import { _cache, getStorage } from './index.js';

let root: string;

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), 'cairncms-locations-'));

	const keyFilename = join(root, 'service-account.json');

	await writeFile(keyFilename, JSON.stringify({ type: 'service_account', project_id: 'key-project' }));

	Object.assign(hoisted.env, {
		STORAGE_LOCATIONS: 'cloudinary,incomplete,gcs,broken,blank,local',
		STORAGE_BROKEN_DRIVER: 'bogus',
		STORAGE_BLANK_DRIVER: 'local',
		STORAGE_BLANK_ROOT: '',
		STORAGE_GCS_DRIVER: 'gcs',
		STORAGE_GCS_BUCKET: 'media',
		STORAGE_GCS_KEY_FILENAME: keyFilename,
		STORAGE_CLOUDINARY_DRIVER: 'cloudinary',
		STORAGE_CLOUDINARY_CLOUD_NAME: 'test-cloud',
		STORAGE_CLOUDINARY_API_KEY: '111122223333444',
		STORAGE_CLOUDINARY_API_SECRET: 'test-secret',
		STORAGE_INCOMPLETE_DRIVER: 'cloudinary',
		STORAGE_INCOMPLETE_CLOUD_NAME: 'test-cloud',
		STORAGE_INCOMPLETE_API_SECRET: 'test-secret',
		STORAGE_LOCAL_DRIVER: 'local',
		STORAGE_LOCAL_ROOT: root,
	});

	process.env['CLOUDINARY_URL'] = 'not-a-cloudinary-url';

	// The GCS driver skips the key file when an emulator host is configured.
	vi.stubEnv('STORAGE_EMULATOR_HOST', undefined);
});

afterAll(async () => {
	vi.unstubAllEnvs();
	delete process.env['CLOUDINARY_URL'];
	await rm(root, { recursive: true, force: true });
});

describe('A caller that resumes while storage is being set up', () => {
	test('gets the manager only after every location is registered', async () => {
		_cache.storage = null;

		const first = getStorage();
		await import('@cairncms/storage');
		const second = await getStorage();

		expect(() => second.location('local')).not.toThrow();
		expect(second).toBe(await first);
	});
});

describe('Cloudinary locations ahead of a local one, with a malformed CLOUDINARY_URL', () => {
	test('registers both locations, and the local one keeps working', async () => {
		const storage = await getStorage();
		const local = storage.location('local');

		await local.write('probe.txt', Readable.from(['local bytes']));

		expect(await text(await local.read('probe.txt'))).toBe('local bytes');
	});

	test('fails only the Cloudinary location operations', async () => {
		const storage = await getStorage();

		await expect(storage.location('cloudinary').stat('a.txt')).rejects.toThrow("Can't load the Cloudinary SDK");
	});

	test('rejects a Cloudinary location registered without its API key', async () => {
		const storage = await getStorage();

		await expect(storage.location('incomplete').stat('a.txt')).rejects.toThrow(
			'Cloudinary storage is missing its API key.'
		);
	});
});

describe('A Google Cloud Storage location with an incomplete service account key, ahead of a local one', () => {
	test('registers both locations, and the local one keeps working', async () => {
		const storage = await getStorage();
		const local = storage.location('local');

		await local.write('gcs-probe.txt', Readable.from(['local bytes']));

		expect(await text(await local.read('gcs-probe.txt'))).toBe('local bytes');
	});

	test('fails only the Google Cloud Storage location operations', async () => {
		const storage = await getStorage();

		await expect(storage.location('gcs').stat('a.txt')).rejects.toThrow('client_email');
	});
});

describe('A location whose driver does not exist, ahead of a local one', () => {
	test('registers the local one, which keeps working', async () => {
		const storage = await getStorage();
		const local = storage.location('local');

		await local.write('broken-probe.txt', Readable.from(['local bytes']));

		expect(await text(await local.read('broken-probe.txt'))).toBe('local bytes');
	});

	test('fails only the operations of the location without a driver', async () => {
		const storage = await getStorage();

		await expect(storage.location('broken').stat('a.txt')).rejects.toThrow(
			`Storage location "broken" is unavailable: its driver "bogus" doesn't exist.`
		);
	});
});

describe('A local location with an empty root, ahead of a local one with its own root', () => {
	test('is unavailable instead of using the working directory', async () => {
		const storage = await getStorage();

		await expect(storage.location('blank').stat('blank-probe.txt')).rejects.toThrow(
			`Storage location "blank" is unavailable: the "local" driver rejected its STORAGE_BLANK_* settings (Error).`
		);
	});
});
