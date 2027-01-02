import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInsightsStore } from '@/stores/insights';
import { usePermissionsStore } from '@/stores/permissions';
import { useServerStore } from '@/stores/server';
import { useUserStore } from '@/stores/user';
import { saveAs } from 'file-saver';
import { EXPORT_ID_GROUP_SIZE, exportDashboards, readDashboardsForExport } from './export-dashboards';

type Row = Record<string, any>;
type Params = {
	fields: string[];
	filter: Record<string, { _in: string[] }>;
	sort: string[];
	page: number;
	limit: number;
};

const apiGet = vi.fn();

vi.mock('@/api', () => ({ default: { get: (url: string, config: unknown) => apiGet(url, config) } }));
vi.mock('file-saver', () => ({ saveAs: vi.fn() }));

const PAGE = 2;

const id = (prefix: string, n: number) => `${prefix}${String(n).padStart(3, '0')}`;

function dashboard(n: number): Row {
	return {
		id: id('d', n),
		name: `Dashboard ${n}`,
		icon: 'space_dashboard',
		note: `Note ${n}`,
		color: '#123456',
		user_created: 'user-1',
		date_created: '2026-01-01T00:00:00Z',
	};
}

function panel(n: number, dashboardId: string): Row {
	return {
		id: id('p', n),
		dashboard: dashboardId,
		name: `Panel ${n}`,
		icon: 'insert_chart',
		color: null,
		show_header: true,
		note: null,
		type: 'metric',
		position_x: n,
		position_y: 1,
		width: 6,
		height: 4,
		options: { collection: 'orders', function: 'count' },
		user_created: 'user-1',
		date_created: '2026-01-01T00:00:00Z',
	};
}

/**
 * Answers reads like the API: filtered by the id list, sorted by id and paged, with every column of each row. A read
 * hook can then change the returned rows.
 */
function serve(
	tables: Record<string, Row[]>,
	fail?: (url: string, params: Params) => boolean,
	readHook: (url: string, row: Row) => Row = (_url, row) => row
) {
	apiGet.mockImplementation(async (url: string, { params }: { params: Params }) => {
		if (fail?.(url, params)) throw new Error('read failed');

		const [key, { _in }] = Object.entries(params.filter)[0]!;
		const rows = tables[url]!.filter((row) => _in.includes(row[key])).sort((a, b) => (a['id'] < b['id'] ? -1 : 1));
		const start = (params.page - 1) * params.limit;

		return { data: { data: rows.slice(start, start + params.limit).map((row) => readHook(url, { ...row })) } };
	});
}

const without = (id: string, field: string) => (_url: string, row: Row) => {
	if (row['id'] === id) delete row[field];
	return row;
};

const setting = (id: string, field: string, value: unknown) => (_url: string, row: Row) => {
	if (row['id'] === id) row[field] = value;
	return row;
};

function reads(url: string): Params[] {
	return apiGet.mock.calls.filter(([called]) => called === url).map(([, config]) => config.params);
}

function setAccess(admin: boolean, readFields: Record<string, string[]> = {}) {
	(useUserStore() as any).currentUser = { role: { id: 'role-1', admin_access: admin } };

	vi.mocked(usePermissionsStore().getPermissionsForUser).mockImplementation((collection) =>
		readFields[collection] ? ({ fields: readFields[collection] } as any) : null
	);
}

beforeEach(() => {
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));
	useServerStore().info.queryLimit = { default: PAGE, max: PAGE };
	apiGet.mockReset();
	vi.mocked(saveAs).mockClear();
	setAccess(true);
});

