import { usePermissionsStore } from '@/stores/permissions';
import { useUserStore } from '@/stores/user';
import { fetchAll } from '@/utils/fetch-all';
import { format } from 'date-fns';
import { saveAs } from 'file-saver';
import { chunk, pick } from 'lodash';

/** Ids sent per read, so a large selection never builds a filter too long for one request. */
export const EXPORT_ID_GROUP_SIZE = 50;

const DASHBOARD_FIELDS = { needed: ['name'], optional: ['icon', 'note', 'color'] };

const PANEL_FIELDS = {
	needed: ['type', 'position_x', 'position_y', 'width', 'height', 'options'],
	optional: ['name', 'icon', 'color', 'show_header', 'note'],
};

type Row = Record<string, unknown>;

export type ExportedDashboard = Row & { panels: Row[] };

/**
 * Reads saved dashboards and their panels as the current user can read them, joined, and without ids, parents or
 * audit fields. A needed field the user can't read or a record returned without it, or any failed page, rejects the
 * whole read.
 */
export async function readDashboardsForExport(ids: string[]): Promise<ExportedDashboard[]> {
	requireUsableSelection(ids);

	const dashboardFields = [...DASHBOARD_FIELDS.needed, ...readable('directus_dashboards', DASHBOARD_FIELDS.optional)];
	const panelFields = [...PANEL_FIELDS.needed, ...readable('directus_panels', PANEL_FIELDS.optional)];

	const dashboards = await readInGroups('/dashboards', 'id', ids, ['id', ...dashboardFields]);
	requireFields(dashboards, ['id', ...DASHBOARD_FIELDS.needed]);
	requireSelectedIds(dashboards, ids);

	const panels = await readInGroups(
		'/panels',
		'dashboard',
		dashboards.map((dashboard) => dashboard['id']),
		['id', 'dashboard', ...panelFields]
	);

	requireFields(panels, ['id', 'dashboard', ...PANEL_FIELDS.needed]);
	requireParents(dashboards, panels);

	return dashboards.map((dashboard) => ({
		...pick(dashboard, dashboardFields),
		panels: panels.filter((panel) => panel['dashboard'] === dashboard['id']).map((panel) => pick(panel, panelFields)),
	}));
}

/** Saves the selected dashboards and their panels as a JSON file, which imports as new copies. */
export async function exportDashboards(ids: string[]): Promise<void> {
	const dashboards = await readDashboardsForExport(ids);
	const file = new Blob([JSON.stringify(dashboards, null, '\t')], { type: 'application/json' });

	saveAs(file, `directus_dashboards ${format(new Date(), 'yyyyMMdd-HHmmss')}.json`);
}

/**
 * Rejects rows returned without a field the export needs. A read hook can leave a field out of a successful
 * response, and the saved file would then import a copy without it. A field present as null is kept.
 */
function requireFields(rows: Row[], fields: string[]): void {
	const missing = fields.find((field) => rows.some((row) => !(field in row)));

	if (missing !== undefined) {
		throw new Error(`The export was stopped because a record was read without its "${missing}" field.`);
	}
}

/**
 * Rejects a selection holding an empty, blank or repeated id before anything is requested. The list a selection comes
 * from passes through read hooks too, and no read matches such an id, so its dashboard would be left out of the file.
 */
function requireUsableSelection(ids: unknown[]): void {
	if (ids.some((id) => typeof id !== 'string' || id.trim() === '') || new Set(ids).size !== ids.length) {
		throw new Error('The export was stopped because a selected dashboard has no usable id.');
	}
}

/**
 * Rejects a dashboard read back with an id that wasn't selected, or twice, before its panels are requested. Its panels
 * would otherwise be read for the wrong dashboard or not at all.
 */
function requireSelectedIds(dashboards: Row[], selected: string[]): void {
	const wanted = new Set<unknown>(selected);
	const seen = new Set<unknown>();

	for (const { id } of dashboards) {
		if (!wanted.has(id) || seen.has(id)) {
			throw new Error('The export was stopped because a dashboard was read back with an id that was not selected.');
		}

		seen.add(id);
	}
}

/** Rejects a panel the join would drop, because its dashboard is empty or isn't one of the dashboards read. */
function requireParents(dashboards: Row[], panels: Row[]): void {
	const ids = new Set(dashboards.map((dashboard) => dashboard['id']));

	if (panels.some((panel) => !ids.has(panel['dashboard']))) {
		throw new Error('The export was stopped because a panel was read without the dashboard it belongs to.');
	}
}

function readable(collection: string, fields: string[]): string[] {
	if (useUserStore().isAdmin) return fields;

	const granted = usePermissionsStore().getPermissionsForUser(collection, 'read')?.fields ?? [];

	return granted.includes('*') ? fields : fields.filter((field) => granted.includes(field));
}

async function readInGroups(url: string, key: string, ids: unknown[], fields: string[]): Promise<Row[]> {
	const rows: Row[] = [];

	for (const group of chunk(ids, EXPORT_ID_GROUP_SIZE)) {
		rows.push(...(await fetchAll<Row>(url, { params: { fields, filter: { [key]: { _in: group } }, sort: ['id'] } })));
	}

	return rows;
}
