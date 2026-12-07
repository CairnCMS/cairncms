import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { orderBy } from 'lodash';
import path from 'path';
import type { Test } from 'supertest';
import { describe, expect } from 'vitest';
import type { Api } from '../../fixtures/environment';
import { apiTest as test } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

type FieldRow = { collection: string; field: string; group: string | null; sort: number | null; id: number };
type Meta = Record<string, unknown>;

const LARGEST_POSITION = 2147483647;

function admin(api: Api, req: Test): Test {
	return req.set('Authorization', `Bearer ${api.adminToken}`);
}

function uniqueSuffix(): string {
	return randomUUID().replace(/-/g, '').slice(0, 8);
}

function primaryKey(meta: Meta = {}) {
	return {
		field: 'id',
		type: 'integer',
		meta: { hidden: true, interface: 'input', readonly: true, ...meta },
		schema: { is_primary_key: true, has_auto_increment: true },
	};
}

function text(field: string, meta: Meta = {}) {
	return { field, type: 'string', meta, schema: {} };
}

function group(field: string) {
	return { field, type: 'alias', meta: { interface: 'group-raw', special: ['alias', 'no-data', 'group'] } };
}

async function createCollection(api: Api, payload: Record<string, unknown>): Promise<void> {
	await admin(api, setupRequest(api.url).post('/collections'))
		.send({ schema: {}, ...payload })
		.expect(200);
}

async function addField(api: Api, collection: string, field: Record<string, unknown>): Promise<void> {
	await admin(api, request(api.url).post(`/fields/${encodeURIComponent(collection)}`))
		.send(field)
		.expect(200);
}

async function removeCollection(api: Api, collection: string): Promise<void> {
	await admin(api, request(api.url).delete(`/collections/${encodeURIComponent(collection)}`)).expect(204);
}

async function cleanUp(api: Api, collections: string[], teardownFailures: unknown[]): Promise<void> {
	for (const collection of collections) {
		try {
			if (await api.database.schema.hasTable(collection)) await removeCollection(api, collection);
		} catch (error) {
			teardownFailures.push(error);
		}
	}
}

async function fieldRows(api: Api, collection: string): Promise<FieldRow[]> {
	const rows: FieldRow[] = await api
		.database('directus_fields')
		.select('collection', 'field', 'group', 'sort', 'id')
		.where({ collection });

	return rows.filter((row) => row.collection === collection);
}

async function positions(api: Api, collection: string): Promise<Record<string, number | null>> {
	return Object.fromEntries((await fieldRows(api, collection)).map((row) => [row.field, row.sort]));
}

async function formOrder(api: Api, collection: string, groupName: string | null = null): Promise<string[]> {
	const rows = (await fieldRows(api, collection)).filter((row) => (row.group ?? null) === groupName);
	return orderBy(rows, ['sort', 'id']).map((row) => row.field);
}

async function snapshot(api: Api): Promise<string> {
	const dir = await fs.mkdtemp(path.join(api.directory, 'sort-on-create-'));
	const result = await api.cli(['config', 'snapshot', dir, '--yes']);
	expect(result.status, result.stderr).toBe(0);
	return dir;
}

async function apply(api: Api, dir: string): Promise<void> {
	const result = await api.cli(['config', 'apply', dir, '--yes']);
	expect(result.status, result.stderr).toBe(0);
}

async function expectNoChanges(api: Api, dir: string): Promise<void> {
	const result = await api.cli(['config', 'apply', dir, '--dry-run']);
	expect(result.status, result.stdout).toBe(0);
	expect(result.stdout).toContain('No changes to apply.');
}

