import { randomUUID } from 'node:crypto';
import { describe, expect } from 'vitest';
import type { Api } from '../../fixtures/environment';
import { createIdentityTest } from '../../fixtures/identities';
import { capturePrerequisite, requirePrerequisite, type Prerequisite } from '../../fixtures/prerequisite';
import request, { setupRequest } from '../../fixtures/request';
import { CreateCollection, CreateFieldM2O } from '../../fixtures/schema';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const runId = randomUUID().slice(0, 8);
const SENDER_DOMAIN = '@senders.example.com';

const TOKENS = {
	flowReader: `RseFlowReader_${runId}`,
	flowNarrowDeleter: `RseFlowNarrowDeleter_${runId}`,
	userReader: `RseUserReader_${runId}`,
	userNarrowDeleter: `RseUserNarrowDeleter_${runId}`,
	userDeleter: `RseUserDeleter_${runId}`,
} as const;

type Register = (cleanup: () => Promise<void>) => void;

const admin = (api: Api) => `Bearer ${api.adminToken}`;

function post(api: Api, path: string, body: Record<string, unknown>, token?: string) {
	const call = request(api.url).post(path);
	if (token) call.set('Authorization', `Bearer ${token}`);
	return call.send(body);
}

function remove(api: Api, path: string, body?: Record<string, unknown>, token?: string) {
	const call = request(api.url).delete(path);
	if (token) call.set('Authorization', `Bearer ${token}`);
	return body ? call.send(body) : call;
}

const graphql = (api: Api, query: string, variables: Record<string, unknown>, token?: string) =>
	post(api, '/graphql/system', { query, variables }, token);

async function createRole(api: Api, name: string, register: Register): Promise<string> {
	const role = await setupRequest(api.url)
		.post('/roles')
		.send({ name, admin_access: false, app_access: false })
		.set('Authorization', admin(api));

	const roleId = role.body.data.id as string;

	register(async () => {
		await request(api.url).delete(`/roles/${roleId}`).set('Authorization', admin(api));
	});

	return roleId;
}

async function createRoleUser(api: Api, name: string, token: string, register: Register): Promise<string> {
	const roleId = await createRole(api, name, register);

	const user = await setupRequest(api.url)
		.post('/users')
		.send({ email: `${token.toLowerCase()}@roles.example.com`, password: 'RsePassword1', token, role: roleId })
		.set('Authorization', admin(api));

	const userId = user.body.data.id as string;

	register(async () => {
		await request(api.url).delete(`/users/${userId}`).set('Authorization', admin(api));
	});

	return roleId;
}

async function grant(
	api: Api,
	role: string,
	collection: string,
	action: string,
	permissions: Record<string, unknown> = {}
): Promise<number> {
	const response = await setupRequest(api.url)
		.post('/permissions')
		.send({ role, collection, action, fields: ['*'], permissions })
		.set('Authorization', admin(api));

	return response.body.data.id as number;
}

