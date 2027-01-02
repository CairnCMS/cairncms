import { randomUUID } from 'node:crypto';
import { describe, expect } from 'vitest';
import { createApiTest, type Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

type Track = (cleanup: () => Promise<void>) => void;

const QUERY_LIMIT_MAX = 2;
const ID_GROUP_SIZE = 50;

const DASHBOARD_FIELDS = ['id', 'name', 'icon'];
const PANEL_FIELDS = ['id', 'dashboard', 'name', 'type', 'position_x', 'position_y', 'width', 'height', 'options'];

const test = createApiTest({ env: { QUERY_LIMIT_MAX: String(QUERY_LIMIT_MAX) } }).extend<{ track: Track }>({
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

async function createRoleUser(api: Api, track: Track): Promise<{ role: string; token: string }> {
	const id = randomUUID().slice(0, 8);
	const token = `Mgmt_${id}`;

	const role = await setupRequest(api.url)
		.post('/roles')
		.send({ name: `Dashboard management ${id}`, admin_access: false, app_access: true })
		.set('Authorization', admin(api));

	const user = await setupRequest(api.url)
		.post('/users')
		.send({ email: `mgmt-${id}@example.com`, password: 'MgmtPassword1', token, role: role.body.data.id })
		.set('Authorization', admin(api));

	track(async () => {
		await request(api.url).delete(`/users/${user.body.data.id}`).set('Authorization', admin(api));
		await request(api.url).delete(`/roles/${role.body.data.id}`).set('Authorization', admin(api));
	});

	return { role: role.body.data.id, token };
}

async function grant(api: Api, role: string, collection: string, action: string, extra: Record<string, unknown> = {}) {
	await setupRequest(api.url)
		.post('/permissions')
		.send({ role, collection, action, fields: ['*'], permissions: {}, ...extra })
		.set('Authorization', admin(api));
}

/** Reads every matching row as an admin, page by page under the query limit. */
async function readAll(api: Api, path: string, filter: Record<string, unknown>, fields: string[]) {
	const rows: Record<string, any>[] = [];

	for (let page = 1; ; page++) {
		const response = await setupRequest(api.url)
			.get(path)
			.query({ filter: JSON.stringify(filter), fields: fields.join(','), sort: 'id', limit: QUERY_LIMIT_MAX, page })
			.set('Authorization', admin(api));

		if (response.body.data.length === 0) return rows;
		rows.push(...response.body.data);
	}
}

/**
 * Creates dashboards in one request, with the given number of panels on each, and returns their ids in the order of
 * the names. The create response holds only one page of rows, so the ids are read back by name.
 */
async function createDashboards(api: Api, track: Track, names: string[], panelsEach: (index: number) => number) {
	const tag = randomUUID().slice(0, 8);
	const tagged = names.map((name) => `${name} ${tag}`);

	await setupRequest(api.url)
		.post('/dashboards')
		.query({ fields: 'id' })
		.send(
			tagged.map((name, index) => ({
				name,
				icon: 'paid',
				panels: Array.from({ length: panelsEach(index) }, (_, position) => ({
					name: `${name} panel ${position + 1}`,
					type: 'label',
					position_x: position * 6 + 1,
					position_y: 1,
					width: 6,
					height: 4,
					options: { text: `${name} ${position + 1}` },
				})),
			}))
		)
		.set('Authorization', admin(api));

	const created = await readAll(api, '/dashboards', { name: { _ends_with: ` ${tag}` } }, ['id', 'name']);

	expect(created).toHaveLength(names.length);

	const ids = tagged.map((name) => created.find((row) => row['name'] === name)!['id'] as string);

	track(async () => {
		await request(api.url).delete('/dashboards').send(ids).set('Authorization', admin(api));
	});

	return ids;
}

/** The query the app's API client sends for one page of an export read, encoded the same way. */
function exportPageQuery(fields: string[], key: string, group: string[], page: number): string {
	const params = new URLSearchParams();

	for (const field of fields) params.append('fields[]', field);
	group.forEach((value, index) => params.append(`filter[${key}][_in][${index}]`, value));
	params.append('sort[]', 'id');
	params.append('page', String(page));
	params.append('limit', String(QUERY_LIMIT_MAX));

	return params.toString();
}

/** Reads rows as the app's dashboard export does: in id groups, sorted by id, paged at the query limit to an empty page. */
async function readForExport(api: Api, token: string, path: string, key: string, ids: string[], fields: string[]) {
	const rows: Record<string, any>[] = [];

	for (let start = 0; start < ids.length; start += ID_GROUP_SIZE) {
		const group = ids.slice(start, start + ID_GROUP_SIZE);

		for (let page = 1; ; page++) {
			const response = await request(api.url)
				.get(`${path}?${exportPageQuery(fields, key, group, page)}`)
				.set('Authorization', `Bearer ${token}`);

			if (response.status !== 200) return { status: response.status, rows };
			if (response.body.data.length === 0) break;

			rows.push(...response.body.data);
		}
	}

	return { status: 200, rows };
}

async function count(api: Api, path: string, filter: Record<string, unknown>): Promise<number> {
	const response = await setupRequest(api.url)
		.get(path)
		.query({ aggregate: JSON.stringify({ count: '*' }), filter: JSON.stringify(filter) })
		.set('Authorization', admin(api));

	return Number(response.body.data[0].count);
}

describe('dashboard export reads', () => {
	test('return every selected dashboard and panel once, across id groups and pages, for a limited role', async ({
		api,
		track,
	}) => {
		const readable = Array.from({ length: ID_GROUP_SIZE + 1 }, (_, index) => `Export ${index}`);
		const names = [...readable, 'Secret', 'Export unselected'];
		const withPanels = [ID_GROUP_SIZE - 1, ID_GROUP_SIZE, ID_GROUP_SIZE + 1, ID_GROUP_SIZE + 2];
		const ids = await createDashboards(api, track, names, (index) => (withPanels.includes(index) ? 3 : 0));
		const selected = ids.slice(0, readable.length + 1);
		const { role, token } = await createRoleUser(api, track);

		await grant(api, role, 'directus_dashboards', 'read', {
			fields: DASHBOARD_FIELDS,
			permissions: { name: { _starts_with: 'Export' } },
		});

		await grant(api, role, 'directus_panels', 'read', {
			fields: PANEL_FIELDS,
			permissions: { name: { _ncontains: 'panel 3' } },
		});

		const expectedDashboards = ids.slice(0, readable.length);

		const expectedPanels = (
			await readAll(api, '/panels', { dashboard: { _in: [ids[ID_GROUP_SIZE - 1], ids[ID_GROUP_SIZE]] } }, [
				'id',
				'name',
			])
		)
			.filter(({ name }) => !name.includes('panel 3'))
			.map(({ id }) => id);

		expect(selected.length).toBeGreaterThan(ID_GROUP_SIZE);
		expect(expectedPanels).toHaveLength(4);

		const dashboards = await readForExport(api, token, '/dashboards', 'id', selected, DASHBOARD_FIELDS);
		const returned = dashboards.rows.map(({ id }) => id);

		const panels = await readForExport(api, token, '/panels', 'dashboard', returned, PANEL_FIELDS);

		expect(dashboards.status).toBe(200);
		expect([...returned].sort()).toEqual([...expectedDashboards].sort());
		expect(panels.status).toBe(200);
		expect(panels.rows.map(({ id }) => id).sort()).toEqual([...expectedPanels].sort());
	});

	test('refuse a role that cannot read a needed panel field, so nothing can be exported', async ({ api, track }) => {
		const ids = await createDashboards(api, track, ['Hidden options'], () => 1);
		const { role, token } = await createRoleUser(api, track);

		await grant(api, role, 'directus_dashboards', 'read', { fields: DASHBOARD_FIELDS });
		await grant(api, role, 'directus_panels', 'read', { fields: PANEL_FIELDS.filter((field) => field !== 'options') });

		const panels = await readForExport(api, token, '/panels', 'dashboard', ids, PANEL_FIELDS);

		expect(panels.status).toBe(403);
	});
});

describe('dashboard import', () => {
	test('imports an exported file as new copies with their panels, leaving the originals unchanged', async ({
		api,
		track,
	}) => {
		const [source] = await createDashboards(api, track, ['Round trip'], () => QUERY_LIMIT_MAX + 1);

		const dashboards = await readForExport(api, api.adminToken, '/dashboards', 'id', [source!], DASHBOARD_FIELDS);
		const panels = await readForExport(api, api.adminToken, '/panels', 'dashboard', [source!], PANEL_FIELDS);
		const name = dashboards.rows[0]!['name'] as string;
		const before = await readAll(api, '/panels', { dashboard: { _eq: source } }, PANEL_FIELDS);

		expect(panels.rows).toHaveLength(QUERY_LIMIT_MAX + 1);
		expect(before).toHaveLength(QUERY_LIMIT_MAX + 1);

		const exported = dashboards.rows.map(({ id, ...dashboard }) => ({
			...dashboard,
			panels: panels.rows
				.filter((panel) => panel['dashboard'] === id)
				.map(({ id: _id, dashboard: _dashboard, ...panel }) => panel),
		}));

		await setupRequest(api.url)
			.post('/utils/import/directus_dashboards')
			.attach('file', Buffer.from(JSON.stringify(exported)), {
				filename: 'export.json',
				contentType: 'application/json',
			})
			.set('Authorization', admin(api));

		const named = await readAll(api, '/dashboards', { name: { _eq: name } }, ['id']);
		const copies = named.map(({ id }) => id).filter((id) => id !== source);

		for (const copy of copies) {
			track(async () => {
				await request(api.url).delete(`/dashboards/${copy}`).set('Authorization', admin(api));
			});
		}

		expect(named).toHaveLength(2);
		expect(copies).toHaveLength(1);

		const copied = await readAll(api, '/panels', { dashboard: { _eq: copies[0] } }, PANEL_FIELDS);
		const after = await readAll(api, '/panels', { dashboard: { _eq: source } }, PANEL_FIELDS);

		const values = (rows: Record<string, any>[]) =>
			rows
				.map(({ id: _id, dashboard: _dashboard, ...panel }) => panel)
				.sort((a, b) => a['position_x'] - b['position_x']);

		expect(copied).toHaveLength(QUERY_LIMIT_MAX + 1);
		expect(copied.every(({ dashboard }) => dashboard === copies[0])).toBe(true);
		expect(copied.filter(({ id }) => before.some((panel) => panel['id'] === id))).toEqual([]);
		expect(values(copied)).toEqual(values(before));
		expect(after).toEqual(before);
	});

	test('refuses a dashboard import from a role that can create and update dashboards', async ({ api, track }) => {
		const { role, token } = await createRoleUser(api, track);

		for (const action of ['create', 'update']) {
			await grant(api, role, 'directus_dashboards', action);
			await grant(api, role, 'directus_panels', action);
		}

		const name = `Refused import ${randomUUID().slice(0, 8)}`;

		await request(api.url)
			.post('/utils/import/directus_dashboards')
			.attach('file', Buffer.from(JSON.stringify([{ name, panels: [] }])), {
				filename: 'export.json',
				contentType: 'application/json',
			})
			.set('Authorization', `Bearer ${token}`)
			.expect(403);

		expect(await count(api, '/dashboards', { name: { _eq: name } })).toBe(0);
	});
});

describe('dashboard bulk delete', () => {
	test('deletes every selected dashboard and its panels in one request', async ({ api, track }) => {
		const ids = await createDashboards(api, track, ['Mine 1', 'Mine 2', 'Mine 3'], () => 2);
		const { role, token } = await createRoleUser(api, track);

		await grant(api, role, 'directus_dashboards', 'read');
		await grant(api, role, 'directus_dashboards', 'delete', { permissions: { name: { _starts_with: 'Mine' } } });

		expect(await count(api, '/panels', { dashboard: { _in: ids } })).toBe(6);

		await request(api.url).delete('/dashboards').send(ids).set('Authorization', `Bearer ${token}`).expect(204);

		expect(await count(api, '/dashboards', { id: { _in: ids } })).toBe(0);
		expect(await count(api, '/panels', { dashboard: { _in: ids } })).toBe(0);
	});

	test('deletes nothing when one selected dashboard is outside the role delete permission', async ({ api, track }) => {
		const ids = await createDashboards(api, track, ['Mine 1', 'Mine 2', 'Theirs'], () => 2);
		const { role, token } = await createRoleUser(api, track);

		await grant(api, role, 'directus_dashboards', 'read');
		await grant(api, role, 'directus_dashboards', 'delete', { permissions: { name: { _starts_with: 'Mine' } } });

		expect(await count(api, '/panels', { dashboard: { _in: ids } })).toBe(6);

		await request(api.url).delete('/dashboards').send(ids).set('Authorization', `Bearer ${token}`).expect(403);

		expect(await count(api, '/dashboards', { id: { _in: ids } })).toBe(3);
		expect(await count(api, '/panels', { dashboard: { _in: ids } })).toBe(6);
	});
});
