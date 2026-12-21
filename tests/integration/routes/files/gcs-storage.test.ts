import { createReadStream, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect } from 'vitest';
import * as common from '../../common/functions';
import { createGcsStorageTest, type GcsStorageService } from '../../fixtures/gcs-storage';
import type { Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { withSettings } from '../../fixtures/settings';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const test = createGcsStorageTest({ env: { STORAGE_GCS_ROOT: 'uploads' } });

const assetsDirectory = fileURLToPath(new URL('../../fixtures/assets/', import.meta.url));
const originalPath = path.join(assetsDirectory, 'directus.png');
const replacementPath = path.join(assetsDirectory, 'layers.png');

type StoredFile = { id: string; filename_disk: string };

async function upload(api: Api, token: string, file: Buffer | string = originalPath, filename = 'directus.png') {
	const response = await setupRequest(api.url)
		.post('/files')
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 'gcs')
		.attach('file', typeof file === 'string' ? createReadStream(file) : file, filename);

	return response.body.data as StoredFile;
}

async function createThumbnail(api: Api, id: string) {
	await withSettings(api, { storage_asset_transform: 'all' }, async () => {
		await setupRequest(api.url)
			.get(`/assets/${id}`)
			.query({ width: 20 })
			.set('Authorization', `Bearer ${api.adminToken}`);
	});
}

async function expectOriginalAndThumbnail(storage: GcsStorageService, file: StoredFile) {
	const names = await storage.names(`uploads/${file.id}`);

	expect(names).toHaveLength(2);

	expect(names).toEqual(
		expect.arrayContaining([`uploads/${file.filename_disk}`, expect.stringContaining(`uploads/${file.id}__`)])
	);
}

function replace(api: Api, token: string, id: string) {
	return request(api.url)
		.patch(`/files/${id}`)
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 'gcs')
		.attach('file', createReadStream(replacementPath));
}

async function createUploader(api: Api, name: string) {
	const role = await common.CreateRole(api, { name, appAccessEnabled: false, adminAccessEnabled: false });
	const ownFiles = { uploaded_by: { _eq: '$CURRENT_USER' } };

	for (const [action, permissions] of [
		['create', {}],
		['read', ownFiles],
		['update', ownFiles],
	] as const) {
		await setupRequest(api.url)
			.post('/permissions')
			.set('Authorization', `Bearer ${api.adminToken}`)
			.send({ role: role.id, collection: 'directus_files', action, fields: ['*'], permissions });
	}

	const token = `${name}-token`;
	await common.CreateUser(api, { token, email: `${name}@example.com`, role: role.id });
	return token;
}

describe('/files in a GCS location with a root', () => {
	test('stores a file under the root and reads it back whole and by range', async ({ api, gcsStorage }) => {
		const originalBytes = readFileSync(originalPath);
		const file = await upload(api, api.adminToken);
		const name = `uploads/${file.filename_disk}`;

		expect(await gcsStorage.names(`uploads/${file.id}`)).toEqual([name]);
		expect(Buffer.compare(await gcsStorage.bytes(name), originalBytes)).toBe(0);

		const asset = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(asset.statusCode).toBe(200);
		expect(Buffer.compare(asset.body, originalBytes)).toBe(0);

		const head = await request(api.url).head(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(head.statusCode).toBe(200);
		expect(head.headers['content-length']).toBe(String(originalBytes.length));

		const range = await request(api.url)
			.get(`/assets/${file.id}`)
			.set('Authorization', `Bearer ${api.adminToken}`)
			.set('Range', 'bytes=1-4');

		expect(range.statusCode).toBe(206);
		expect(range.headers['content-range']).toBe(`bytes 1-4/${originalBytes.length}`);
		expect(range.headers['content-length']).toBe('4');
		expect(Buffer.compare(range.body, originalBytes.subarray(1, 5))).toBe(0);
	});

	test('stores a larger file and reads it back whole', async ({ api, gcsStorage }) => {
		const largeBytes = randomBytes(9 * 1024 * 1024);
		const file = await upload(api, api.adminToken, largeBytes, 'large.bin');

		expect(Buffer.compare(await gcsStorage.bytes(`uploads/${file.filename_disk}`), largeBytes)).toBe(0);

		const asset = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(asset.statusCode).toBe(200);
		expect(Buffer.compare(asset.body, largeBytes)).toBe(0);
	});

	test('replacing a file keeps the new object and removes the previous ones', async ({ api, gcsStorage }) => {
		const replacementBytes = readFileSync(replacementPath);
		const owner = await createUploader(api, 'gcs-replace-owner');
		const file = await upload(api, owner);

		await createThumbnail(api, file.id);
		await expectOriginalAndThumbnail(gcsStorage, file);

		const replaced = await replace(api, owner, file.id);

		expect(replaced.statusCode).toBe(200);

		const filenameDisk = replaced.body.data.filename_disk;

		expect(filenameDisk).not.toBe(file.filename_disk);
		expect(await gcsStorage.names(`uploads/${file.id}`)).toEqual([`uploads/${filenameDisk}`]);
		expect(Buffer.compare(await gcsStorage.bytes(`uploads/${filenameDisk}`), replacementBytes)).toBe(0);

		const asset = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(asset.statusCode).toBe(200);
		expect(Buffer.compare(asset.body, replacementBytes)).toBe(0);
	});

	test('deleting a file removes its object and thumbnail', async ({ api, gcsStorage }) => {
		const file = await upload(api, api.adminToken);

		await createThumbnail(api, file.id);
		await expectOriginalAndThumbnail(gcsStorage, file);

		const deleted = await request(api.url).delete(`/files/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(deleted.statusCode).toBe(204);
		expect(await gcsStorage.names(`uploads/${file.id}`)).toEqual([]);
	});

	test("another user can't read or replace a file", async ({ api, gcsStorage }) => {
		const owner = await createUploader(api, 'gcs-owner');
		const intruder = await createUploader(api, 'gcs-intruder');
		const file = await upload(api, owner);
		const name = `uploads/${file.filename_disk}`;

		const ownRead = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${owner}`);

		expect(ownRead.statusCode).toBe(200);

		const read = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${intruder}`);

		expect(read.statusCode).toBe(403);

		const refused = await replace(api, intruder, file.id).set('Connection', 'keep-alive');

		expect(refused.statusCode).toBe(403);
		expect(await gcsStorage.names(`uploads/${file.id}`)).toEqual([name]);
		expect(Buffer.compare(await gcsStorage.bytes(name), readFileSync(originalPath))).toBe(0);
	});
});
