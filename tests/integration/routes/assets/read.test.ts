import { describe, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import * as common from '../../common/functions';
import type { Api } from '../../fixtures/environment';
import { createStorageTest } from '../../fixtures/storage';
import request, { setupRequest } from '../../fixtures/request';
import { createReadStream, readFileSync } from 'fs';
import path from 'path';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

const test = createStorageTest();

initializeFixtures();

const assetsDirectory = [fileURLToPath(new URL('../../fixtures/assets/', import.meta.url))];
const storages = ['local', 's3'];

const imageFile = {
	name: 'directus.png',
	type: 'image/png',
	filesize: '7136',
};

const imageFilePath = path.join(...assetsDirectory, imageFile.name);

const partialReads = [
	{ name: 'bounded', header: 'bytes=1-4', start: 1, end: 4 },
	{ name: 'open', header: 'bytes=7130-', start: 7130, end: 7135 },
	{ name: 'suffix', header: 'bytes=-6', start: 7130, end: 7135 },
	{ name: 'first byte', header: 'bytes=0-0', start: 0, end: 0 },
	{ name: 'middle byte', header: 'bytes=5-5', start: 5, end: 5 },
	{ name: 'last byte', header: 'bytes=7135-7135', start: 7135, end: 7135 },
	{ name: 'mixed-case unit', header: 'ByTeS=0-0', start: 0, end: 0 },
];

const unsatisfiableReads = [
	{ name: 'a start at the end of the file', header: 'bytes=7136-' },
	{ name: 'an empty suffix', header: 'bytes=-0' },
];

async function uploadImage(api: Api, storage: string): Promise<string> {
	const response = await setupRequest(api.url)
		.post('/files')
		.set('Authorization', `Bearer ${api.adminToken}`)
		.field('storage', storage)
		.attach('file', createReadStream(imageFilePath));

	expect(response.body.data.storage).toBe(storage);

	return response.body.data.id;
}

describe('/assets', () => {
	describe('GET /assets/:id', () => {
		describe.each(storages)('Storage: %s', (storage) => {
			test('REST', async ({ api }) => {
				const id = await uploadImage(api, storage);

				const response = await request(api.url).get(`/assets/${id}`).set('Authorization', `Bearer ${api.adminToken}`);

				expect(response.statusCode).toBe(200);
				expect(response.headers['content-type']).toBe(imageFile.type);
				expect(response.headers['content-length']).toBe(imageFile.filesize);
				expect(Buffer.compare(response.body, await readFileSync(imageFilePath))).toBe(0);
			});

			for (const { name, header, start, end } of partialReads) {
				test(`REST ${name} range`, async ({ api }) => {
					const id = await uploadImage(api, storage);

					const response = await request(api.url)
						.get(`/assets/${id}`)
						.set('Authorization', `Bearer ${api.adminToken}`)
						.set('Range', header);

					expect(response.statusCode).toBe(206);
					expect(response.headers['content-range']).toBe(`bytes ${start}-${end}/${imageFile.filesize}`);
					expect(response.headers['content-length']).toBe(String(end - start + 1));
					expect(Buffer.compare(response.body, readFileSync(imageFilePath).subarray(start, end + 1))).toBe(0);
				});
			}

			for (const { name, header } of unsatisfiableReads) {
				test(`REST refuses ${name} and reports the size`, async ({ api }) => {
					const id = await uploadImage(api, storage);

					const response = await request(api.url)
						.get(`/assets/${id}`)
						.set('Authorization', `Bearer ${api.adminToken}`)
						.set('Range', header);

					expect(response.statusCode).toBe(416);
					expect(response.headers['content-range']).toBe(`bytes */${imageFile.filesize}`);
				});
			}

			test('REST measures a range against the stored file when its size is unknown', async ({ api }) => {
				const id = await uploadImage(api, storage);

				expect(await api.database('directus_files').where({ id }).update({ filesize: null })).toBe(1);

				const response = await request(api.url)
					.get(`/assets/${id}`)
					.set('Authorization', `Bearer ${api.adminToken}`)
					.set('Range', 'bytes=1-4');

				expect(response.statusCode).toBe(206);
				expect(response.headers['content-range']).toBe(`bytes 1-4/${imageFile.filesize}`);
				expect(Buffer.compare(response.body, readFileSync(imageFilePath).subarray(1, 5))).toBe(0);
			});

			test('REST serves an empty file whole', async ({ api }) => {
				const upload = await setupRequest(api.url)
					.post('/files')
					.set('Authorization', `Bearer ${api.adminToken}`)
					.field('storage', storage)
					.attach('file', Buffer.alloc(0), { filename: 'empty.txt', contentType: 'text/plain' });

				for (const header of ['bytes=-1', 'bytes=0-']) {
					const response = await request(api.url)
						.get(`/assets/${upload.body.data.id}`)
						.set('Authorization', `Bearer ${api.adminToken}`)
						.set('Range', header)
						.responseType('arraybuffer');

					expect(response.statusCode).toBe(200);
					expect(response.headers['content-range']).toBeUndefined();
					expect(response.headers['content-length']).toBe('0');
					expect(response.body).toHaveLength(0);
				}
			});

			test('REST ignores a range unit other than bytes', async ({ api }) => {
				const id = await uploadImage(api, storage);

				const response = await request(api.url)
					.get(`/assets/${id}`)
					.set('Authorization', `Bearer ${api.adminToken}`)
					.set('Range', 'kilobytes=0-0');

				expect(response.statusCode).toBe(200);
				expect(response.headers['content-length']).toBe(imageFile.filesize);
				expect(Buffer.compare(response.body, readFileSync(imageFilePath))).toBe(0);
			});

			test('HEAD ignores Range', async ({ api }) => {
				const id = await uploadImage(api, storage);

				for (const header of [undefined, 'bytes=1-4', 'bytes=0-0', 'bytes=9999-']) {
					const head = request(api.url).head(`/assets/${id}`).set('Authorization', `Bearer ${api.adminToken}`);
					const response = await (header === undefined ? head : head.set('Range', header));

					expect(response.statusCode).toBe(200);
					expect(response.headers['content-length']).toBe(imageFile.filesize);
					expect(response.headers['content-range']).toBeUndefined();
				}
			});

			test('REST refuses a caller without read access before measuring the range', async ({ api }) => {
				const id = await uploadImage(api, storage);

				const role = await common.CreateRole(api, {
					name: `no-file-access-${storage}`,
					appAccessEnabled: false,
					adminAccessEnabled: false,
				});

				await common.CreateUser(api, {
					token: `no-file-access-${storage}-token`,
					email: `no-file-access-${storage}@example.com`,
					role: role.id,
				});

				const response = await request(api.url)
					.get(`/assets/${id}`)
					.set('Authorization', `Bearer no-file-access-${storage}-token`)
					.set('Range', 'bytes=9999-');

				expect(response.statusCode).toBe(403);
				expect(response.headers['content-range']).toBeUndefined();
				expect(JSON.stringify(response.body)).not.toContain(imageFile.filesize);
			});
		});
	});
});
