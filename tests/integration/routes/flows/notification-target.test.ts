import { randomUUID } from 'node:crypto';
import type { Response } from 'supertest';
import { describe, expect } from 'vitest';
import type { Api } from '../../fixtures/environment';
import { apiTest as test } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';
import { sleep } from '../../utils/sleep';

initializeFixtures();

type User = { id: string; token: string };
type NotificationRow = { subject: string; message: string | null; collection: string | null; item: string | null };

function uniqueSuffix(): string {
	return randomUUID().replace(/-/g, '').slice(0, 8);
}

function asAdmin(api: Api, req: ReturnType<ReturnType<typeof setupRequest>['post']>) {
	return req.auth(api.adminToken, { type: 'bearer' });
}

async function createUser(api: Api, name: string, permissions: Record<string, unknown>[] = []): Promise<User> {
	const role = (
		await asAdmin(api, setupRequest(api.url).post('/roles'))
			.send({ name, admin_access: false, app_access: true })
			.expect(200)
	).body.data.id;

	for (const permission of permissions) {
		await asAdmin(api, setupRequest(api.url).post('/permissions'))
			.send({ role, permissions: {}, validation: {}, ...permission })
			.expect(200);
	}

	const token = `token-${name}`;

	const id = (
		await asAdmin(api, setupRequest(api.url).post('/users'))
			.send({ email: `${name}@example.com`, password: 'Password-1', token, role, email_notifications: false })
			.expect(200)
	).body.data.id;

	return { id, token };
}

async function createTargets(api: Api, collection: string): Promise<{ a: number; b: number }> {
	await asAdmin(api, setupRequest(api.url).post('/collections'))
		.send({
			collection,
			meta: {},
			schema: {},
			fields: [
				{ field: 'id', type: 'integer', meta: {}, schema: { is_primary_key: true, has_auto_increment: true } },
				{ field: 'title', type: 'string', meta: {}, schema: {} },
				{ field: 'tenant', type: 'string', meta: {}, schema: {} },
			],
		})
		.expect(200);

	const [a, b] = (
		await asAdmin(api, setupRequest(api.url).post(`/items/${collection}`))
			.send([
				{ title: 'Tenant A record', tenant: 'A' },
				{ title: 'Tenant B record', tenant: 'B' },
			])
			.expect(200)
	).body.data.map((item: { id: number }) => item.id);

	return { a, b };
}

async function createNotifyFlow(api: Api, options: Record<string, unknown>): Promise<string> {
	const flow = (
		await asAdmin(api, setupRequest(api.url).post('/flows'))
			.send({
				name: `notify ${uniqueSuffix()}`,
				status: 'inactive',
				accountability: null,
				trigger: 'webhook',
				options: { method: 'POST', return: '$last' },
			})
			.expect(200)
	).body.data.id;

	await asAdmin(api, setupRequest(api.url).patch(`/flows/${flow}`))
		.send({
			operation: { flow, key: 'notify', name: 'Notify', type: 'notification', position_x: 19, position_y: 1, options },
		})
		.expect(200);

	await asAdmin(api, setupRequest(api.url).patch(`/flows/${flow}`))
		.send({ status: 'active' })
		.expect(200);

	return flow;
}

async function trigger(api: Api, flow: string, body: Record<string, unknown>, token?: string): Promise<Response> {
	const deadline = performance.now() + 5000;

	for (;;) {
		const call = request(api.url).post(`/flows/trigger/${flow}`).send(body);
		if (token) call.set('Authorization', `Bearer ${token}`);
		const response = await call;

		if (response.status !== 403 || performance.now() > deadline) return response;
		await sleep(25);
	}
}

async function notificationsFor(api: Api, recipient: string): Promise<NotificationRow[]> {
	return api
		.database('directus_notifications')
		.select('subject', 'message', 'collection', 'item')
		.where({ recipient })
		.orderBy('id');
}

