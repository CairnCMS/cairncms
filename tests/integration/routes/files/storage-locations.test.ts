import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import * as common from '../../common/functions';
import { createApiTest, type Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const test = createApiTest({
	env: {
		STORAGE_LOCATIONS: 'local, spare ,broken,',
		STORAGE_SPARE_DRIVER: 'local',
		STORAGE_SPARE_ROOT: 'spare-uploads',
		STORAGE_BROKEN_DRIVER: 'bogus',
		STORAGE_STALE_DRIVER: 'missing',
	},
});

function upload(api: Api, token: string, title: string, storage?: string) {
	const call = request(api.url).post('/files').set('Authorization', `Bearer ${token}`);
	if (storage !== undefined) call.field('storage', storage);

	return call
		.field('title', title)
		.attach('file', Buffer.from(`${title} bytes`), { filename: `${title}.txt`, contentType: 'text/plain' });
}

function readAsset(api: Api, id: string) {
	return request(api.url).get(`/assets/${id}`).set('Authorization', `Bearer ${api.adminToken}`);
}

async function rowsTitled(api: Api, title: string) {
	return api.database('directus_files').where({ title });
}

describe('/files with several storage locations, one unusable', () => {
	test('health reports each listed location, with only the unusable one in error', async ({ api }) => {
		const response = await request(api.url).get('/server/health').set('Authorization', `Bearer ${api.adminToken}`);

		expect(response.statusCode).toBe(503);
		expect(response.body.status).toBe('error');
		expect(response.body.checks['storage:local:responseTime'][0].status).toBe('ok');
		expect(response.body.checks['storage:spare:responseTime'][0].status).toBe('ok');
		expect(response.body.checks['storage:broken:responseTime'][0].status).toBe('error');
		expect(response.body.checks).not.toHaveProperty('storage:locations');
	});

	test('health gives a user without admin access only the status', async ({ api }) => {
		const role = await common.CreateRole(api, {
			name: 'health-reader',
			appAccessEnabled: false,
			adminAccessEnabled: false,
		});

		await common.CreateUser(api, { token: 'health-reader-token', email: 'health-reader@example.com', role: role.id });

		const response = await request(api.url).get('/server/health').set('Authorization', 'Bearer health-reader-token');

		expect(response.body).toStrictEqual({ status: 'error' });
	});

	test('an upload without a location goes to the first listed location', async ({ api }) => {
		const response = await upload(api, api.adminToken, 'default-upload');

		expect(response.statusCode).toBe(200);
		expect(response.body.data.storage).toBe('local');
		expect((await readAsset(api, response.body.data.id)).text).toBe('default-upload bytes');
	});

	test('an upload to a second location with its own root is stored under that root and reads back', async ({ api }) => {
		const response = await upload(api, api.adminToken, 'spare-upload', 'spare');

		expect(response.statusCode).toBe(200);
		expect(response.body.data.storage).toBe('spare');

		const stored = response.body.data.filename_disk as string;

		expect(await readFile(join(api.directory, 'spare-uploads', stored), 'utf8')).toBe('spare-upload bytes');
		expect(existsSync(join(api.directory, 'uploads', stored))).toBe(false);
		expect((await readAsset(api, response.body.data.id)).text).toBe('spare-upload bytes');
	});

	test('an upload to the unusable location fails and leaves no file row', async ({ api }) => {
		const response = await upload(api, api.adminToken, 'broken-admin-upload', 'broken');

		expect(response.statusCode).toBe(503);
		expect(response.body.errors[0].extensions.code).toBe('SERVICE_UNAVAILABLE');
		expect(await rowsTitled(api, 'broken-admin-upload')).toHaveLength(0);
	});

	test("a user's upload to the unusable location reveals nothing about it, and another user's file is untouched", async ({
		api,
	}) => {
		const kept = await upload(api, api.adminToken, 'kept-local-file');

		expect(kept.statusCode).toBe(200);

		const role = await common.CreateRole(api, {
			name: 'file-uploader',
			appAccessEnabled: false,
			adminAccessEnabled: false,
		});

		for (const action of ['create', 'read'] as const) {
			await setupRequest(api.url)
				.post('/permissions')
				.set('Authorization', `Bearer ${api.adminToken}`)
				.send({ role: role.id, collection: 'directus_files', action, fields: ['*'], permissions: {} });
		}

		await common.CreateUser(api, { token: 'file-uploader-token', email: 'file-uploader@example.com', role: role.id });

		const response = await upload(api, 'file-uploader-token', 'broken-user-upload', 'broken');

		expect(response.statusCode).toBe(503);
		expect(response.body.errors[0].extensions.code).toBe('SERVICE_UNAVAILABLE');

		for (const revealing of ['STORAGE_BROKEN', 'bogus', 'unavailable']) {
			expect(response.body.errors[0].message).not.toContain(revealing);
			expect(JSON.stringify(response.body)).not.toContain(revealing);
		}

		expect(await rowsTitled(api, 'broken-user-upload')).toHaveLength(0);
		expect((await readAsset(api, kept.body.data.id)).text).toBe('kept-local-file bytes');
	});

	test('a file in the first listed location reads on every request', async ({ api }) => {
		const stored = await upload(api, api.adminToken, 'repeated-read');

		for (let attempt = 0; attempt < 5; attempt++) {
			const response = await readAsset(api, stored.body.data.id);

			expect(response.statusCode).toBe(200);
			expect(response.text).toBe('repeated-read bytes');
		}
	});
});
