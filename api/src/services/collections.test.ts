import { ForbiddenException } from '@cairncms/exceptions';
import knex from 'knex';
import { createTracker, MockClient, type Tracker } from 'knex-mock-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockInspector } = vi.hoisted(() => ({
	mockInspector: {
		overview: vi.fn(),
		tableInfo: vi.fn(),
		foreignKeys: vi.fn(),
	},
}));

vi.mock('@cairncms/schema', async (importOriginal) => ({
	...(await importOriginal<typeof import('@cairncms/schema')>()),
	createInspector: () => mockInspector,
}));

vi.mock('../../src/database/index', () => ({
	__esModule: true,
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

import { CollectionsService } from './collections.js';
import { ItemsService } from './items.js';

const admin = { role: 'admin', admin: true } as any;

describe('CollectionsService schema-apply refusals', () => {
	let db: any;
	let tracker: Tracker;
	let writes: string[];

	beforeEach(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
		writes = [];

		tracker.on.any(/create table|drop table|alter table|insert into|update |delete from/i).response((q) => {
			writes.push(q.sql);
			return [];
		});
	});

	afterEach(() => {
		tracker.reset();
		mockInspector.overview.mockReset();
		mockInspector.tableInfo.mockReset();
		mockInspector.foreignKeys.mockReset();
		vi.restoreAllMocks();
	});

	function service(schema: Record<string, any>) {
		return new CollectionsService({ knex: db, schema: schema as any, accountability: admin });
	}

	it('createOne refuses the directus_ prefix before any write', async () => {
		await expect(
			service({ collections: {}, relations: [] }).createOne({
				collection: 'directus_articles',
				schema: {},
				meta: { note: 'unused' },
			} as any)
		).rejects.toThrow(`Collections can't start with "directus_"`);

		expect(writes).toEqual([]);
	});

	it('createOne refuses a collection that already exists before any write', async () => {
		tracker.on.select('directus_collections').response([]);

		await expect(
			service({ collections: { articles: { collection: 'articles' } }, relations: [] }).createOne({
				collection: 'articles',
				schema: {},
				meta: { note: 'unused' },
			} as any)
		).rejects.toThrow('Collection "articles" already exists.');

		expect(writes).toEqual([]);
	});

	it('createMany refuses a non-admin before checking field types or starting a transaction', async () => {
		const transaction = vi.spyOn(db, 'transaction');

		const nonAdmin = new CollectionsService({
			knex: db,
			schema: { collections: {}, relations: [] } as any,
			accountability: { role: 'editor', admin: false } as any,
		});

		await expect(
			nonAdmin.createMany([
				{ collection: 'articles', schema: {}, fields: [{ field: 'location', type: 'geometry.Point.extra' }] },
			] as any)
		).rejects.toBeInstanceOf(ForbiddenException);

		expect(transaction).not.toHaveBeenCalled();
		expect(tracker.history.all).toEqual([]);
	});

	it('createMany refuses an undeclared field type in any payload before starting a transaction', async () => {
		const transaction = vi.spyOn(db, 'transaction');

		await expect(
			service({ collections: {}, relations: [] }).createMany([
				{ collection: 'articles', schema: {} },
				{ collection: 'places', schema: {}, fields: [{ field: 'location', type: 'geometry.Point.extra' }] },
			] as any)
		).rejects.toThrow('Illegal type passed: "geometry.Point.extra"');

		expect(transaction).not.toHaveBeenCalled();
		expect(writes).toEqual([]);
	});

	it('deleteOne refuses a collection that does not exist before any write', async () => {
		mockInspector.tableInfo.mockResolvedValue([]);
		vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([] as any);

		await expect(service({ collections: {}, relations: [] }).deleteOne('ghost')).rejects.toBeInstanceOf(
			ForbiddenException
		);

		expect(writes).toEqual([]);
	});
});

describe('CollectionsService field positions on create', () => {
	let db: any;
	let tracker: Tracker;
	let created: Record<string, unknown>[];

	beforeEach(() => {
		db = vi.mocked(knex.default({ client: MockClient, dialect: 'pg' }));
		tracker = createTracker(db);
		created = [];

		tracker.on.select('directus_collections').response([]);
		tracker.on.any(/create table|insert into/i).response([]);

		vi.spyOn(ItemsService.prototype, 'createMany').mockImplementation(async function (this: ItemsService, data) {
			if (this.collection === 'directus_fields') created = data as Record<string, unknown>[];
			return [];
		});
	});

	afterEach(() => {
		tracker.reset();
		vi.restoreAllMocks();
	});

	async function create(fields: Record<string, unknown>[]) {
		await new CollectionsService({
			knex: db,
			schema: { collections: {}, relations: [] } as any,
			accountability: admin,
		}).createOne({ collection: 'articles', schema: {}, fields } as any);

		return created.map((meta) => ({ field: meta['field'], group: meta['group'], sort: meta['sort'] }));
	}

	const field = (name: string, meta: Record<string, unknown> = {}) => ({ field: name, type: 'string', meta });
	const alias = (name: string, meta: Record<string, unknown> = {}) => ({ field: name, type: 'alias', meta });

	it('numbers top-level fields in the supplied order', async () => {
		expect(await create([field('id'), field('title'), field('author')])).toEqual([
			{ field: 'id', group: undefined, sort: 1 },
			{ field: 'title', group: undefined, sort: 2 },
			{ field: 'author', group: undefined, sort: 3 },
		]);
	});

	it('restarts the numbering within each group', async () => {
		expect(
			await create([
				field('id'),
				alias('details'),
				field('title', { group: 'details' }),
				field('body', { group: 'details' }),
				field('author'),
			])
		).toEqual([
			{ field: 'id', group: undefined, sort: 1 },
			{ field: 'details', group: undefined, sort: 2 },
			{ field: 'title', group: 'details', sort: 1 },
			{ field: 'body', group: 'details', sort: 2 },
			{ field: 'author', group: undefined, sort: 3 },
		]);
	});

	it('keeps a supplied position, including null', async () => {
		expect(await create([field('id', { sort: 5 }), field('title', { sort: null }), field('author')])).toEqual([
			{ field: 'id', group: undefined, sort: 5 },
			{ field: 'title', group: undefined, sort: null },
			{ field: 'author', group: undefined, sort: 1 },
		]);
	});

	it('avoids a supplied position when generating one', async () => {
		expect(await create([field('id'), field('title', { sort: 3 }), field('author')])).toEqual([
			{ field: 'id', group: undefined, sort: 1 },
			{ field: 'title', group: undefined, sort: 3 },
			{ field: 'author', group: undefined, sort: 2 },
		]);
	});

	it.each(['2', '+2', ' 2 ', '2.0'])('avoids a supplied position of %j and writes it as given', async (sort) => {
		expect(await create([field('id', { sort: 1 }), field('title', { sort }), field('author')])).toEqual([
			{ field: 'id', group: undefined, sort: 1 },
			{ field: 'title', group: undefined, sort },
			{ field: 'author', group: undefined, sort: 3 },
		]);
	});

	it('keeps the metadata of a field in an empty-string group', async () => {
		await create([field('id'), field('title', { group: '', hidden: true, note: 'Kept' })]);

		expect(created.find((meta) => meta['field'] === 'title')).toMatchObject({
			group: '',
			hidden: true,
			note: 'Kept',
			sort: 1,
		});
	});

	it('writes no metadata row for a field supplied without metadata', async () => {
		await create([field('id'), { field: 'plain', type: 'string' }]);

		expect(created.map((meta) => meta['field'])).toEqual(['id']);
	});
});
