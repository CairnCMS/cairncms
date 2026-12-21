import { describe, expect } from 'vitest';
import { createApiTest, type Api } from '../../fixtures/environment';
import request from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const test = createApiTest({ env: { STORAGE_LOCATIONS: ',local' } });

function upload(api: Api, title: string, storage?: string) {
	const call = request(api.url).post('/files').set('Authorization', `Bearer ${api.adminToken}`);
	if (storage !== undefined) call.field('storage', storage);

	return call
		.field('title', title)
		.attach('file', Buffer.from(`${title} bytes`), { filename: `${title}.txt`, contentType: 'text/plain' });
}

describe('/files when STORAGE_LOCATIONS starts with an empty entry', () => {
	test('an upload without a location is refused instead of going to the next location', async ({ api }) => {
		const response = await upload(api, 'implicit-upload');

		expect(response.statusCode).toBe(503);
		expect(response.body.errors[0].extensions.code).toBe('SERVICE_UNAVAILABLE');
		expect(response.body.errors[0].message).toBe('No default storage location is available.');
		expect(await api.database('directus_files').where({ title: 'implicit-upload' })).toHaveLength(0);
	});

	test('an upload that names a location still succeeds and reads back', async ({ api }) => {
		const response = await upload(api, 'explicit-upload', 'local');

		expect(response.statusCode).toBe(200);
		expect(response.body.data.storage).toBe('local');

		const read = await request(api.url)
			.get(`/assets/${response.body.data.id}`)
			.set('Authorization', `Bearer ${api.adminToken}`);

		expect(read.text).toBe('explicit-upload bytes');
	});

	test('health reports the missing default while still checking the listed location', async ({ api }) => {
		const response = await request(api.url).get('/server/health').set('Authorization', `Bearer ${api.adminToken}`);

		expect(response.statusCode).toBe(503);
		expect(response.body.checks['storage:locations'][0].status).toBe('error');
		expect(response.body.checks['storage:local:responseTime'][0].status).toBe('ok');
	});
});