describe('readDashboardsForExport', () => {
	it('pages both reads in id order and joins each panel to its dashboard', async () => {
		const dashboards = [dashboard(3), dashboard(1), dashboard(2)];
		const panels = [panel(5, 'd001'), panel(1, 'd003'), panel(2, 'd001'), panel(4, 'd002'), panel(3, 'd001')];

		serve({ '/dashboards': dashboards, '/panels': panels });

		const result = await readDashboardsForExport(['d003', 'd001', 'd002']);

		expect(result.map(({ name }) => name)).toEqual(['Dashboard 1', 'Dashboard 2', 'Dashboard 3']);

		expect(result.map(({ panels }) => panels.map(({ name }) => name))).toEqual([
			['Panel 2', 'Panel 3', 'Panel 5'],
			['Panel 4'],
			['Panel 1'],
		]);

		expect(reads('/dashboards').map(({ page, sort }) => [page, sort])).toEqual([
			[1, ['id']],
			[2, ['id']],
			[3, ['id']],
		]);

		expect(reads('/panels').every(({ sort, limit }) => sort[0] === 'id' && limit === PAGE)).toBe(true);
	});

	it('splits a large selection into bounded id groups, joining panels on both sides of a group boundary', async () => {
		const count = EXPORT_ID_GROUP_SIZE * 2 + 20;
		const dashboards = Array.from({ length: count }, (_, index) => dashboard(index + 1));
		const boundary = [id('d', EXPORT_ID_GROUP_SIZE), id('d', EXPORT_ID_GROUP_SIZE + 1)];
		const panels = [panel(1, boundary[0]!), panel(2, boundary[1]!), panel(3, boundary[1]!)];

		serve({ '/dashboards': dashboards, '/panels': panels });

		const result = await readDashboardsForExport(dashboards.map((row) => row['id']));

		const groups = (url: string) => [
			...new Set(reads(url).map(({ filter }) => JSON.stringify(Object.values(filter)[0]!._in))),
		];

		const requested = groups('/dashboards').flatMap((group) => JSON.parse(group));

		expect(result).toHaveLength(count);
		expect(groups('/dashboards').map((group) => JSON.parse(group).length)).toEqual([50, 50, 20]);
		expect(requested.sort()).toEqual(dashboards.map((row) => row['id']).sort());
		expect(groups('/panels').every((group) => JSON.parse(group).length <= EXPORT_ID_GROUP_SIZE)).toBe(true);
		expect(result[EXPORT_ID_GROUP_SIZE - 1]!.panels.map(({ name }) => name)).toEqual(['Panel 1']);
		expect(result[EXPORT_ID_GROUP_SIZE]!.panels.map(({ name }) => name)).toEqual(['Panel 2', 'Panel 3']);
	});

	it('leaves out ids, parents and audit fields', async () => {
		serve({ '/dashboards': [dashboard(1)], '/panels': [panel(1, 'd001')] });

		const [result] = await readDashboardsForExport(['d001']);

		expect(result).toEqual({
			name: 'Dashboard 1',
			icon: 'space_dashboard',
			note: 'Note 1',
			color: '#123456',
			panels: [
				{
					name: 'Panel 1',
					icon: 'insert_chart',
					color: null,
					show_header: true,
					note: null,
					type: 'metric',
					position_x: 1,
					position_y: 1,
					width: 6,
					height: 4,
					options: { collection: 'orders', function: 'count' },
				},
			],
		});
	});

	it('requests the needed fields, and only the optional fields the user can read', async () => {
		setAccess(false, {
			directus_dashboards: ['id', 'name', 'icon'],
			directus_panels: ['id', 'dashboard', 'type', 'position_x', 'position_y', 'width', 'height', 'options', 'name'],
		});

		serve({ '/dashboards': [dashboard(1)], '/panels': [panel(1, 'd001')] });

		const [result] = await readDashboardsForExport(['d001']);

		expect(reads('/dashboards')[0]!.fields).toEqual(['id', 'name', 'icon']);

		expect(reads('/panels')[0]!.fields).toEqual([
			'id',
			'dashboard',
			'type',
			'position_x',
			'position_y',
			'width',
			'height',
			'options',
			'name',
		]);

		expect(Object.keys(result!)).toEqual(['name', 'icon', 'panels']);
	});

	it('requests a needed field even when the user cannot read it, so the read fails rather than lose it', async () => {
		setAccess(false, { directus_dashboards: ['id', 'icon'], directus_panels: ['id', 'dashboard', 'type'] });
		serve({ '/dashboards': [dashboard(1)], '/panels': [panel(1, 'd001')] });

		await readDashboardsForExport(['d001']);

		expect(reads('/dashboards')[0]!.fields).toEqual(['id', 'name', 'icon']);
		expect(reads('/panels')[0]!.fields).toEqual(expect.arrayContaining(['type', 'width', 'height', 'options']));
	});

	it('reads saved records, not staged panel creates, edits or deletions', async () => {
		serve({ '/dashboards': [dashboard(1)], '/panels': [panel(1, 'd001'), panel(2, 'd001')] });

		const store = useInsightsStore();
		store.edits.create.push({ id: '_new', dashboard: 'd001', type: 'label' } as any);
		store.edits.update.push({ id: 'p001', name: 'Staged rename' });
		store.edits.delete.push('p002');

		const [result] = await readDashboardsForExport(['d001']);

		expect(result!.panels.map(({ name }) => name)).toEqual(['Panel 1', 'Panel 2']);
	});
});

