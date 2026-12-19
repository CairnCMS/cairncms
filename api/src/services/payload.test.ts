import { ForbiddenException, InvalidPayloadException } from '@cairncms/exceptions';
import type { Knex } from 'knex';
import knex from 'knex';
import { MockClient, Tracker, createTracker } from 'knex-mock-client';
import type { MockedFunction } from 'vitest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Helpers } from '../../src/database/helpers/index.js';
import { getHelpers } from '../../src/database/helpers/index.js';
import type { Accountability, CollectionsOverview, FieldOverview, Relation } from '@cairncms/types';
import { ItemsService, NO_QUERY_ALIASES, PayloadService } from '../../src/services/index.js';

vi.mock('../../src/database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

describe('Integration Tests', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;

	beforeAll(async () => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	afterEach(() => {
		tracker.reset();
	});

	describe('Services / PayloadService', () => {
		describe('transformers', () => {
			let service: PayloadService;
			let helpers: Helpers;

			beforeEach(() => {
				service = new PayloadService('test', {
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				helpers = getHelpers(db);
			});

			describe('csv', () => {
				it('Returns undefined for illegal values', async () => {
					const result = await service.transformers['cast-csv']!({
						value: 123,
						action: 'read',
						payload: {},
						accountability: { role: null },
						specials: [],
						helpers,
						knex: db,
					});

					expect(result).toBe(undefined);
				});

				it('Returns [] for empty strings', async () => {
					const result = await service.transformers['cast-csv']!({
						value: '',
						action: 'read',
						payload: {},
						accountability: { role: null },
						specials: [],
						helpers,
						knex: db,
					});

					expect(result).toMatchObject([]);
				});

				it('Returns array values as is', async () => {
					const result = await service.transformers['cast-csv']!({
						value: ['test', 'example'],
						action: 'read',
						payload: {},
						accountability: { role: null },
						specials: [],
						helpers,
						knex: db,
					});

					expect(result).toEqual(['test', 'example']);
				});

				it('Splits the CSV string', async () => {
					const result = await service.transformers['cast-csv']!({
						value: 'test,example',
						action: 'read',
						payload: {},
						accountability: { role: null },
						specials: [],
						helpers,
						knex: db,
					});

					expect(result).toMatchObject(['test', 'example']);
				});

				it('Saves array values as joined string', async () => {
					const result = await service.transformers['cast-csv']!({
						value: ['test', 'example'],
						action: 'create',
						payload: {},
						accountability: { role: null },
						specials: [],
						helpers,
						knex: db,
					});

					expect(result).toBe('test,example');
				});

				it('Saves string values as is', async () => {
					const result = await service.transformers['cast-csv']!({
						value: 'test,example',
						action: 'create',
						payload: {},
						accountability: { role: null },
						specials: [],
						helpers,
						knex: db,
					});

					expect(result).toBe('test,example');
				});
			});
		});

		describe('processDates', () => {
			let service: PayloadService;

			const dateFieldId = 'date_field';
			const dateTimeFieldId = 'datetime_field';
			const timestampFieldId = 'timestamp_field';

			beforeEach(() => {
				service = new PayloadService('test', {
					knex: db,
					schema: {
						collections: {
							test: {
								collection: 'test',
								primary: 'id',
								singleton: false,
								sortField: null,
								note: null,
								accountability: null,
								fields: {
									[dateFieldId]: {
										field: dateFieldId,
										defaultValue: null,
										nullable: true,
										generated: false,
										type: 'date',
										dbType: 'date',
										precision: null,
										scale: null,
										special: [],
										note: null,
										validation: null,
										alias: false,
									},
									[dateTimeFieldId]: {
										field: dateTimeFieldId,
										defaultValue: null,
										nullable: true,
										generated: false,
										type: 'dateTime',
										dbType: 'datetime',
										precision: null,
										scale: null,
										special: [],
										note: null,
										validation: null,
										alias: false,
									},
									[timestampFieldId]: {
										field: timestampFieldId,
										defaultValue: null,
										nullable: true,
										generated: false,
										type: 'timestamp',
										dbType: 'timestamp',
										precision: null,
										scale: null,
										special: [],
										note: null,
										validation: null,
										alias: false,
									},
								},
							},
						},
						relations: [],
					},
				});
			});

			describe('processes dates', () => {
				it('with zero values', () => {
					const result = service.processDates(
						[
							{
								[dateFieldId]: '0000-00-00',
								[dateTimeFieldId]: '0000-00-00 00:00:00',
								[timestampFieldId]: '0000-00-00 00:00:00.000',
							},
						],
						'read'
					);

					expect(result).toMatchObject([
						{
							[dateFieldId]: null,
							[dateTimeFieldId]: null,
							[timestampFieldId]: null,
						},
					]);
				});

				it('with typical values', () => {
					const result = service.processDates(
						[
							{
								[dateFieldId]: '2022-01-10',
								[dateTimeFieldId]: '2021-09-31 12:34:56',
								[timestampFieldId]: '1980-12-08 00:11:22.333',
							},
						],
						'read'
					);

					expect(result).toMatchObject([
						{
							[dateFieldId]: '2022-01-10',
							[dateTimeFieldId]: '2021-10-01T12:34:56',
							[timestampFieldId]: new Date('1980-12-08 00:11:22.333').toISOString(),
						},
					]);
				});

				it('with date object values', () => {
					const result = service.processDates(
						[
							{
								[dateFieldId]: new Date(1666777777000),
								[dateTimeFieldId]: new Date(1666666666000),
								[timestampFieldId]: new Date(1666555444333),
							},
						],
						'read'
					);

					expect(result).toMatchObject([
						{
							[dateFieldId]: toLocalISOString(new Date(1666777777000)).slice(0, 10),
							[dateTimeFieldId]: toLocalISOString(new Date(1666666666000)),
							[timestampFieldId]: new Date(1666555444333).toISOString(),
						},
					]);
				});
			});
		});

		describe('processValues — conceal masking on aggregate keys', () => {
			function makeService() {
				const field = (name: string, special: string[] = []) =>
					({
						field: name,
						defaultValue: null,
						nullable: true,
						generated: false,
						type: 'string' as const,
						dbType: 'varchar',
						precision: null,
						scale: null,
						special,
						note: null,
						validation: null,
						alias: false,
					} as any);

				return new PayloadService('test', {
					knex: db,
					schema: {
						collections: {
							test: {
								collection: 'test',
								primary: 'id',
								singleton: false,
								sortField: null,
								note: null,
								accountability: null,
								fields: {
									id: field('id'),
									status: field('status'),
									tfa_secret: field('tfa_secret', ['conceal']),
									token: field('token', ['conceal']),
									password: field('password', ['conceal']),
								},
							},
						},
						relations: [],
					},
				});
			}

			it.each([
				['min', 'tfa_secret', 'raw-secret'],
				['max', 'tfa_secret', 'raw-secret'],
				['min', 'token', 'raw-token'],
				['max', 'password', 'raw-password'],
				['sum', 'tfa_secret', 'raw-secret'],
				['sumDistinct', 'tfa_secret', 'raw-secret'],
				['avg', 'tfa_secret', 'raw-secret'],
				['avgDistinct', 'tfa_secret', 'raw-secret'],
			])('masks value-deriving aggregate %s on %s', async (op, fieldName, raw) => {
				const service = makeService();
				const flatKey = `${op}->${fieldName}`;

				const result = (await service.processValues('read', [{ [flatKey]: raw }], NO_QUERY_ALIASES)) as any[];

				expect(result[0][op][fieldName]).toBe('**********');
			});

			it.each([
				['count', 'tfa_secret', 5],
				['countDistinct', 'tfa_secret', 3],
				['countAll', 'tfa_secret', 7],
			])('does not mask count-style aggregate %s on %s', async (op, fieldName, count) => {
				const service = makeService();
				const flatKey = `${op}->${fieldName}`;

				const result = (await service.processValues('read', [{ [flatKey]: count }], NO_QUERY_ALIASES)) as any[];

				expect(result[0][op][fieldName]).toBe(count);
			});

			it.each([
				['min', 'status', 'active'],
				['max', 'id', 42],
			])('does not mask aggregate %s on non-concealed field %s', async (op, fieldName, value) => {
				const service = makeService();
				const flatKey = `${op}->${fieldName}`;

				const result = (await service.processValues('read', [{ [flatKey]: value }], NO_QUERY_ALIASES)) as any[];

				expect(result[0][op][fieldName]).toBe(value);
			});

			it('masks a numeric zero result on a concealed aggregate without corrupting it to null', async () => {
				const service = makeService();

				const result = (await service.processValues('read', [{ 'sum->tfa_secret': 0 }], NO_QUERY_ALIASES)) as any[];

				expect(result[0].sum.tfa_secret).toBe('**********');
			});

			it('passes null aggregate values through unchanged', async () => {
				const service = makeService();

				const result = (await service.processValues('read', [{ 'min->tfa_secret': null }], NO_QUERY_ALIASES)) as any[];

				expect(result[0].min.tfa_secret).toBeNull();
			});

			it('still masks plain non-aggregate reads of concealed fields (regression)', async () => {
				const service = makeService();

				const result = (await service.processValues('read', [{ tfa_secret: 'raw-secret' }], NO_QUERY_ALIASES)) as any[];

				expect(result[0].tfa_secret).toBe('**********');
			});

			it('masks concealed aggregates in every row of a grouped result', async () => {
				const service = makeService();

				const result = (await service.processValues(
					'read',
					[
						{ 'min->tfa_secret': 'secret-A', 'max->tfa_secret': 'secret-Z', id: 1 },
						{ 'min->tfa_secret': 'secret-B', 'max->tfa_secret': 'secret-Y', id: 2 },
					],
					NO_QUERY_ALIASES
				)) as any[];

				for (const row of result) {
					expect(row.min.tfa_secret).toBe('**********');
					expect(row.max.tfa_secret).toBe('**********');
				}

				expect(result[0].id).toBe(1);
				expect(result[1].id).toBe(2);
			});
		});

		describe('processValues — conceal masking on query aliases (GHSA-p8v3-m643-4xqx)', () => {
			function makeService(collectionName: string, fieldConfigs: Array<[string, string[]?]>) {
				const field = (name: string, special: string[] = []) =>
					({
						field: name,
						defaultValue: null,
						nullable: true,
						generated: false,
						type: 'string' as const,
						dbType: 'varchar',
						precision: null,
						scale: null,
						special,
						note: null,
						validation: null,
						alias: false,
					} as any);

				const fields: Record<string, any> = {};

				for (const [name, special] of fieldConfigs) {
					fields[name] = field(name, special ?? []);
				}

				return new PayloadService(collectionName, {
					knex: db,
					schema: {
						collections: {
							[collectionName]: {
								collection: collectionName,
								primary: 'id',
								singleton: false,
								sortField: null,
								note: null,
								accountability: null,
								fields,
							},
						},
						relations: [],
					},
				});
			}

			function usersService() {
				return makeService('directus_users', [
					['id'],
					['email'],
					['password', ['conceal']],
					['tfa_secret', ['conceal']],
					['token', ['conceal']],
				]);
			}

			function sharesService() {
				return makeService('directus_shares', [['id'], ['password', ['conceal']]]);
			}

			it('masks an aliased concealed field', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ hash: 'raw-hash' }], { hash: 'password' })) as any[];

				expect(result[0].hash).toBe('**********');
			});

			it('does not mask an aliased non-concealed field', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ display_email: 'a@b.com' }], {
					display_email: 'email',
				})) as any[];

				expect(result[0].display_email).toBe('a@b.com');
			});

			it('masks external_identifier and auth_data when their schema entries carry the conceal special (GHSA-mvv8-v4jj-g47j)', async () => {
				const service = makeService('directus_users', [
					['id'],
					['email'],
					['first_name'],
					['external_identifier', ['conceal']],
					['auth_data', ['conceal']],
				]);

				const result = (await service.processValues(
					'read',
					[
						{
							id: 'u1',
							email: 'a@b.c',
							first_name: 'Probe',
							external_identifier: 'oauth-google|SENSITIVE-ID',
							auth_data: '{"refresh_token":"REFRESH-TOKEN-SECRET"}',
						},
					],
					NO_QUERY_ALIASES
				)) as any[];

				expect(result[0].external_identifier).toBe('**********');
				expect(result[0].auth_data).toBe('**********');
				expect(result[0].email).toBe('a@b.c');
				expect(result[0].first_name).toBe('Probe');
			});

			it('masks multiple concealed aliases in a single payload', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ h: 'raw-hash', e: 'a@b.com' }], {
					h: 'password',
					e: 'email',
				})) as any[];

				expect(result[0].h).toBe('**********');
				expect(result[0].e).toBe('a@b.com');
			});

			it('masks canonical concealed reads by name with NO_QUERY_ALIASES', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ password: 'raw-hash' }], NO_QUERY_ALIASES)) as any[];

				expect(result[0].password).toBe('**********');
			});

			it.each([
				['a full payload', [{ password: 'raw-hash' }]],
				['an empty payload', []],
			])('rejects a read without an alias map, with %s', async (_label, payload) => {
				const service = usersService();
				const untyped = service as unknown as { processValues: (...args: unknown[]) => Promise<unknown> };

				// @ts-expect-error: a read must name its alias map
				const calls = [service.processValues('read', payload), untyped.processValues('read', payload, null)];

				for (const call of calls) {
					const error = await call.catch((caught: unknown) => caught);

					expect(error).toBeInstanceOf(Error);
					expect((error as Error).constructor).toBe(Error);

					expect((error as Error).message).toBe(
						'PayloadService.processValues requires an alias map for reads. Use NO_QUERY_ALIASES when the payload contains only canonical field names.'
					);
				}
			});

			it('accepts a write without an alias map', async () => {
				const service = usersService();

				await expect(service.processValues('update', [{ first_name: 'Probe' }])).resolves.toEqual([
					{ first_name: 'Probe' },
				]);
			});

			it('still masks canonical concealed reads when alias map is empty', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ password: 'raw-hash' }], {})) as any[];

				expect(result[0].password).toBe('**********');
			});

			it('does not mask when alias target is not in the collection schema', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ x: 'value' }], { x: 'no_such_field' })) as any[];

				expect(result[0].x).toBe('value');
			});

			it('preserves null aliased concealed value as null', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ hash: null }], { hash: 'password' })) as any[];

				expect(result[0].hash).toBeNull();
			});

			it('masks empty-string aliased concealed value', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ hash: '' }], { hash: 'password' })) as any[];

				expect(result[0].hash).toBe('**********');
			});

			it('masks aliased concealed values across multiple rows', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ hash: 'raw-1' }, { hash: 'raw-2' }], {
					hash: 'password',
				})) as any[];

				expect(result[0].hash).toBe('**********');
				expect(result[1].hash).toBe('**********');
			});

			it('masks aliased concealed field on directus_shares (multi-collection coverage)', async () => {
				const service = sharesService();

				const result = (await service.processValues('read', [{ shared_pwd: 'raw-share-hash' }], {
					shared_pwd: 'password',
				})) as any[];

				expect(result[0].shared_pwd).toBe('**********');
			});

			it('masks both canonical and aliased concealed values in the same payload', async () => {
				const service = usersService();

				const result = (await service.processValues('read', [{ password: 'raw1', hash: 'raw2' }], {
					hash: 'password',
				})) as any[];

				expect(result[0].password).toBe('**********');
				expect(result[0].hash).toBe('**********');
			});

			it('masks a nested level when its own collection-scoped alias map is passed in (per-level seam, not a propagation test)', async () => {
				const parentService = usersService();
				const childService = sharesService();

				const parentResult = (await parentService.processValues(
					'read',
					[{ id: 'u1', email: 'a@b.com' }],
					NO_QUERY_ALIASES
				)) as any[];

				expect(parentResult[0].id).toBe('u1');
				expect(parentResult[0].email).toBe('a@b.com');

				const childResult = (await childService.processValues('read', [{ shared_pwd: 'raw-share-hash' }], {
					shared_pwd: 'password',
				})) as any[];

				expect(childResult[0].shared_pwd).toBe('**********');
			});
		});

		describe('nested write selector and link separation', () => {
			const field = (name: string, overrides: Partial<FieldOverview> = {}): FieldOverview => ({
				field: name,
				defaultValue: null,
				nullable: true,
				generated: false,
				type: 'integer',
				dbType: 'integer',
				precision: null,
				scale: null,
				special: [],
				note: null,
				alias: false,
				validation: null,
				...overrides,
			});

			const collection = (name: string, fields: Record<string, FieldOverview>) => ({
				collection: name,
				primary: 'id',
				singleton: false,
				note: null,
				sortField: null,
				accountability: null,
				fields,
			});

			const relSchema = {
				collections: {
					authors: collection('authors', {
						id: field('id', { nullable: false }),
						name: field('name', { type: 'string', dbType: 'text' }),
						posts: field('posts', { type: 'alias', dbType: null, special: ['o2m'], alias: true }),
					}),
					posts: collection('posts', {
						id: field('id', { nullable: false }),
						title: field('title', { type: 'string', dbType: 'text' }),
						author: field('author'),
						sort: field('sort'),
					}),
				} as CollectionsOverview,
				relations: [
					{
						collection: 'posts',
						field: 'author',
						related_collection: 'authors',
						schema: null,
						meta: {
							id: 1,
							many_collection: 'posts',
							many_field: 'author',
							one_collection: 'authors',
							one_field: 'posts',
							one_collection_field: null,
							one_allowed_collections: null,
							junction_field: null,
							sort_field: 'sort',
							one_deselect_action: 'nullify',
						},
					},
				] as Relation[],
			};

			const a2oSchema = {
				collections: {
					comments: collection('comments', {
						id: field('id', { nullable: false }),
						body: field('body', { type: 'string', dbType: 'text' }),
						collection: field('collection', { type: 'string', dbType: 'text' }),
						item: field('item', { type: 'string', dbType: 'text' }),
					}),
					authors: collection('authors', {
						id: field('id', { nullable: false }),
						name: field('name', { type: 'string', dbType: 'text' }),
					}),
				} as CollectionsOverview,
				relations: [
					{
						collection: 'comments',
						field: 'item',
						related_collection: null,
						schema: null,
						meta: {
							id: 2,
							many_collection: 'comments',
							many_field: 'item',
							one_collection: null,
							one_field: null,
							one_collection_field: 'collection',
							one_allowed_collections: ['authors'],
							junction_field: null,
							sort_field: null,
							one_deselect_action: 'nullify',
						},
					},
				] as Relation[],
			};

			function childSpies() {
				const spies = {
					updateOne: vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue(0),
					createOne: vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue(0),
					createMany: vi.spyOn(ItemsService.prototype, 'createMany').mockResolvedValue([]),
					upsertMany: vi.spyOn(ItemsService.prototype, 'upsertMany').mockResolvedValue([]),
					updateByQuery: vi.spyOn(ItemsService.prototype, 'updateByQuery').mockResolvedValue([]),
					deleteByQuery: vi.spyOn(ItemsService.prototype, 'deleteByQuery').mockResolvedValue([]),
				};

				activeSpies = spies;
				return spies;
			}

			let activeSpies: ReturnType<typeof childSpies> | null = null;
			let activeReadOneSpy: { mockRestore: () => void } | null = null;

			const nonAdminAccountability: Accountability = {
				role: 'role',
				user: 'user',
				admin: false,
				app: true,
				permissions: [],
			};

			afterEach(() => {
				if (activeSpies) {
					for (const spy of Object.values(activeSpies)) spy.mockRestore();
					activeSpies = null;
				}

				if (activeReadOneSpy) {
					activeReadOneSpy.mockRestore();
					activeReadOneSpy = null;
				}
			});

			it('updates an existing m2o related record without its primary key', async () => {
				const spies = childSpies();
				tracker.on.select('authors').response([{ id: 7 }]);

				const service = new PayloadService('posts', { knex: db, schema: relSchema });
				await service.processM2O({ author: { id: 7, name: 'New name' } });

				expect(spies.updateOne).toHaveBeenCalledWith(7, { name: 'New name' }, expect.anything());
			});

			it('updates an existing a2o record without its key and keeps the discriminator on the parent', async () => {
				const spies = childSpies();
				tracker.on.select('authors').response([{ id: 3 }]);

				const service = new PayloadService('comments', { knex: db, schema: a2oSchema });
				const { payload } = await service.processA2O({ collection: 'authors', item: { id: 3, name: 'Renamed' } });

				expect(spies.updateOne).toHaveBeenCalledWith(3, { name: 'Renamed' }, expect.anything());
				expect(payload['collection']).toBe('authors');
			});

			it('updates an already-linked o2m child as metadata only, without a reverse-field write', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: [{ id: 5, title: 'Edited' }] }, 1);

				expect(spies.upsertMany).toHaveBeenCalledWith([{ id: 5, title: 'Edited' }], expect.anything());
			});

			it('skips a key-only already-linked o2m child and retains its key in the exclusion filter', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: [{ id: 5 }] }, 1);

				expect(spies.upsertMany).toHaveBeenCalledWith([], expect.anything());

				const nullifyQuery = spies.updateByQuery.mock.calls[0]![0] as any;
				expect(nullifyQuery.filter._and[1].id._nin).toContain(5);
			});

			it('skips an authorized already-linked o2m no-op without writing the child', async () => {
				const spies = childSpies();
				activeReadOneSpy = vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({ id: 5, author: 1 });
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', {
					knex: db,
					schema: relSchema,
					accountability: nonAdminAccountability,
				});

				await service.processO2M({ posts: [{ id: 5 }] }, 1);

				expect(spies.upsertMany).toHaveBeenCalledWith([], expect.anything());
				expect(spies.updateOne).not.toHaveBeenCalled();
			});

			it('rejects an unauthorized already-linked o2m no-op without entering the child writer', async () => {
				const spies = childSpies();
				activeReadOneSpy = vi.spyOn(ItemsService.prototype, 'readOne').mockRejectedValue(new ForbiddenException());
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', {
					knex: db,
					schema: relSchema,
					accountability: nonAdminAccountability,
				});

				await expect(service.processO2M({ posts: { update: [{ id: 5 }] } }, 1)).rejects.toThrow(ForbiddenException);

				expect(spies.updateOne).not.toHaveBeenCalled();
				expect(spies.upsertMany).not.toHaveBeenCalled();
			});

			it('propagates a non-Forbidden read failure without trying another authorization route', async () => {
				const spies = childSpies();
				const failure = new Error('read transport failed');
				activeReadOneSpy = vi.spyOn(ItemsService.prototype, 'readOne').mockRejectedValue(failure);
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', {
					knex: db,
					schema: relSchema,
					accountability: nonAdminAccountability,
				});

				await expect(service.processO2M({ posts: { update: [{ id: 5 }] } }, 1)).rejects.toThrow(failure);

				expect(ItemsService.prototype.readOne).toHaveBeenCalledTimes(1);
				expect(spies.updateOne).not.toHaveBeenCalled();
				expect(spies.upsertMany).not.toHaveBeenCalled();
			});

			it('rejects an already-linked no-op when the readable child is a different record', async () => {
				const spies = childSpies();

				activeReadOneSpy = vi
					.spyOn(ItemsService.prototype, 'readOne')
					.mockRejectedValueOnce(new ForbiddenException())
					.mockResolvedValueOnce({ id: 999, author: 1 })
					.mockRejectedValueOnce(new ForbiddenException());

				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', {
					knex: db,
					schema: relSchema,
					accountability: nonAdminAccountability,
				});

				await expect(service.processO2M({ posts: { update: [{ id: 5 }] } }, 1)).rejects.toThrow(ForbiddenException);

				expect(spies.updateOne).not.toHaveBeenCalled();
				expect(spies.upsertMany).not.toHaveBeenCalled();
			});

			it('rejects an already-linked no-op when the readable child has a null reverse link', async () => {
				const spies = childSpies();

				activeReadOneSpy = vi
					.spyOn(ItemsService.prototype, 'readOne')
					.mockRejectedValueOnce(new ForbiddenException())
					.mockResolvedValueOnce({ id: 5, author: null })
					.mockRejectedValueOnce(new ForbiddenException());

				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', {
					knex: db,
					schema: relSchema,
					accountability: nonAdminAccountability,
				});

				await expect(service.processO2M({ posts: { update: [{ id: 5 }] } }, 1)).rejects.toThrow(ForbiddenException);

				expect(spies.updateOne).not.toHaveBeenCalled();
				expect(spies.upsertMany).not.toHaveBeenCalled();
			});

			it('rejects an already-linked no-op when the parent relation lists only a different child', async () => {
				const spies = childSpies();

				activeReadOneSpy = vi
					.spyOn(ItemsService.prototype, 'readOne')
					.mockRejectedValueOnce(new ForbiddenException())
					.mockRejectedValueOnce(new ForbiddenException())
					.mockResolvedValueOnce({ posts: [{ id: 999 }] });

				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', {
					knex: db,
					schema: relSchema,
					accountability: nonAdminAccountability,
				});

				await expect(service.processO2M({ posts: { update: [{ id: 5 }] } }, 1)).rejects.toThrow(ForbiddenException);

				expect(spies.updateOne).not.toHaveBeenCalled();
				expect(spies.upsertMany).not.toHaveBeenCalled();
			});

			it('rejects an already-linked no-op when the parent relation names a different parent', async () => {
				const spies = childSpies();

				activeReadOneSpy = vi
					.spyOn(ItemsService.prototype, 'readOne')
					.mockRejectedValueOnce(new ForbiddenException())
					.mockRejectedValueOnce(new ForbiddenException())
					.mockResolvedValueOnce({ id: 999, posts: [{ id: 5 }] });

				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', {
					knex: db,
					schema: relSchema,
					accountability: nonAdminAccountability,
				});

				await expect(service.processO2M({ posts: { update: [{ id: 5 }] } }, 1)).rejects.toThrow(ForbiddenException);

				expect(spies.updateOne).not.toHaveBeenCalled();
				expect(spies.upsertMany).not.toHaveBeenCalled();
			});

			it('retains an explicit reverse field that matches the parent without stripping it', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: [{ id: 5, title: 'X', author: 1 }] }, 1);

				expect(spies.upsertMany).toHaveBeenCalledWith([{ id: 5, title: 'X', author: 1 }], expect.anything());
			});

			it('injects the reverse field when an o2m child is relinked to a new parent', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: 2 }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: [{ id: 5, title: 'Moved' }] }, 1);

				expect(spies.upsertMany).toHaveBeenCalledWith([{ id: 5, title: 'Moved', author: 1 }], expect.anything());
			});

			it('rejects an o2m child whose explicit reverse field conflicts with its parent', async () => {
				childSpies();

				const service = new PayloadService('authors', { knex: db, schema: relSchema });

				await expect(service.processO2M({ posts: [{ id: 5, author: 99 }] }, 1)).rejects.toThrow(
					InvalidPayloadException
				);
			});

			it('creates an o2m child with a supplied key when the row is absent', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: [{ id: 5, title: 'Fresh' }] }, 1);

				expect(spies.upsertMany).toHaveBeenCalledWith([{ id: 5, title: 'Fresh', author: 1 }], expect.anything());
			});

			it('updates a linked o2m alteration child without its key or a reverse-field write', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: { update: [{ id: 5, title: 'Edited' }] } }, 1);

				expect(spies.updateOne).toHaveBeenCalledWith(5, { title: 'Edited' }, expect.anything());
			});

			it('does not update a key-only already-linked o2m alteration child', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: 1 }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: { update: [{ id: 5 }] } }, 1);

				expect(spies.updateOne).not.toHaveBeenCalled();
			});

			it('updates rather than creates a missing-row o2m alteration child', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: { update: [{ id: 5, title: 'X' }] } }, 1);

				expect(spies.updateOne).toHaveBeenCalledWith(5, { title: 'X', author: 1 }, expect.anything());
				expect(spies.createOne).not.toHaveBeenCalled();
				expect(spies.createMany).not.toHaveBeenCalled();
			});

			it('reparents an o2m alteration child with a reverse-field write and no key in the content', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: 2 }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: { update: [{ id: 5, title: 'Moved' }] } }, 1);

				expect(spies.updateOne).toHaveBeenCalledWith(5, { title: 'Moved', author: 1 }, expect.anything());
			});

			it('rejects a conflicting o2m alteration create before the sort lookup', async () => {
				childSpies();

				const service = new PayloadService('authors', { knex: db, schema: relSchema });

				await expect(service.processO2M({ posts: { create: [{ title: 'X', author: 99 }] } }, 1)).rejects.toThrow(
					InvalidPayloadException
				);

				expect(tracker.history.select.length).toBe(0);
			});

			it('rejects an o2m alteration create whose explicit reverse field is null', async () => {
				childSpies();

				const service = new PayloadService('authors', { knex: db, schema: relSchema });

				await expect(service.processO2M({ posts: { create: [{ title: 'X', author: null }] } }, 1)).rejects.toThrow(
					InvalidPayloadException
				);
			});

			it('creates an o2m alteration child linked to its parent', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ max: null }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: { create: [{ title: 'X' }] } }, 1);

				expect(spies.createMany).toHaveBeenCalledWith([{ title: 'X', sort: 1, author: 1 }], expect.anything());
			});

			it('rejects a malformed o2m child key before reading', async () => {
				childSpies();

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await expect(service.processO2M({ posts: [{ id: 'not-a-number', title: 'X' }] }, 1)).rejects.toThrow();
				expect(tracker.history.select.length).toBe(0);
			});

			it('resolves a numeric-zero parent for the reverse field', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ author: null }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: [{ id: 5, title: 'X' }] }, 0);

				expect(spies.upsertMany).toHaveBeenCalledWith([{ id: 5, title: 'X', author: 0 }], expect.anything());
			});

			it('resolves a numeric-zero parent for a detailed create', async () => {
				const spies = childSpies();
				tracker.on.select('posts').response([{ max: null }]);

				const service = new PayloadService('authors', { knex: db, schema: relSchema });
				await service.processO2M({ posts: { create: [{ title: 'X' }] } }, 0);

				expect(spies.createMany).toHaveBeenCalledWith([{ title: 'X', sort: 1, author: 0 }], expect.anything());
			});
		});
	});
});

function toLocalISOString(date: Date) {
	const year = String(date.getFullYear());
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	const hours = String(date.getHours()).padStart(2, '0');
	const minutes = String(date.getMinutes()).padStart(2, '0');
	const seconds = String(date.getSeconds()).padStart(2, '0');

	return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;
}