const test = createIdentityTest().extend<{ setupState: Prerequisite<void>; setup: void; track: Register }>({
	setupState: [
		async ({ apiState, identityState, teardownFailures }, use) => {
			if (!apiState.ok) return use(apiState);
			if (!identityState.ok) return use(identityState);
			const api = apiState.value;

			await capturePrerequisite<void>(
				async (ready) => {
					const cleanups: Array<() => Promise<void>> = [];
					const register: Register = (fn) => cleanups.push(fn);

					try {
						const flowReader = await createRoleUser(api, `RSE Flow Reader ${runId}`, TOKENS.flowReader, register);
						await grant(api, flowReader, 'directus_flows', 'read');

						const flowNarrowDeleter = await createRoleUser(
							api,
							`RSE Flow Narrow Deleter ${runId}`,
							TOKENS.flowNarrowDeleter,
							register
						);

						await grant(api, flowNarrowDeleter, 'directus_flows', 'read');
						await grant(api, flowNarrowDeleter, 'directus_flows', 'delete', { name: { _eq: 'Unrelated flow' } });

						const userReader = await createRoleUser(api, `RSE User Reader ${runId}`, TOKENS.userReader, register);
						await grant(api, userReader, 'directus_users', 'read');

						const userNarrowDeleter = await createRoleUser(
							api,
							`RSE User Narrow Deleter ${runId}`,
							TOKENS.userNarrowDeleter,
							register
						);

						await grant(api, userNarrowDeleter, 'directus_users', 'read');

						await grant(api, userNarrowDeleter, 'directus_users', 'delete', {
							email: { _ends_with: '@unrelated.example.com' },
						});

						const userDeleter = await createRoleUser(api, `RSE User Deleter ${runId}`, TOKENS.userDeleter, register);
						await grant(api, userDeleter, 'directus_users', 'delete', { email: { _ends_with: SENDER_DOMAIN } });

						await ready();
					} finally {
						if (api.available())
							for (const cleanup of cleanups.reverse()) {
								try {
									await cleanup();
								} catch (error) {
									teardownFailures.push(error);
								}
							}
					}
				},
				use,
				teardownFailures
			);
		},
		{ scope: 'file' },
	],
	setup: [
		async ({ setupState, task, skip }, use) => {
			await use(requirePrerequisite(setupState, 'roles and permissions', { task, skip }));
		},
		{ auto: true },
	],
	track: async ({ teardownFailures }, use) => {
		const cleanups: Array<() => Promise<void>> = [];

		try {
			await use((fn) => cleanups.push(fn));
		} finally {
			for (const cleanup of cleanups.reverse()) {
				try {
					await cleanup();
				} catch (error) {
					teardownFailures.push(error);
				}
			}
		}
	},
});

type LinkedFlow = { id: string; first: string; resolve: string; reject: string };

async function createLinkedFlow(api: Api, register: Register): Promise<LinkedFlow> {
	const flow = await setupRequest(api.url)
		.post('/flows')
		.send({
			name: `Refused flow ${randomUUID().slice(0, 8)}`,
			status: 'active',
			accountability: null,
			trigger: 'webhook',
			options: { method: 'POST' },
		})
		.set('Authorization', admin(api));

	const id = flow.body.data.id as string;

	register(async () => {
		await request(api.url).delete(`/flows/${id}`).set('Authorization', admin(api));
	});

	const operation = async (key: string, links: Record<string, string> = {}) => {
		const response = await setupRequest(api.url)
			.post('/operations')
			.send({
				flow: id,
				key,
				name: key,
				type: 'log',
				options: { message: key },
				position_x: 1,
				position_y: 1,
				...links,
			})
			.set('Authorization', admin(api));

		return response.body.data.id as string;
	};

	const resolve = await operation('on_success');
	const reject = await operation('on_failure');
	const first = await operation('first', { resolve, reject });

	await setupRequest(api.url).patch(`/flows/${id}`).send({ operation: first }).set('Authorization', admin(api));

	return { id, first, resolve, reject };
}

const linksOf = (api: Api, operation: string) =>
	api.database('directus_operations').where({ id: operation }).first('resolve', 'reject');

async function expectLinked(api: Api, flow: LinkedFlow) {
	expect(await linksOf(api, flow.first)).toEqual({ resolve: flow.resolve, reject: flow.reject });
}

async function currentUserId(api: Api, token: string): Promise<string> {
	const me = await setupRequest(api.url).get('/users/me').set('Authorization', `Bearer ${token}`);
	return me.body.data.id as string;
}

type Sender = { id: string; email: string; notification: number };

async function createSender(api: Api, register: Register): Promise<Sender> {
	const email = `sender-${randomUUID().slice(0, 8)}${SENDER_DOMAIN}`;

	const user = await setupRequest(api.url)
		.post('/users')
		.send({ email, password: 'RsePassword1' })
		.set('Authorization', admin(api));

	const id = user.body.data.id as string;

	register(async () => {
		await request(api.url).delete(`/users/${id}`).set('Authorization', admin(api));
	});

	const notification = await addNotification(api, register, id);
	return { id, email, notification };
}

