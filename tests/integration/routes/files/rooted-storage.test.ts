import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { createReadStream, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect } from 'vitest';
import * as common from '../../common/functions';
import type { Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { withSettings } from '../../fixtures/settings';
import { createStorageTest, type StorageService } from '../../fixtures/storage';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const test = createStorageTest({ env: { STORAGE_S3_ROOT: 'uploads' } });

const assetsDirectory = fileURLToPath(new URL('../../fixtures/assets/', import.meta.url));
const originalPath = path.join(assetsDirectory, 'directus.png');
const replacementPath = path.join(assetsDirectory, 'layers.png');

type StoredFile = { id: string; filename_disk: string };

async function storedKeys(storage: StorageService, id: string) {
	const listed = await storage.client.send(
		new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: `uploads/${id}` }),
		{ abortSignal: AbortSignal.timeout(10_000) }
	);

	return (listed.Contents ?? []).map((object) => object.Key).sort();
}

async function storedBytes(storage: StorageService, key: string) {
	const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }), {
		abortSignal: AbortSignal.timeout(10_000),
	});

	return Buffer.from(await object.Body!.transformToByteArray());
}

async function upload(api: Api, token: string) {
	const response = await setupRequest(api.url)
		.post('/files')
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 's3')
		.attach('file', createReadStream(originalPath));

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

async function expectOriginalAndThumbnail(storage: StorageService, file: StoredFile) {
	const keys = await storedKeys(storage, file.id);

	expect(keys).toHaveLength(2);

	expect(keys).toEqual(
		expect.arrayContaining([`uploads/${file.filename_disk}`, expect.stringContaining(`uploads/${file.id}__`)])
	);
}

function replace(api: Api, token: string, id: string) {
	return request(api.url)
		.patch(`/files/${id}`)
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 's3')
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

describe('/files in an S3 location with a root', () => {
	test('replacing a file keeps the new object and removes the previous ones', async ({ api, storage }) => {
		const replacementBytes = readFileSync(replacementPath);
		const file = await upload(api, api.adminToken);

		await createThumbnail(api, file.id);
		await expectOriginalAndThumbnail(storage, file);

		const replaced = await replace(api, api.adminToken, file.id);

		expect(replaced.statusCode).toBe(200);

		const filenameDisk = replaced.body.data.filename_disk;

		expect(filenameDisk).not.toBe(file.filename_disk);
		expect(await storedKeys(storage, file.id)).toEqual([`uploads/${filenameDisk}`]);

		const stored = await storedBytes(storage, `uploads/${filenameDisk}`);
		const asset = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(Buffer.compare(stored, replacementBytes)).toBe(0);
		expect(asset.statusCode).toBe(200);
		expect(Buffer.compare(asset.body, replacementBytes)).toBe(0);
	});

	test('replacing a file whose download name holds a backslash keeps the replacement readable', async ({
		api,
		storage,
	}) => {
		const replacementBytes = readFileSync(replacementPath);
		const file = await upload(api, api.adminToken);

		await setupRequest(api.url)
			.patch(`/files/${file.id}`)
			.set('Authorization', `Bearer ${api.adminToken}`)
			.send({ filename_download: 'report.v1\\final' });

		const renamed = await setupRequest(api.url)
			.get(`/files/${file.id}`)
			.query({ fields: 'filename_download' })
			.set('Authorization', `Bearer ${api.adminToken}`);

		expect(renamed.body.data.filename_download).toBe('report.v1\\final');

		const replaced = await replace(api, api.adminToken, file.id);

		expect(replaced.statusCode).toBe(200);

		const filenameDisk = replaced.body.data.filename_disk;

		expect(replaced.body.data.filename_download).toBe('report.v1\\final');
		expect(filenameDisk).toMatch(new RegExp(`^${file.id}-[A-Za-z0-9_-]{10}\\.png$`));
		expect(await storedKeys(storage, file.id)).toEqual([`uploads/${filenameDisk}`]);
		expect(Buffer.compare(await storedBytes(storage, `uploads/${filenameDisk}`), replacementBytes)).toBe(0);

		const asset = await request(api.url).get(`/assets/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(asset.statusCode).toBe(200);
		expect(Buffer.compare(asset.body, replacementBytes)).toBe(0);
	});

	test('deleting a file removes its object and thumbnail', async ({ api, storage }) => {
		const file = await upload(api, api.adminToken);

		await createThumbnail(api, file.id);
		await expectOriginalAndThumbnail(storage, file);

		const deleted = await request(api.url).delete(`/files/${file.id}`).set('Authorization', `Bearer ${api.adminToken}`);

		expect(deleted.statusCode).toBe(204);
		expect(await storedKeys(storage, file.id)).toEqual([]);
	});

	test("replacing a file leaves another user's file untouched", async ({ api, storage }) => {
		const owner = await createUploader(api, 'rooted-replace-owner');
		const other = await createUploader(api, 'rooted-replace-other');
		const ownFile = await upload(api, owner);
		const otherFile = await upload(api, other);
		const otherKey = `uploads/${otherFile.filename_disk}`;

		expect(await storedKeys(storage, otherFile.id)).toEqual([otherKey]);

		const replaced = await replace(api, owner, ownFile.id);

		expect(replaced.statusCode).toBe(200);
		expect(replaced.body.data.id).toBe(ownFile.id);
		expect(replaced.body.data.filename_disk).not.toBe(ownFile.filename_disk);
		expect(await storedKeys(storage, otherFile.id)).toEqual([otherKey]);
		expect(Buffer.compare(await storedBytes(storage, otherKey), readFileSync(originalPath))).toBe(0);
	});

	test('a refused replacement keeps the original object', async ({ api, storage }) => {
		const owner = await createUploader(api, 'rooted-refused-owner');
		const intruder = await createUploader(api, 'rooted-refused-intruder');
		const file = await upload(api, owner);
		const key = `uploads/${file.filename_disk}`;

		expect(await storedKeys(storage, file.id)).toEqual([key]);

		const refused = await replace(api, intruder, file.id).set('Connection', 'keep-alive');

		expect(refused.statusCode).toBe(403);
		expect(await storedKeys(storage, file.id)).toEqual([key]);
		expect(Buffer.compare(await storedBytes(storage, key), readFileSync(originalPath))).toBe(0);
	});
});