describe('field positions on create', () => {
	test('keeps the form order of a collection through config apply', async ({ api, teardownFailures }) => {
		const collection = `sort_deploy_${uniqueSuffix()}`;

		const expectOrder = async () => {
			expect(await positions(api, collection)).toEqual({ id: 1, title: 2, author: 3, body: 4 });
			expect(await formOrder(api, collection)).toEqual(['id', 'title', 'author', 'body']);
		};

		try {
			await createCollection(api, {
				collection,
				meta: {},
				fields: [primaryKey(), text('title'), text('author')],
			});

			await addField(api, collection, text('body'));
			await expectOrder();

			const dir = await snapshot(api);
			await removeCollection(api, collection);
			await apply(api, dir);

			await expectOrder();
			await expectNoChanges(api, dir);
		} finally {
			await cleanUp(api, [collection], teardownFailures);
		}
	});

	test('keeps supplied and generated positions distinct through config apply', async ({ api, teardownFailures }) => {
		const suffix = uniqueSuffix();
		const supplied = `sort_supplied_${suffix}`;
		const numeric = `sort_numeric_${suffix}`;
		const signed = `sort_signed_${suffix}`;

		const expected: Record<string, { positions: Record<string, number>; order: string[] }> = {
			[supplied]: { positions: { id: 1, title: 3, author: 2 }, order: ['id', 'author', 'title'] },
			[numeric]: { positions: { id: 1, title: 2, author: 3 }, order: ['id', 'title', 'author'] },
			[signed]: { positions: { id: 1, title: 2, author: 3 }, order: ['id', 'title', 'author'] },
		};

		const expectDistinctOrder = async () => {
			for (const collection of [supplied, numeric, signed]) {
				expect(await positions(api, collection)).toEqual(expected[collection]!.positions);
				expect(await formOrder(api, collection)).toEqual(expected[collection]!.order);
			}
		};

		try {
			await createCollection(api, {
				collection: supplied,
				meta: {},
				fields: [primaryKey(), text('title', { sort: 3 }), text('author')],
			});

			await createCollection(api, {
				collection: numeric,
				meta: {},
				fields: [primaryKey({ sort: 1 }), text('title', { sort: '2' }), text('author')],
			});

			await createCollection(api, {
				collection: signed,
				meta: {},
				fields: [primaryKey({ sort: 1 }), text('title', { sort: '+2' }), text('author')],
			});

			await expectDistinctOrder();

			const dir = await snapshot(api);

			for (const collection of [supplied, numeric, signed]) await removeCollection(api, collection);

			await apply(api, dir);

			await expectDistinctOrder();
			await expectNoChanges(api, dir);
		} finally {
			await cleanUp(api, [supplied, numeric, signed], teardownFailures);
		}
	});

	test('leaves a field added to an unnumbered form unpositioned and last', async ({ api, teardownFailures }) => {
		const collection = `sort_unnumbered_${uniqueSuffix()}`;

		try {
			await createCollection(api, {
				collection,
				meta: {},
				fields: [primaryKey(), text('title'), text('author')],
			});

			await api.database('directus_fields').where({ collection }).update({ sort: null });

			await addField(api, collection, text('body'));

			expect((await positions(api, collection))['body']).toBeNull();
			expect(await formOrder(api, collection)).toEqual(['id', 'title', 'author', 'body']);
		} finally {
			await cleanUp(api, [collection], teardownFailures);
		}
	});

	test('leaves a field added to a partly numbered form unpositioned and last', async ({ api, teardownFailures }) => {
		const collection = `sort_partly_${uniqueSuffix()}`;

		try {
			await createCollection(api, {
				collection,
				meta: {},
				fields: [primaryKey(), text('title'), text('author')],
			});

			await api.database('directus_fields').where({ collection }).update({ sort: null });
			await api.database('directus_fields').where({ collection, field: 'title' }).update({ sort: 1 });

			await addField(api, collection, text('body'));

			expect((await positions(api, collection))['body']).toBeNull();
			expect(await formOrder(api, collection)).toEqual(['title', 'id', 'author', 'body']);
		} finally {
			await cleanUp(api, [collection], teardownFailures);
		}
	});

	test('leaves a field unpositioned after a sibling at the largest position', async ({ api, teardownFailures }) => {
		const collection = `sort_largest_${uniqueSuffix()}`;

		try {
			await createCollection(api, {
				collection,
				meta: {},
				fields: [primaryKey(), text('title')],
			});

			await api.database('directus_fields').where({ collection, field: 'id' }).update({ sort: 1 });
			await api.database('directus_fields').where({ collection, field: 'title' }).update({ sort: LARGEST_POSITION });

			await addField(api, collection, text('body'));

			expect(await positions(api, collection)).toEqual({ id: 1, title: LARGEST_POSITION, body: null });
			expect(await formOrder(api, collection)).toEqual(['id', 'title', 'body']);
		} finally {
			await cleanUp(api, [collection], teardownFailures);
		}
	});

	test('keeps an unnumbered form unnumbered through config apply', async ({ api, teardownFailures }) => {
		const collection = `sort_kept_${uniqueSuffix()}`;

		try {
			await createCollection(api, {
				collection,
				meta: {},
				fields: [primaryKey(), text('title'), text('author')],
			});

			await api.database('directus_fields').where({ collection }).update({ sort: null });

			const dir = await snapshot(api);
			await removeCollection(api, collection);
			await apply(api, dir);

			expect(await positions(api, collection)).toEqual({ id: null, title: null, author: null });
			await expectNoChanges(api, dir);
		} finally {
			await cleanUp(api, [collection], teardownFailures);
		}
	});

	test('counts only the siblings whose group name matches exactly', async ({ api, teardownFailures }) => {
		const collection = `sort_groups_${uniqueSuffix()}`;

		try {
			await createCollection(api, {
				collection,
				meta: {},
				fields: [
					primaryKey(),
					group('details'),
					group('Details'),
					text('first', { group: 'details', sort: 1 }),
					text('second', { group: 'details', sort: 2 }),
					text('other', { group: 'Details', sort: null }),
				],
			});

			await addField(api, collection, text('third', { group: 'details' }));

			expect((await positions(api, collection))['third']).toBe(3);
			expect(await formOrder(api, collection, 'details')).toEqual(['first', 'second', 'third']);
		} finally {
			await cleanUp(api, [collection], teardownFailures);
		}
	});

	test('counts only the siblings whose collection name matches exactly', async ({ api, teardownFailures }) => {
		const suffix = uniqueSuffix();
		const collection = `strasse_${suffix}`;
		const lookalike = `straße_${suffix}`;

		try {
			await createCollection(api, {
				collection,
				fields: [
					primaryKey(),
					group('details'),
					text('first', { group: 'details', sort: 1 }),
					text('second', { group: 'details', sort: 2 }),
				],
			});

			await createCollection(api, {
				collection: lookalike,
				fields: [primaryKey(), group('details'), text('other', { group: 'details', sort: null })],
			});

			expect((await positions(api, lookalike))['other']).toBeNull();

			await addField(api, collection, text('third', { group: 'details' }));

			expect((await positions(api, collection))['third']).toBe(3);
			expect(await formOrder(api, collection, 'details')).toEqual(['first', 'second', 'third']);
		} finally {
			await cleanUp(api, [lookalike, collection], teardownFailures);
		}
	});
});