describe('Send Notification target', () => {
	test('saves a target on a notification without a message', async ({ api }) => {
		const suffix = uniqueSuffix();
		const recipient = await createUser(api, `target-${suffix}`);

		const flow = await createNotifyFlow(api, {
			recipient: [recipient.id],
			permissions: '$full',
			subject: 'Review',
			collection: 'articles',
			item: '{{$trigger.body.key}}',
		});

		expect((await trigger(api, flow, { key: 7 })).status).toBe(200);

		expect(await notificationsFor(api, recipient.id)).toEqual([
			{ subject: 'Review', message: null, collection: 'articles', item: '7' },
		]);
	});

	test('saves no target when the step sets none', async ({ api }) => {
		const suffix = uniqueSuffix();
		const recipient = await createUser(api, `plain-${suffix}`);

		const flow = await createNotifyFlow(api, {
			recipient: [recipient.id],
			permissions: '$full',
			subject: 'Heads up',
			message: 'Body',
		});

		expect((await trigger(api, flow, {})).status).toBe(200);

		expect(await notificationsFor(api, recipient.id)).toEqual([
			{ subject: 'Heads up', message: 'Body', collection: null, item: null },
		]);
	});

	test('saves a collection without an item, and an item without a collection', async ({ api }) => {
		const suffix = uniqueSuffix();
		const recipient = await createUser(api, `half-${suffix}`);

		const collectionOnly = await createNotifyFlow(api, {
			recipient: [recipient.id],
			permissions: '$full',
			subject: 'Collection only',
			collection: 'articles',
		});

		const itemOnly = await createNotifyFlow(api, {
			recipient: [recipient.id],
			permissions: '$full',
			subject: 'Item only',
			item: '/settings/flows',
		});

		expect((await trigger(api, collectionOnly, {})).status).toBe(200);
		expect((await trigger(api, itemOnly, {})).status).toBe(200);

		expect(await notificationsFor(api, recipient.id)).toEqual([
			{ subject: 'Collection only', message: null, collection: 'articles', item: null },
			{ subject: 'Item only', message: null, collection: null, item: '/settings/flows' },
		]);
	});

	test('saves item keys from the trigger as strings', async ({ api }) => {
		const suffix = uniqueSuffix();
		const recipient = await createUser(api, `keys-${suffix}`);

		const flow = await createNotifyFlow(api, {
			recipient: [recipient.id],
			permissions: '$full',
			subject: '{{$trigger.body.label}}',
			collection: 'articles',
			item: '{{$trigger.body.key}}',
		});

		for (const body of [
			{ label: 'number', key: 2 },
			{ label: 'zero', key: 0 },
			{ label: 'text', key: 'a-b' },
			{ label: 'empty', key: '' },
		]) {
			expect((await trigger(api, flow, body)).status).toBe(200);
		}

		expect(await notificationsFor(api, recipient.id)).toEqual([
			{ subject: 'number', message: null, collection: 'articles', item: '2' },
			{ subject: 'zero', message: null, collection: 'articles', item: '0' },
			{ subject: 'text', message: null, collection: 'articles', item: 'a-b' },
			{ subject: 'empty', message: null, collection: 'articles', item: null },
		]);
	});

	test("gives the recipient no access to another tenant's record", async ({ api }) => {
		const suffix = uniqueSuffix();
		const collection = `notify_targets_${suffix}`;
		const { a, b } = await createTargets(api, collection);

		const tenantRead = (tenant: string) => ({
			collection,
			action: 'read',
			permissions: { tenant: { _eq: tenant } },
			fields: ['*'],
		});

		const reader = await createUser(api, `tenant-a-${suffix}`, [tenantRead('A')]);
		const other = await createUser(api, `tenant-b-${suffix}`, [tenantRead('B')]);

		const flow = await createNotifyFlow(api, {
			recipient: [reader.id],
			permissions: '$full',
			subject: 'Please review',
			collection,
			item: '{{$trigger.body.key}}',
		});

		expect((await trigger(api, flow, { key: b })).status).toBe(200);

		const inbox = await request(api.url)
			.get('/notifications')
			.query({ fields: ['id', 'collection', 'item'] })
			.set('Authorization', `Bearer ${reader.token}`)
			.expect(200);

		expect(inbox.body.data).toEqual([{ id: expect.any(Number), collection, item: String(b) }]);

		await request(api.url).get(`/items/${collection}/${b}`).set('Authorization', `Bearer ${reader.token}`).expect(403);
		await request(api.url).get(`/items/${collection}/${a}`).set('Authorization', `Bearer ${reader.token}`).expect(200);

		await request(api.url)
			.get(`/notifications/${inbox.body.data[0].id}`)
			.set('Authorization', `Bearer ${other.token}`)
			.expect(403);
	});

	test('applies the same create rules as POST /notifications', async ({ api }) => {
		const suffix = uniqueSuffix();

		const sender = await createUser(api, `limited-${suffix}`, [
			{
				collection: 'directus_notifications',
				action: 'create',
				fields: ['recipient', 'sender', 'subject', 'message'],
				presets: { collection: 'preset_target' },
			},
		]);

		await request(api.url)
			.post('/notifications')
			.set('Authorization', `Bearer ${sender.token}`)
			.send({ recipient: sender.id, subject: 'Direct', collection: 'articles' })
			.expect(403);

		const withTarget = await createNotifyFlow(api, {
			recipient: [sender.id],
			permissions: '$trigger',
			subject: 'With target',
			collection: 'articles',
		});

		const refused = await trigger(api, withTarget, {}, sender.token);

		expect(refused.status).toBe(200);
		expect(refused.body).toMatchObject({ code: 'FORBIDDEN', status: 403 });
		expect(await notificationsFor(api, sender.id)).toEqual([]);

		const withoutTarget = await createNotifyFlow(api, {
			recipient: [sender.id],
			permissions: '$trigger',
			subject: 'Without target',
		});

		expect((await trigger(api, withoutTarget, {}, sender.token)).status).toBe(200);

		expect(await notificationsFor(api, sender.id)).toEqual([
			{ subject: 'Without target', message: null, collection: 'preset_target', item: null },
		]);
	});
});
