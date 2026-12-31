import { randomUUID } from 'node:crypto';
import { describe, expect } from 'vitest';
import { createApiTest, type Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

type Track = (cleanup: () => Promise<void>) => void;

const QUERY_LIMIT_MAX = 2;
const MAX_BATCH_MUTATION = 6;

const test = createApiTest({
	env: { QUERY_LIMIT_MAX: String(QUERY_LIMIT_MAX), MAX_BATCH_MUTATION: String(MAX_BATCH_MUTATION) },
}).extend<{ track: Track }>({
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

initializeFixtures();

const admin = (api: Api) => `Bearer ${api.adminToken}`;

type Panel = { name: string; type: string; options: Record<string, unknown>; position_x?: number; width?: number };

async function createRoleUser(api: Api, track: Track): Promise<{ role: string; user: string; token: string }> {
	const id = randomUUID().slice(0, 8);
	const token = `Dup_${id}`;

	const role = await setupRequest(api.url)
		.post('/roles')
		.send({ name: `Duplicate ${id}`, admin_access: false, app_access: false })
		.set('Authorization', admin(api));

	const user = await setupRequest(api.url)
		.post('/users')
		.send({
			email: `dup-${id}@example.com`,
			password: 'DupPassword1',
			token,
			role: role.body.data.id,
			first_name: 'Ada',
		})
		.set('Authorization', admin(api));

	track(async () => {
		await request(api.url).delete(`/users/${user.body.data.id}`).set('Authorization', admin(api));
		await request(api.url).delete(`/roles/${role.body.data.id}`).set('Authorization', admin(api));
	});

	return { role: role.body.data.id, user: user.body.data.id, token };
}

async function grant(api: Api, role: string, collection: string, action: string, extra: Record<string, unknown> = {}) {
	await setupRequest(api.url)
		.post('/permissions')
		.send({ role, collection, action, fields: ['*'], permissions: {}, ...extra })
		.set('Authorization', admin(api));
}

async function grantCopy(api: Api, role: string, overrides: Record<string, Record<string, unknown> | null> = {}) {
	for (const collection of ['directus_dashboards', 'directus_panels']) {
		for (const action of ['read', 'create']) {
			const key = `${collection}.${action}`;
			if (overrides[key] === null) continue;
			await grant(api, role, collection, action, overrides[key] ?? {});
		}
	}
}

async function createDashboard(api: Api, track: Track, name: string, panels: Panel[]): Promise<string> {
	const dashboard = await setupRequest(api.url)
		.post('/dashboards')
		.send({ name, icon: 'paid' })
		.set('Authorization', admin(api));

	const id = dashboard.body.data.id as string;
	track(async () => void (await request(api.url).delete(`/dashboards/${id}`).set('Authorization', admin(api))));

	if (panels.length > 0) {
		await setupRequest(api.url)
			.post('/panels')
			.send(
				panels.map((panel, index) => ({
					dashboard: id,
					position_x: index * 6 + 1,
					position_y: 1,
					width: 6,
					height: 4,
					show_header: true,
					...panel,
				}))
			)
			.set('Authorization', admin(api));
	}

	return id;
}

async function readAll(api: Api, collection: string, filter: Record<string, unknown>): Promise<Record<string, any>[]> {
	const rows: Record<string, any>[] = [];
	const sort = collection === 'panels' ? 'position_x,id' : 'id';

	for (let page = 1; ; page++) {
		const response = await setupRequest(api.url)
			.get(`/${collection}`)
			.query({ filter: JSON.stringify(filter), sort, limit: QUERY_LIMIT_MAX, page })
			.set('Authorization', admin(api));

		rows.push(...response.body.data);
		if (response.body.data.length < QUERY_LIMIT_MAX) return rows;
	}
}

async function count(api: Api, path: string, filter: Record<string, unknown> = {}): Promise<number> {
	const response = await setupRequest(api.url)
		.get(path)
		.query({ aggregate: JSON.stringify({ count: '*' }), filter: JSON.stringify(filter) })
		.set('Authorization', admin(api));

	return Number(response.body.data[0].count);
}

async function snapshot(api: Api, dashboards: string[], user: string) {
	return {
		dashboards: await count(api, '/dashboards'),
		panels: await count(api, '/panels'),
		activity: await count(api, '/activity', { collection: { _in: ['directus_dashboards', 'directus_panels'] } }),
		sources: await Promise.all(dashboards.map((id) => readAll(api, 'panels', { dashboard: { _eq: id } }))),
		user: (await setupRequest(api.url).get(`/users/${user}`).set('Authorization', admin(api))).body.data.first_name,
	};
}

function duplicate(api: Api, id: string, token: string, body: Record<string, unknown> = {}) {
	return request(api.url).post(`/dashboards/${id}/duplicate`).set('Authorization', `Bearer ${token}`).send(body);
}

const LABEL: Panel = { name: 'Heading', type: 'label', options: { text: 'Sales' } };
const METRIC: Panel = { name: 'Orders', type: 'metric', options: { collection: 'orders', function: 'count' } };

function comparable(panel: Record<string, any>) {
	const { type, position_x, position_y, width, height, options } = panel;
	return { type, position_x, position_y, width, height, options };
}

describe('POST /dashboards/:pk/duplicate', () => {
	test('copies from only the writable fields, with a preset-only name and a preset-only type', async ({
		api,
		track,
	}) => {
		const source = await createDashboard(api, track, 'Sales', [LABEL, { ...LABEL, name: 'Second' }]);
		const { role, token } = await createRoleUser(api, track);

		await grantCopy(api, role, {
			'directus_dashboards.create': { fields: ['icon'], presets: { name: 'From preset' } },
			'directus_panels.create': {
				fields: ['dashboard', 'name', 'position_x', 'position_y', 'width', 'height', 'options'],
				presets: { type: 'label' },
			},
		});

		const response = await duplicate(api, source, token).expect(200);
		const copy = response.body.data.id as string;
		track(async () => void (await request(api.url).delete(`/dashboards/${copy}`).set('Authorization', admin(api))));

		expect(response.body.data).toMatchObject({ name: 'From preset', icon: 'paid' });

		const [original, copied] = [
			await readAll(api, 'panels', { dashboard: { _eq: source } }),
			await readAll(api, 'panels', { dashboard: { _eq: copy } }),
		];

		expect(copied.map(comparable)).toEqual(original.map(comparable));
		expect(copied.map(({ id }) => id).filter((id) => original.some((panel) => panel.id === id))).toEqual([]);
	});

	test('copies every readable panel past the query limit, and leaves out a panel the role cannot read', async ({
		api,
		track,
	}) => {
		const panels = [LABEL, METRIC, { ...LABEL, name: 'Third' }, { ...LABEL, name: 'Hidden' }];
		const source = await createDashboard(api, track, 'Sales', panels);
		const { role, token } = await createRoleUser(api, track);

		await grantCopy(api, role, { 'directus_panels.read': { permissions: { name: { _neq: 'Hidden' } } } });

		const response = await duplicate(api, source, token).expect(200);
		const copy = response.body.data.id as string;
		track(async () => void (await request(api.url).delete(`/dashboards/${copy}`).set('Authorization', admin(api))));

		const original = (await readAll(api, 'panels', { dashboard: { _eq: source } })).filter(
			({ name }) => name !== 'Hidden'
		);

		const copied = await readAll(api, 'panels', { dashboard: { _eq: copy } });

		expect(copied).toHaveLength(QUERY_LIMIT_MAX + 1);
		expect(copied.map(comparable)).toEqual(original.map(comparable));
		expect(copied.map(({ name }) => name)).not.toContain('Hidden');
	});

	test('refuses a dashboard the role cannot read', async ({ api, track }) => {
		const secret = await createDashboard(api, track, 'Secret', [LABEL]);
		const { role, user, token } = await createRoleUser(api, track);

		await grantCopy(api, role, { 'directus_dashboards.read': { permissions: { name: { _neq: 'Secret' } } } });

		const before = await snapshot(api, [secret], user);
		await duplicate(api, secret, token).expect(403);
		expect(await snapshot(api, [secret], user)).toEqual(before);
	});

	test('refuses a panel preset that adds a filter, creating nothing', async ({ api, track }) => {
		const source = await createDashboard(api, track, 'Sales', [METRIC]);
		const { role, user, token } = await createRoleUser(api, track);

		await grantCopy(api, role, {
			'directus_panels.create': { presets: { options: { filter: { status: { _eq: 'open' } } } } },
		});

		const before = await snapshot(api, [source], user);
		const response = await duplicate(api, source, token).expect(400);

		expect(response.body.errors[0].extensions.code).toBe('INVALID_PAYLOAD');
		expect(await snapshot(api, [source], user)).toEqual(before);
	});

	test('refuses a dashboard preset holding existing panels, for a role that can update panels', async ({
		api,
		track,
	}) => {
		const source = await createDashboard(api, track, 'Sales', [LABEL]);
		const other = await createDashboard(api, track, 'Support', [METRIC]);
		const [otherPanel] = await readAll(api, 'panels', { dashboard: { _eq: other } });
		const [sourcePanel] = await readAll(api, 'panels', { dashboard: { _eq: source } });
		const { role, user, token } = await createRoleUser(api, track);

		await grantCopy(api, role, {
			'directus_dashboards.create': {
				presets: { panels: [{ id: sourcePanel!.id }, { id: otherPanel!.id, name: 'Moved' }] },
			},
		});

		await grant(api, role, 'directus_panels', 'update');

		const before = await snapshot(api, [source, other], user);
		await duplicate(api, source, token).expect(400);
		expect(await snapshot(api, [source, other], user)).toEqual(before);
	});

	for (const collection of ['directus_dashboards', 'directus_panels']) {
		test(`refuses an object creator preset on ${collection}, for a role that can update its own user`, async ({
			api,
			track,
		}) => {
			const source = await createDashboard(api, track, 'Sales', [LABEL]);
			const { role, user, token } = await createRoleUser(api, track);

			await grantCopy(api, role, {
				[`${collection}.create`]: { presets: { user_created: { id: user, first_name: 'Changed' } } },
			});

			await grant(api, role, 'directus_users', 'update', {
				fields: ['first_name'],
				permissions: { id: { _eq: '$CURRENT_USER' } },
			});

			const before = await snapshot(api, [source], user);
			await duplicate(api, source, token).expect(400);

			expect(await snapshot(api, [source], user)).toEqual(before);
			expect(before.user).toBe('Ada');
		});
	}

	test('copies with a scalar creator preset, saving the caller as the creator', async ({ api, track }) => {
		const source = await createDashboard(api, track, 'Sales', [LABEL]);
		const { role, user, token } = await createRoleUser(api, track);

		await grantCopy(api, role, { 'directus_panels.create': { presets: { user_created: user } } });

		const before = await snapshot(api, [source], user);
		const response = await duplicate(api, source, token).expect(200);
		const copy = response.body.data.id as string;
		track(async () => void (await request(api.url).delete(`/dashboards/${copy}`).set('Authorization', admin(api))));

		const copied = await readAll(api, 'panels', { dashboard: { _eq: copy } });

		expect(copied).toHaveLength(1);
		expect(copied[0]!.user_created).toBe(user);
		expect((await snapshot(api, [source], user)).user).toBe(before.user);
	});

	test('refuses a role that cannot read panel options', async ({ api, track }) => {
		const source = await createDashboard(api, track, 'Sales', [LABEL]);
		const { role, user, token } = await createRoleUser(api, track);

		await grantCopy(api, role, {
			'directus_panels.read': {
				fields: ['id', 'dashboard', 'name', 'type', 'position_x', 'position_y', 'width', 'height'],
			},
		});

		const before = await snapshot(api, [source], user);
		await duplicate(api, source, token).expect(403);
		expect(await snapshot(api, [source], user)).toEqual(before);
	});

	const panelCreateGaps: [string, Record<string, Record<string, unknown> | null>][] = [
		['panel create', { 'directus_panels.create': null }],
		[
			'the panel parent',
			{ 'directus_panels.create': { fields: ['type', 'position_x', 'position_y', 'width', 'height', 'options'] } },
		],
	];

	for (const [name, overrides] of panelCreateGaps) {
		test(`refuses a role without ${name}, creating nothing`, async ({ api, track }) => {
			const source = await createDashboard(api, track, 'Sales', [LABEL]);
			const { role, user, token } = await createRoleUser(api, track);

			await grantCopy(api, role, overrides);

			const before = await snapshot(api, [source], user);
			await duplicate(api, source, token).expect(403);
			expect(await snapshot(api, [source], user)).toEqual(before);
		});
	}

	test('copies a dashboard with no panels without panel create permission', async ({ api, track }) => {
		const source = await createDashboard(api, track, 'Empty', []);
		const { role, token } = await createRoleUser(api, track);

		await grantCopy(api, role, { 'directus_panels.create': null });

		const response = await duplicate(api, source, token, { name: 'Empty (copy)' }).expect(200);
		const copy = response.body.data.id as string;
		track(async () => void (await request(api.url).delete(`/dashboards/${copy}`).set('Authorization', admin(api))));

		expect(response.body.data.name).toBe('Empty (copy)');
		expect(await readAll(api, 'panels', { dashboard: { _eq: copy } })).toEqual([]);
	});

	test('answers 204 to a role that can make the copy but not read it, and saves the copy', async ({ api, track }) => {
		const source = await createDashboard(api, track, 'Sales', [LABEL]);
		const { role, token } = await createRoleUser(api, track);

		await grantCopy(api, role, { 'directus_dashboards.read': { permissions: { name: { _eq: 'Sales' } } } });

		const response = await duplicate(api, source, token, { name: 'Copy only' }).expect(204);
		expect(response.text).toBe('');

		const copies = await readAll(api, 'dashboards', { name: { _eq: 'Copy only' } });

		for (const { id } of copies) {
			track(async () => void (await request(api.url).delete(`/dashboards/${id}`).set('Authorization', admin(api))));
		}

		expect(copies).toHaveLength(1);
		expect(await readAll(api, 'panels', { dashboard: { _eq: copies[0]!.id } })).toHaveLength(1);
	});

	test('refuses a copy past the mutation limit and allows one exactly at it', async ({ api, track }) => {
		const atLimit = await createDashboard(
			api,
			track,
			'At limit',
			Array.from({ length: MAX_BATCH_MUTATION - 1 }, () => LABEL)
		);

		const pastLimit = await createDashboard(
			api,
			track,
			'Past limit',
			Array.from({ length: MAX_BATCH_MUTATION }, () => LABEL)
		);

		const { role, user, token } = await createRoleUser(api, track);

		await grantCopy(api, role);

		const before = await snapshot(api, [pastLimit], user);
		await duplicate(api, pastLimit, token).expect(400);
		expect(await snapshot(api, [pastLimit], user)).toEqual(before);

		const response = await duplicate(api, atLimit, token).expect(200);
		const copy = response.body.data.id as string;
		track(async () => void (await request(api.url).delete(`/dashboards/${copy}`).set('Authorization', admin(api))));

		expect(await readAll(api, 'panels', { dashboard: { _eq: copy } })).toHaveLength(MAX_BATCH_MUTATION - 1);
	});
});
