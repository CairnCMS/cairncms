import { createReadStream, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect } from 'vitest';
import * as common from '../../common/functions';
import { createAzureStorageTest, type AzureStorageService } from '../../fixtures/azure-storage';
import type { Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { withSettings } from '../../fixtures/settings';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const test = createAzureStorageTest({ env: { STORAGE_AZURE_ROOT: 'uploads' } });

const assetsDirectory = fileURLToPath(new URL('../../fixtures/assets/', import.meta.url));
const originalPath = path.join(assetsDirectory, 'directus.png');
const replacementPath = path.join(assetsDirectory, 'layers.png');

type StoredFile = { id: string; filename_disk: string };

async function storedNames(storage: AzureStorageService, id: string) {
	const names: string[] = [];

	const blobs = storage.container.listBlobsFlat({ prefix: `uploads/${id}`, abortSignal: AbortSignal.timeout(10_000) });

	for await (const blob of blobs) names.push(blob.name);

	return names.sort();
}

async function storedBytes(storage: AzureStorageService, name: string) {
	return storage.container
		.getBlobClient(name)
		.downloadToBuffer(0, undefined, { abortSignal: AbortSignal.timeout(10_000) });
}

async function upload(api: Api, token: string, file: Buffer | string = originalPath, filename = 'directus.png') {
	const response = await setupRequest(api.url)
		.post('/files')
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 'azure')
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

async function expectOriginalAndThumbnail(storage: AzureStorageService, file: StoredFile) {
	const names = await storedNames(storage, file.id);

	expect(names).toHaveLength(2);

	expect(names).toEqual(
		expect.arrayContaining([`uploads/${file.filename_disk}`, expect.stringContaining(`uploads/${file.id}__`)])
	);
}

function replace(api: Api, token: string, id: string) {
	return request(api.url)
		.patch(`/files/${id}`)
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 'azure')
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

describe('/files in an Azure location with a root', () => {
	test('stores a file under the root and reads it back whole and by range', async ({ api, azureStorage }) => {
		const originalBytes = readFileSync(originalPath);
		const file = await upload(api, api.adminToken);
		const name = `uploads/${file.filename_disk}`;

		expect(await storedNames(azureStorage, file.id)).toEqual([name]);
		expect(Buffer.compare(await storedBytes(azureStorage, name), originalBytes)).toBe(0);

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

	test('stores a file larger than one block in several blocks', async ({ api, azureStorage }) => {
		const largeBytes = randomBytes(9 * 1024 * 1024);
		const file = await upload(api, api.adminToken, largeBytes, 'large.bin');
		const name = `uploads/${file.filename_disk}`;

		const { committedBlocks = [] } = await azureStorage.container
			.getBlockBlobClient(name)
			.getBlockList('committed', { abortSignal: AbortSignal.timeout(10_000) });

		expect(committedBlocks.length).toBeGreaterThan(1);
		expect(committedBlocks.reduce((total, block) => total + block.size, 0)).toBe(largeBytes.length);
		expect(Buffer.compare(await storedBytes(azureStorage, name), largeBytes)).toBe(0);

		const asset = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(asset.statusCode).toBe(200);
		expect(Buffer.compare(asset.body, largeBytes)).toBe(0);
	});

	test('replacing a file keeps the new blob and removes the previous ones', async ({ api, azureStorage }) => {
		const replacementBytes = readFileSync(replacementPath);
		const owner = await createUploader(api, 'azure-replace-owner');
		const file = await upload(api, owner);

		await createThumbnail(api, file.id);
		await expectOriginalAndThumbnail(azureStorage, file);

		const replaced = await replace(api, owner, file.id);

		expect(replaced.statusCode).toBe(200);

		const filenameDisk = replaced.body.data.filename_disk;

		expect(filenameDisk).not.toBe(file.filename_disk);
		expect(await storedNames(azureStorage, file.id)).toEqual([`uploads/${filenameDisk}`]);
		expect(Buffer.compare(await storedBytes(azureStorage, `uploads/${filenameDisk}`), replacementBytes)).toBe(0);

		const asset = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(asset.statusCode).toBe(200);
		expect(Buffer.compare(asset.body, replacementBytes)).toBe(0);
	});

	test('deleting a file removes its blob and thumbnail', async ({ api, azureStorage }) => {
		const file = await upload(api, api.adminToken);

		await createThumbnail(api, file.id);
		await expectOriginalAndThumbnail(azureStorage, file);

		const deleted = await request(api.url).delete(`/files/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(deleted.statusCode).toBe(204);
		expect(await storedNames(azureStorage, file.id)).toEqual([]);
	});

	test("another user can't read or replace a file", async ({ api, azureStorage }) => {
		const owner = await createUploader(api, 'azure-owner');
		const intruder = await createUploader(api, 'azure-intruder');
		const file = await upload(api, owner);
		const name = `uploads/${file.filename_disk}`;

		const ownRead = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${owner}`);

		expect(ownRead.statusCode).toBe(200);

		const read = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${intruder}`);

		expect(read.statusCode).toBe(403);

		const refused = await replace(api, intruder, file.id).set('Connection', 'keep-alive');

		expect(refused.statusCode).toBe(403);
		expect(await storedNames(azureStorage, file.id)).toEqual([name]);
		expect(Buffer.compare(await storedBytes(azureStorage, name), readFileSync(originalPath))).toBe(0);
	});
});