async function addNotification(api: Api, register: Register, sender: string): Promise<number> {
	const recipient = await currentUserId(api, api.adminToken);
	const subject = `Sent by ${sender} ${randomUUID().slice(0, 8)}`;
	await api.database('directus_notifications').insert({ recipient, sender, subject, timestamp: new Date() });

	register(async () => {
		await api.database('directus_notifications').where({ subject }).delete();
	});

	const row = await api.database('directus_notifications').where({ subject }).first('id');
	return row.id as number;
}

const senderOf = async (api: Api, notification: number) =>
	(await api.database('directus_notifications').where({ id: notification }).first('sender'))?.sender;

const userExists = async (api: Api, id: string) =>
	(await api.database('directus_users').where({ id }).first('id')) !== undefined;

async function createReferencingCollection(
	api: Api,
	register: Register,
	related: 'directus_flows' | 'directus_users'
): Promise<string> {
	const collection = `rse_refs_${randomUUID().slice(0, 8)}`;
	await CreateCollection(api, { collection });

	register(async () => {
		await request(api.url).delete(`/collections/${collection}`).set('Authorization', admin(api));
	});

	await CreateFieldM2O(api, {
		collection,
		field: 'target',
		otherCollection: related,
		primaryKeyType: 'uuid',
		relationSchema: { on_delete: 'NO ACTION' },
	});

	return collection;
}

async function reference(api: Api, register: Register, collection: string, target: string) {
	const item = await setupRequest(api.url)
		.post(`/items/${collection}`)
		.send({ target })
		.set('Authorization', admin(api));

	const id = item.body.data.id as number;

	register(async () => {
		await request(api.url).delete(`/items/${collection}/${id}`).set('Authorization', admin(api));
	});
}

function expectForbidden(response: { statusCode: number; body: any }) {
	expect(response.statusCode).toBe(403);
	expect(response.body.errors[0].extensions.code).toBe('FORBIDDEN');
}

function expectGraphQLForbidden(response: { statusCode: number; body: any }, field: string) {
	expect(response.statusCode).toBe(200);
	expect(response.body.data?.[field] ?? null).toBeNull();
	expect(response.body.errors[0].extensions.code).toBe('FORBIDDEN');
}

const DELETE_FLOW = 'mutation ($id: ID!) { delete_flows_item(id: $id) { id } }';
const DELETE_USER = 'mutation ($id: ID!) { delete_users_item(id: $id) { id } }';

describe('Refused flow deletes keep the operation links', () => {
	test('refuses an unauthenticated delete by key and by list', async ({ api, track }) => {
		const flow = await createLinkedFlow(api, track);

		expectForbidden(await remove(api, `/flows/${flow.id}`));
		expectForbidden(await remove(api, '/flows', { keys: [flow.id] }));

		await expectLinked(api, flow);
	});

	test('refuses a delete from a role that can read but not delete flows', async ({ api, track }) => {
		const flow = await createLinkedFlow(api, track);

		expectForbidden(await remove(api, `/flows/${flow.id}`, undefined, TOKENS.flowReader));
		expectForbidden(await remove(api, '/flows', { keys: [flow.id] }, TOKENS.flowReader));

		await expectLinked(api, flow);
	});

	test('refuses a GraphQL delete outside the role delete filter', async ({ api, track }) => {
		const flow = await createLinkedFlow(api, track);

		const response = await graphql(api, DELETE_FLOW, { id: flow.id }, TOKENS.flowNarrowDeleter);

		expectGraphQLForbidden(response, 'delete_flows_item');
		await expectLinked(api, flow);
	});

	test('restores the links when the database refuses the delete', async ({ api, track }) => {
		const flow = await createLinkedFlow(api, track);
		const collection = await createReferencingCollection(api, track, 'directus_flows');
		await reference(api, track, collection, flow.id);

		const response = await remove(api, `/flows/${flow.id}`, undefined, api.adminToken);

		expect(response.statusCode).toBe(400);
		expect(response.body.errors[0].extensions.code).toBe('RECORD_STILL_REFERENCED');
		await expectLinked(api, flow);
	});

	test('deletes a flow and its operations for an administrator', async ({ api, track }) => {
		const flow = await createLinkedFlow(api, track);

		const response = await remove(api, `/flows/${flow.id}`, undefined, api.adminToken);

		expect(response.statusCode).toBe(204);
		expect(await api.database('directus_flows').where({ id: flow.id }).first('id')).toBeUndefined();
		expect(await api.database('directus_operations').where({ flow: flow.id }).select('id')).toEqual([]);
	});
});