describe('exportDashboards', () => {
	it('reads panels only for the dashboards the server returned', async () => {
		serve({ '/dashboards': [dashboard(1), dashboard(3)], '/panels': [panel(1, 'd001')] });

		await exportDashboards(['d001', 'd002', 'd003']);

		expect(reads('/panels').length).toBeGreaterThan(0);

		expect(reads('/panels').every(({ filter }) => JSON.stringify(filter['dashboard']!._in) === '["d001","d003"]')).toBe(
			true
		);

		expect(saveAs).toHaveBeenCalledTimes(1);
	});

	it.each([
		['a panel on a later page comes back without its options', without('p003', 'options'), '"options"'],
		['a panel comes back without its parent', without('p001', 'dashboard'), '"dashboard"'],
		['a dashboard comes back without its name', without('d001', 'name'), '"name"'],
	])('saves nothing when %s', async (_name, readHook, field) => {
		const panels = [panel(1, 'd001'), panel(2, 'd001'), panel(3, 'd001')];
		serve({ '/dashboards': [dashboard(1)], '/panels': panels }, undefined, readHook);

		await expect(exportDashboards(['d001'])).rejects.toThrow(field);
		expect(saveAs).not.toHaveBeenCalled();
	});

	it.each([
		['a panel comes back with an empty parent', setting('p002', 'dashboard', null)],
		['a panel comes back with a parent that was not read', setting('p002', 'dashboard', 'd999')],
	])('saves nothing when %s, rather than drop the panel', async (_name, readHook) => {
		const panels = [panel(1, 'd001'), panel(2, 'd001')];
		serve({ '/dashboards': [dashboard(1)], '/panels': panels }, undefined, readHook);

		await expect(exportDashboards(['d001'])).rejects.toThrow('without the dashboard it belongs to');
		expect(saveAs).not.toHaveBeenCalled();
	});

	it.each([
		['an empty id', ['d001'], setting('d001', 'id', null)],
		['a blank id', ['d001'], setting('d001', 'id', '')],
		['the id of a dashboard that was not selected', ['d001'], setting('d001', 'id', 'd002')],
		['the id of another selected dashboard', ['d001', 'd002'], setting('d002', 'id', 'd001')],
	])('saves nothing and reads no panels when a dashboard comes back with %s', async (_name, selected, readHook) => {
		const panels = [panel(1, 'd001'), panel(2, 'd002')];
		serve({ '/dashboards': [dashboard(1), dashboard(2)], '/panels': panels }, undefined, readHook);

		await expect(exportDashboards(selected)).rejects.toThrow('an id that was not selected');
		expect(reads('/panels')).toEqual([]);
		expect(saveAs).not.toHaveBeenCalled();
	});

	it.each([
		['an empty id', [null, 'd001']],
		['a missing id', ['d001', undefined]],
		['a blank id', ['d001', '']],
		['a whitespace id', ['  ', 'd001']],
		['a repeated id', ['d001', 'd001']],
	])('reads and saves nothing when the selection holds %s beside a usable one', async (_name, selected) => {
		serve({ '/dashboards': [dashboard(1)], '/panels': [panel(1, 'd001')] });

		await expect(exportDashboards(selected as string[])).rejects.toThrow('no usable id');
		expect(apiGet).not.toHaveBeenCalled();
		expect(saveAs).not.toHaveBeenCalled();
	});

	it('saves options that are present as null', async () => {
		serve({ '/dashboards': [dashboard(1)], '/panels': [{ ...panel(1, 'd001'), options: null }] });

		await exportDashboards(['d001']);

		const [file] = vi.mocked(saveAs).mock.calls[0]! as [Blob, string];

		expect(saveAs).toHaveBeenCalledTimes(1);
		expect(JSON.parse(await file.text())[0].panels[0].options).toBeNull();
	});

	it('saves the joined dashboards as a JSON file named after the collection, with no ids or token', async () => {
		serve({ '/dashboards': [dashboard(1)], '/panels': [panel(1, 'd001')] });

		await exportDashboards(['d001']);

		const [file, name] = vi.mocked(saveAs).mock.calls[0]! as [Blob, string];
		const text = await file.text();

		expect(name).toMatch(/^directus_dashboards \d{8}-\d{6}\.json$/);
		expect(JSON.parse(text)).toEqual([expect.objectContaining({ name: 'Dashboard 1', panels: [expect.any(Object)] })]);
		expect(text).not.toMatch(/"id"|"dashboard"|d001|p001|access_token/);
	});

	it.each([
		['a dashboard page', (url: string, params: Params) => url === '/dashboards' && params.page === 2],
		[
			'a panel page in a later group',
			(url: string, params: Params) => url === '/panels' && Object.values(params.filter)[0]!._in.includes(id('d', 51)),
		],
	])('saves nothing when %s fails', async (_name, fail) => {
		const dashboards = Array.from({ length: EXPORT_ID_GROUP_SIZE + 5 }, (_, index) => dashboard(index + 1));
		serve({ '/dashboards': dashboards, '/panels': [panel(1, 'd001'), panel(2, id('d', 51))] }, fail);

		await expect(exportDashboards(dashboards.map((row) => row['id']))).rejects.toThrow('read failed');
		expect(saveAs).not.toHaveBeenCalled();
	});
});
