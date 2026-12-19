import { describe, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import * as common from '../../common/functions';
import type { Api } from '../../fixtures/environment';
import { createStorageTest } from '../../fixtures/storage';
import request, { setupRequest } from '../../fixtures/request';
import { withSettings } from '../../fixtures/settings';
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

function pngSize(buffer: Buffer): { width: number; height: number } {
	return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function getAsset(api: Api, id: string, query: Record<string, unknown>, headers: Record<string, string> = {}) {
	let asset = request(api.url).get(`/assets/${id}`).query(query).set('Authorization', `Bearer ${api.adminToken}`);

	for (const [name, value] of Object.entries(headers)) asset = asset.set(name, value);

	return asset.responseType('arraybuffer');
}

function headAsset(api: Api, id: string, query: Record<string, unknown>, headers: Record<string, string> = {}) {
	let asset = request(api.url).head(`/assets/${id}`).query(query).set('Authorization', `Bearer ${api.adminToken}`);

	for (const [name, value] of Object.entries(headers)) asset = asset.set(name, value);

	return asset;
}

function expectWholeTransformation(ranged: { statusCode: number; headers: Record<string, string>; body: Buffer }) {
	expect(ranged.statusCode).toBe(200);
	expect(ranged.headers['accept-ranges']).toBe('none');
	expect(ranged.headers['content-range']).toBeUndefined();
	expect(ranged.headers['content-length']).toBe(String(ranged.body.length));
}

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

			test('REST returns a transformation whole on its first, ranged request', async ({ api }) => {
				const id = await uploadImage(api, storage);

				await withSettings(api, { storage_asset_transform: 'all' }, async () => {
					for (const [width, header] of [
						[20, 'bytes=10-'],
						[21, 'bytes=9999-'],
					] as const) {
						const ranged = await getAsset(api, id, { width }, { Range: header });
						const whole = await getAsset(api, id, { width });

						expectWholeTransformation(ranged);
						expectWholeTransformation(whole);
						expect(pngSize(ranged.body).width).toBe(width);
						expect(Buffer.compare(ranged.body, whole.body)).toBe(0);
					}
				});
			});

			test('REST returns a cached transformation whole for any range', async ({ api }) => {
				const id = await uploadImage(api, storage);

				await withSettings(api, { storage_asset_transform: 'all' }, async () => {
					const first = await getAsset(api, id, { width: 30 });

					expectWholeTransformation(first);

					for (const header of ['bytes=10-', 'bytes=-6', 'bytes=9999-']) {
						const ranged = await getAsset(api, id, { width: 30 }, { Range: header });

						expectWholeTransformation(ranged);
						expect(pngSize(ranged.body).width).toBe(30);
						expect(Buffer.compare(ranged.body, first.body)).toBe(0);
					}
				});
			});

			test('REST returns presets and negotiated formats whole for a range', async ({ api }) => {
				const id = await uploadImage(api, storage);

				const preset = {
					key: `ranges-${storage}`,
					fit: 'cover',
					width: 22,
					height: 22,
					quality: null,
					withoutEnlargement: null,
					format: 'png',
					transforms: [],
				};

				await withSettings(api, { storage_asset_transform: 'all', storage_asset_presets: [preset] }, async () => {
					for (let pass = 0; pass < 2; pass++) {
						const ranged = await getAsset(api, id, { key: preset.key }, { Range: 'bytes=0-99' });
						const whole = await getAsset(api, id, { key: preset.key });

						expectWholeTransformation(ranged);
						expectWholeTransformation(whole);
						expect(ranged.headers['content-type']).toBe('image/png');
						expect(pngSize(ranged.body).width).toBe(22);
						expect(Buffer.compare(ranged.body, whole.body)).toBe(0);
					}

					const query = { format: 'auto', width: 25 };
					const ranged = await getAsset(api, id, query, { Accept: 'image/webp', Range: 'bytes=0-99' });
					const whole = await getAsset(api, id, query, { Accept: 'image/webp' });

					expectWholeTransformation(ranged);
					expectWholeTransformation(whole);
					expect(ranged.headers['content-type']).toBe('image/webp');
					expect(ranged.headers['vary']).toContain('Accept');
					expect(Buffer.compare(ranged.body, whole.body)).toBe(0);
				});
			});

			test('HEAD answers a transformation without ranges, cold or cached', async ({ api }) => {
				const id = await uploadImage(api, storage);

				await withSettings(api, { storage_asset_transform: 'all' }, async () => {
					const cold = await headAsset(api, id, { width: 23 });

					expect(cold.statusCode).toBe(200);
					expect(cold.headers['accept-ranges']).toBe('none');
					expect(cold.headers['content-length']).toBeUndefined();

					const whole = await getAsset(api, id, { width: 23 });

					expectWholeTransformation(whole);

					for (const headers of [{}, { Range: 'bytes=0-0' }] as Record<string, string>[]) {
						const cached = await headAsset(api, id, { width: 23 }, headers);

						expect(cached.statusCode).toBe(200);
						expect(cached.headers['accept-ranges']).toBe('none');
						expect(cached.headers['content-length']).toBe(String(whole.body.length));
					}
				});
			});

			test('REST keeps ranges for a file the transformation leaves unchanged', async ({ api }) => {
				const text = Buffer.from('plain text file for range checks\n');

				const upload = await setupRequest(api.url)
					.post('/files')
					.set('Authorization', `Bearer ${api.adminToken}`)
					.field('storage', storage)
					.attach('file', text, { filename: 'notes.txt', contentType: 'text/plain' });

				await withSettings(api, { storage_asset_transform: 'all' }, async () => {
					const response = await getAsset(api, upload.body.data.id, { width: 20 }, { Range: 'bytes=1-4' });

					expect(response.statusCode).toBe(206);
					expect(response.headers['accept-ranges']).toBe('bytes');
					expect(response.headers['content-range']).toBe(`bytes 1-4/${text.length}`);
					expect(Buffer.compare(response.body, text.subarray(1, 5))).toBe(0);
				});
			});
		});
	});
});