describe('Refused user deletes keep notification senders', () => {
	test('refuses an unauthenticated delete by key and by list', async ({ api, track }) => {
		const sender = await createSender(api, track);

		expectForbidden(await remove(api, `/users/${sender.id}`));
		expectForbidden(await remove(api, '/users', { keys: [sender.id] }));

		expect(await senderOf(api, sender.notification)).toBe(sender.id);
	});

	test('refuses a delete from a role that can read but not delete users', async ({ api, track }) => {
		const sender = await createSender(api, track);

		expectForbidden(await remove(api, `/users/${sender.id}`, undefined, TOKENS.userReader));
		expectForbidden(await remove(api, '/users', { keys: [sender.id] }, TOKENS.userReader));

		expect(await senderOf(api, sender.notification)).toBe(sender.id);
	});

	test('refuses a GraphQL delete outside the role delete filter', async ({ api, track }) => {
		const sender = await createSender(api, track);

		const response = await graphql(api, DELETE_USER, { id: sender.id }, TOKENS.userNarrowDeleter);

		expectGraphQLForbidden(response, 'delete_users_item');
		expect(await senderOf(api, sender.notification)).toBe(sender.id);
	});

	test('refuses to delete every administrator and keeps their sent notifications', async ({ api, track }) => {
		const administrators: string[] = await api
			.database('directus_users')
			.join('directus_roles', 'directus_users.role', 'directus_roles.id')
			.where('directus_roles.admin_access', true)
			.pluck('directus_users.id');

		const notifications = await Promise.all(administrators.map((id) => addNotification(api, track, id)));

		const response = await remove(api, '/users', { keys: administrators }, api.adminToken);

		expect(response.statusCode).toBe(422);
		expect(response.body.errors[0].extensions.code).toBe('UNPROCESSABLE_ENTITY');

		for (const [index, notification] of notifications.entries()) {
			expect(await senderOf(api, notification)).toBe(administrators[index]);
		}
	});

	test('restores the sender when the database refuses the delete', async ({ api, track }) => {
		const sender = await createSender(api, track);
		const collection = await createReferencingCollection(api, track, 'directus_users');
		await reference(api, track, collection, sender.id);

		const response = await remove(api, `/users/${sender.id}`, undefined, api.adminToken);

		expect(response.statusCode).toBe(400);
		expect(response.body.errors[0].extensions.code).toBe('RECORD_STILL_REFERENCED');
		expect(await userExists(api, sender.id)).toBe(true);
		expect(await senderOf(api, sender.notification)).toBe(sender.id);
	});

	test('clears the sender when a permitted role deletes the user', async ({ api, track }) => {
		const sender = await createSender(api, track);

		const response = await remove(api, `/users/${sender.id}`, undefined, TOKENS.userDeleter);

		expect(response.statusCode).toBe(204);
		expect(await userExists(api, sender.id)).toBe(false);
		expect(await senderOf(api, sender.notification)).toBeNull();
	});
});
