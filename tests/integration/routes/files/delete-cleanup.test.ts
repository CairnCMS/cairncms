import { DeleteObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect } from 'vitest';
import * as common from '../../common/functions';
import type { Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { withSettings } from '../../fixtures/settings';
import { createStorageTest, type StorageService } from '../../fixtures/storage';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const test = createStorageTest();

const imagePath = fileURLToPath(new URL('../../fixtures/assets/directus.png', import.meta.url));

async function storedKeys(storage: StorageService, id: string) {
	const listed = await storage.client.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: id }), {
		abortSignal: AbortSignal.timeout(10_000),
	});

	return (listed.Contents ?? []).map((object) => object.Key).sort();
}

async function upload(api: Api, token: string) {
	const response = await setupRequest(api.url)
		.post('/files')
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 's3')
		.attach('file', createReadStream(imagePath));

	return response.body.data as Record<string, unknown> & { id: string };
}

async function createThumbnail(api: Api, id: string) {
	await withSettings(api, { storage_asset_transform: 'all' }, async () => {
		await setupRequest(api.url)
			.get(`/assets/${id}`)
			.query({ width: 20 })
			.set('Authorization', `Bearer ${api.adminToken}`);
	});
}

async function fileRows(api: Api, id: string) {
	const response = await setupRequest(api.url)
		.get('/files')
		.query({ filter: JSON.stringify({ id: { _eq: id } }), fields: 'id,filename_disk' })
		.set('Authorization', `Bearer ${api.adminToken}`);

	return response.body.data as { id: string; filename_disk: string | null }[];
}

function deleteFile(api: Api, token: string, id: string) {
	return request(api.url).delete(`/files/${id}`).set('Authorization', `Bearer ${token}`);
}

async function createDeleter(api: Api, name: string) {
	const role = await common.CreateRole(api, { name, appAccessEnabled: false, adminAccessEnabled: false });
	const ownFiles = { uploaded_by: { _eq: '$CURRENT_USER' } };

	for (const [action, fields, permissions] of [
		['create', ['*'], {}],
		['read', ['id', 'storage'], {}],
		['delete', ['*'], ownFiles],
	] as const) {
		await setupRequest(api.url)
			.post('/permissions')
			.set('Authorization', `Bearer ${api.adminToken}`)
			.send({ role: role.id, collection: 'directus_files', action, fields, permissions });
	}

	const token = `${name}-token`;
	await common.CreateUser(api, { token, email: `${name}@example.com`, role: role.id });
	return token;
}

describe('DELETE /files in an S3 location', () => {
	test('a role that reads only id and storage deletes its file and every object under it', async ({ api, storage }) => {
		const token = await createDeleter(api, 'id-storage-deleter');
		const file = await upload(api, token);

		expect(Object.keys(file).sort()).toEqual(['id', 'storage']);

		await createThumbnail(api, file.id);

		expect(await storedKeys(storage, file.id)).toHaveLength(2);

		const response = await deleteFile(api, token, file.id);

		expect(response.statusCode).toBe(204);
		expect(await storedKeys(storage, file.id)).toEqual([]);
		expect(await fileRows(api, file.id)).toEqual([]);
	});

	test("a role that can read another user's file but only delete its own leaves the other's objects in place", async ({
		api,
		storage,
	}) => {
		const token = await createDeleter(api, 'own-file-deleter');
		const other = await upload(api, api.adminToken);
		const own = await upload(api, token);

		await createThumbnail(api, other.id);

		const otherKeys = await storedKeys(storage, other.id);

		expect(otherKeys).toHaveLength(2);

		const readable = await request(api.url).get(`/files/${other.id}`).set('Authorization', `Bearer ${token}`);

		expect(readable.statusCode).toBe(200);
		expect(readable.body.data).toEqual({ id: other.id, storage: 's3' });

		const refused = await deleteFile(api, token, other.id);

		expect(refused.statusCode).toBe(403);

		const deleted = await deleteFile(api, token, own.id);

		expect(deleted.statusCode).toBe(204);
		expect(await storedKeys(storage, own.id)).toEqual([]);
		expect(await storedKeys(storage, other.id)).toEqual(otherKeys);
		expect(await fileRows(api, other.id)).toHaveLength(1);
	});

	test("a batch delete that includes another user's file is refused and changes nothing", async ({ api, storage }) => {
		const token = await createDeleter(api, 'batch-deleter');
		const own = await upload(api, token);
		const other = await upload(api, api.adminToken);

		await createThumbnail(api, own.id);
		await createThumbnail(api, other.id);

		const ownKeys = await storedKeys(storage, own.id);
		const otherKeys = await storedKeys(storage, other.id);
		const ownRows = await fileRows(api, own.id);
		const otherRows = await fileRows(api, other.id);

		expect(ownKeys).toHaveLength(2);
		expect(otherKeys).toHaveLength(2);
		expect(ownRows).toEqual([{ id: own.id, filename_disk: expect.stringMatching(new RegExp(`^${own.id}`)) }]);
		expect(otherRows).toEqual([{ id: other.id, filename_disk: expect.stringMatching(new RegExp(`^${other.id}`)) }]);

		for (const id of [own.id, other.id]) {
			const readable = await request(api.url).get(`/files/${id}`).set('Authorization', `Bearer ${token}`);

			expect(readable.statusCode).toBe(200);
			expect(readable.body.data).toEqual({ id, storage: 's3' });
		}

		const refused = await request(api.url)
			.delete('/files')
			.set('Authorization', `Bearer ${token}`)
			.send([own.id, other.id]);

		expect(refused.statusCode).toBe(403);
		expect(await fileRows(api, own.id)).toEqual(ownRows);
		expect(await fileRows(api, other.id)).toEqual(otherRows);
		expect(await storedKeys(storage, own.id)).toEqual(ownKeys);
		expect(await storedKeys(storage, other.id)).toEqual(otherKeys);
	});

	test('deleting a record whose object was removed out of band succeeds', async ({ api, storage }) => {
		const file = await upload(api, api.adminToken);
		const [row] = await fileRows(api, file.id);

		expect(await storedKeys(storage, file.id)).toEqual([row!.filename_disk]);

		await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: row!.filename_disk! }), {
			abortSignal: AbortSignal.timeout(10_000),
		});

		expect(await storedKeys(storage, file.id)).toEqual([]);

		const response = await deleteFile(api, api.adminToken, file.id);

		expect(response.statusCode).toBe(204);
		expect(await fileRows(api, file.id)).toEqual([]);
	});

	test('deleting a metadata-only record succeeds', async ({ api, storage }) => {
		const created = await setupRequest(api.url)
			.post('/files')
			.set('Authorization', `Bearer ${api.adminToken}`)
			.send({ storage: 's3', filename_download: 'notes.txt', title: 'Notes', type: 'text/plain' });

		const id = created.body.data.id as string;

		expect(await fileRows(api, id)).toEqual([{ id, filename_disk: null }]);

		const response = await deleteFile(api, api.adminToken, id);

		expect(response.statusCode).toBe(204);
		expect(await fileRows(api, id)).toEqual([]);
		expect(await storedKeys(storage, id)).toEqual([]);
	});
});
