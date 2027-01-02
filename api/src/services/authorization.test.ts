import { FailedValidationException, ForbiddenException } from '@cairncms/exceptions';
import type { Accountability, Aggregate, Filter, Query, SchemaOverview } from '@cairncms/types';
import type { Knex } from 'knex';
import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import type { MockedFunction } from 'vitest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from './authorization.js';

vi.mock('../database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

const testSchema = {
	collections: {
		directus_users: {
			collection: 'directus_users',
			primary: 'id',
			singleton: false,
			sortField: null,
			note: null,
			accountability: null,
			fields: {
				id: {
					field: 'id',
					defaultValue: null,
					nullable: true,
					generated: true,
					type: 'uuid',
					dbType: 'uuid',
					precision: null,
					scale: null,
					special: [],
					note: null,
					validation: null,
					alias: false,
				},
				role: {
					field: 'role',
					defaultValue: null,
					nullable: true,
					generated: false,
					type: 'uuid',
					dbType: 'uuid',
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
} as SchemaOverview;

describe('AuthorizationService.validatePayload — _in filter with empty array (GHSA-hxgm-ghmv-xjjm)', () => {
	let db: MockedFunction<Knex>;

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		createTracker(db);
	});

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('throws FailedValidationException when permission validation carries _in [] and the payload would otherwise pass', () => {
		const accountability: Accountability = {
			role: 'restricted-editor-role-uuid',
			user: 'user-uuid',
			admin: false,
			app: true,
			permissions: [
				{
					id: 1,
					role: 'restricted-editor-role-uuid',
					collection: 'directus_users',
					action: 'update',
					permissions: {},
					validation: { role: { _in: [] } },
					presets: {},
					fields: ['*'],
				},
			],
		};

		const service = new AuthorizationService({
			knex: db,
			schema: testSchema,
			accountability,
		});

		let thrown: unknown;

		try {
			service.validatePayload('update', 'directus_users', { role: 'admin-role-uuid' });
		} catch (err) {
			thrown = err;
		}

		expect(thrown).toBeDefined();
		expect(Array.isArray(thrown)).toBe(true);
		expect((thrown as unknown[]).length).toBeGreaterThan(0);
		expect((thrown as unknown[])[0]).toBeInstanceOf(FailedValidationException);
	});

	it('returns the payload without throwing when permission validation carries _in with a matching value', () => {
		const accountability: Accountability = {
			role: 'restricted-editor-role-uuid',
			user: 'user-uuid',
			admin: false,
			app: true,
			permissions: [
				{
					id: 1,
					role: 'restricted-editor-role-uuid',
					collection: 'directus_users',
					action: 'update',
					permissions: {},
					validation: { role: { _in: ['some-allowed-role-uuid'] } },
					presets: {},
					fields: ['*'],
				},
			],
		};

		const service = new AuthorizationService({
			knex: db,
			schema: testSchema,
			accountability,
		});

		const result = service.validatePayload('update', 'directus_users', {
			role: 'some-allowed-role-uuid',
		});

		expect(result).toStrictEqual({ role: 'some-allowed-role-uuid' });
	});
});

describe('AuthorizationService.validatePayload range rules', () => {
	let db: MockedFunction<Knex>;

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		createTracker(db);
	});

	function validate(validation: Record<string, unknown>, role: unknown): unknown[] {
		const accountability: Accountability = {
			role: 'editor-role-uuid',
			user: 'user-uuid',
			admin: false,
			app: true,
			permissions: [
				{
					id: 1,
					role: 'editor-role-uuid',
					collection: 'directus_users',
					action: 'update',
					permissions: {},
					validation: validation as Filter,
					presets: {},
					fields: ['*'],
				},
			],
		};

		const service = new AuthorizationService({ knex: db, schema: testSchema, accountability });

		try {
			service.validatePayload('update', 'directus_users', { role });
			return [];
		} catch (error) {
			return error as unknown[];
		}
	}

	const GENERIC = { message: 'Validation failed for field "role".', extensions: { field: 'role' } };

	it.each([
		['_between', [10, 20]],
		['_between', [0, 5]],
		['_between', [10, 5]],
		['_nbetween', [10, 20]],
		['_nbetween', [0, 10]],
	])('reports one generic error when %s %j rejects 7', (operator, bounds) => {
		const errors = validate({ role: { [operator]: bounds } }, 7);

		expect(errors).toHaveLength(1);
		expect(errors[0]).toBeInstanceOf(FailedValidationException);
		expect(errors[0]).toMatchObject(GENERIC);
	});

	it('reports two errors for two separately authored ranges on the same field', () => {
		const errors = validate({ _and: [{ role: { _between: [10, 20] } }, { role: { _between: [0, 5] } }] }, 7);

		expect(errors).toHaveLength(2);
		for (const error of errors) expect(error).toMatchObject(GENERIC);
	});

	it.each([
		[[10, 20], 5, false],
		[[10, 20], 15, false],
		[[10, 20], 25, false],
		[[20, 10], 15, true],
		[[20, 10], 5, false],
	])('keeps the outcome of _nbetween %j for %d', (bounds, role, passes) => {
		expect(validate({ role: { _nbetween: bounds } }, role).length === 0).toBe(passes);
	});
});

describe('AuthorizationService.processAST — sort operand requires field-read authority', () => {
	let db: MockedFunction<Knex>;

	function makeField(name: string, type: 'string' | 'uuid' = 'string'): any {
		return {
			field: name,
			defaultValue: null,
			nullable: true,
			generated: false,
			type,
			dbType: type === 'uuid' ? 'uuid' : 'varchar',
			precision: null,
			scale: null,
			special: [],
			note: null,
			validation: null,
			alias: false,
		};
	}

	const employeesSchema = {
		collections: {
			employees: {
				collection: 'employees',
				primary: 'id',
				singleton: false,
				sortField: null,
				note: null,
				accountability: null,
				fields: {
					id: makeField('id', 'uuid'),
					name: makeField('name'),
					salary: makeField('salary'),
					company: makeField('company', 'uuid'),
				},
			},
			companies: {
				collection: 'companies',
				primary: 'id',
				singleton: false,
				sortField: null,
				note: null,
				accountability: null,
				fields: {
					id: makeField('id', 'uuid'),
					name: makeField('name'),
					secret_revenue: makeField('secret_revenue'),
				},
			},
		},
		relations: [
			{
				collection: 'employees',
				field: 'company',
				related_collection: 'companies',
				schema: null,
				meta: null,
			},
		],
	} as unknown as SchemaOverview;

	function makeService(fields: string[]): AuthorizationService {
		const accountability: Accountability = {
			user: 'user-uuid',
			role: 'role-uuid',
			admin: false,
			app: true,
			permissions: [
				{
					id: 1,
					role: 'role-uuid',
					collection: 'employees',
					action: 'read',
					permissions: {},
					validation: null,
					presets: null,
					fields,
				},
			],
		};

		return new AuthorizationService({ knex: db, schema: employeesSchema, accountability });
	}

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		createTracker(db);
	});

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('bug-exposing — sort by unread field is rejected', () => {
		it('throws ForbiddenException for sort on a field not in permission.fields', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'], sort: ['salary'] }, employeesSchema, {
				accountability: service.accountability,
			});

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});

		it('throws ForbiddenException for descending sort on unread field', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'], sort: ['-salary'] }, employeesSchema, {
				accountability: service.accountability,
			});

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});
	});

	describe('regression — sort by readable field is accepted', () => {
		it('accepts sort on a permitted field', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'], sort: ['name'] }, employeesSchema, {
				accountability: service.accountability,
			});

			await expect(service.processAST(ast)).resolves.toBeDefined();
		});

		it('wildcard permission accepts sort on any field', async () => {
			const service = makeService(['*']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery('employees', { fields: ['*'], sort: ['salary'] }, employeesSchema, {
				accountability: service.accountability,
			});

			await expect(service.processAST(ast)).resolves.toBeDefined();
		});
	});

	describe('bug-exposing — function-wrapped sort on unread field is rejected', () => {
		it('throws ForbiddenException for year(salary) when salary is unread', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery(
				'employees',
				{ fields: ['id', 'name'], sort: ['year(salary)'] },
				employeesSchema,
				{ accountability: service.accountability }
			);

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});
	});

	describe('bug-exposing — alias sort mapped to an unread real field is rejected', () => {
		it('throws ForbiddenException when alias resolves to an unread field', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery(
				'employees',
				{ fields: ['id', 'name'], sort: ['display'], alias: { display: 'salary' } },
				employeesSchema,
				{ accountability: service.accountability }
			);

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});
	});

	describe('bug-exposing — group operand on unread field is rejected via AST fields rewrite', () => {
		it('throws ForbiddenException when grouping by an unread field', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery(
				'employees',
				{ fields: ['id', 'name'], group: ['salary'], aggregate: { count: ['*'] } },
				employeesSchema,
				{ accountability: service.accountability }
			);

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});
	});

	describe('bug-exposing — relational sort by an unread field on the related collection is rejected', () => {
		function makeServiceWithRelatedRead(): AuthorizationService {
			const accountability: Accountability = {
				user: 'user-uuid',
				role: 'role-uuid',
				admin: false,
				app: true,
				permissions: [
					{
						id: 1,
						role: 'role-uuid',
						collection: 'employees',
						action: 'read',
						permissions: {},
						validation: null,
						presets: null,
						fields: ['id', 'name', 'company'],
					},
					{
						id: 2,
						role: 'role-uuid',
						collection: 'companies',
						action: 'read',
						permissions: {},
						validation: null,
						presets: null,
						fields: ['id', 'name'],
					},
				],
			};

			return new AuthorizationService({ knex: db, schema: employeesSchema, accountability });
		}

		it('throws ForbiddenException when sort references a field unread on the related collection', async () => {
			const service = makeServiceWithRelatedRead();
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery(
				'employees',
				{ fields: ['id', 'name'], sort: ['company.secret_revenue'] },
				employeesSchema,
				{ accountability: service.accountability }
			);

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});

		it('accepts sort on a readable field on the related collection (regression)', async () => {
			const service = makeServiceWithRelatedRead();
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery(
				'employees',
				{ fields: ['id', 'name'], sort: ['company.name'] },
				employeesSchema,
				{ accountability: service.accountability }
			);

			await expect(service.processAST(ast)).resolves.toBeDefined();
		});
	});

	describe('a malformed function-shaped field name', () => {
		const malformed = ')' + '('.repeat(20_000);

		it('is rejected as unreadable when requested directly', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery('employees', { fields: ['id', malformed] }, employeesSchema, {
				accountability: service.accountability,
			});

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});

		it('is rejected as unreadable when requested through an alias', async () => {
			const service = makeService(['id', 'name']);
			const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');

			const ast = await getASTFromQuery(
				'employees',
				{ fields: ['id', 'renamed'], alias: { renamed: malformed } },
				employeesSchema,
				{ accountability: service.accountability }
			);

			await expect(service.processAST(ast)).rejects.toBeInstanceOf(ForbiddenException);
		});
	});
});

describe('AuthorizationService.processAST sorts by aggregate results', () => {
	let db: MockedFunction<Knex>;

	function makeField(name: string): any {
		return { field: name, type: 'integer', special: [], alias: false, nullable: true, generated: false };
	}

	function makeSchema(relationFields: string[] = []): SchemaOverview {
		const orderFields = ['id', 'region', 'amount', 'cost', ...relationFields];

		return {
			collections: {
				orders: {
					collection: 'orders',
					primary: 'id',
					singleton: false,
					sortField: null,
					note: null,
					accountability: null,
					fields: Object.fromEntries(orderFields.map((name) => [name, makeField(name)])),
				},
				people: {
					collection: 'people',
					primary: 'id',
					singleton: false,
					sortField: null,
					note: null,
					accountability: null,
					fields: { id: makeField('id'), amount: makeField('amount') },
				},
			},
			relations: relationFields.map((name) => ({
				collection: 'orders',
				field: name,
				related_collection: 'people',
				schema: null,
				meta: null,
			})),
		} as unknown as SchemaOverview;
	}

	function permission(collection: string, fields: string[]) {
		return {
			id: 1,
			role: 'role-uuid',
			collection,
			action: 'read' as const,
			permissions: {},
			validation: null,
			presets: null,
			fields,
		};
	}

	async function process(query: Query, permissions: ReturnType<typeof permission>[], schema = makeSchema()) {
		const accountability: Accountability = {
			user: 'user-uuid',
			role: 'role-uuid',
			admin: false,
			app: true,
			permissions,
		};

		const service = new AuthorizationService({ knex: db, schema, accountability });
		const { default: getASTFromQuery } = await import('../utils/get-ast-from-query.js');
		const ast = await getASTFromQuery('orders', query, schema, { accountability });

		return service.processAST(ast);
	}

	const readsRegionAndAmount = [permission('orders', ['region', 'amount'])];

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		createTracker(db);
	});

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('accepts a sort by an aggregate of a readable field', async () => {
		await expect(
			process({ aggregate: { sum: ['amount'] }, group: ['region'], sort: ['-sum.amount'] }, readsRegionAndAmount)
		).resolves.toBeDefined();
	});

	it.each([
		[{ count: ['*'] }, '-count'],
		[{ count: ['*'] }, 'count.*'],
		[{ countAll: ['*'] }, '-countAll'],
	])('accepts a row count sort without any field (%j, %s)', async (aggregate, sort) => {
		await expect(
			process({ aggregate: aggregate as Aggregate, group: ['region'], sort: [sort] }, readsRegionAndAmount)
		).resolves.toBeDefined();
	});

	it('rejects a sort by an aggregate of an unread field', async () => {
		await expect(
			process({ aggregate: { sum: ['cost'] }, group: ['region'], sort: ['-sum.cost'] }, readsRegionAndAmount)
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('keeps rejecting a sort by an aggregate the query does not request', async () => {
		await expect(
			process({ aggregate: { count: ['*'] }, group: ['region'], sort: ['-sum.amount'] }, readsRegionAndAmount)
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	describe('with a relation named after an operation', () => {
		const schema = makeSchema(['sum']);
		const query = { aggregate: { sum: ['amount'] }, group: ['id'], sort: ['sum.amount'] };

		it('accepts the relational sort when the relation and the related field are readable', async () => {
			await expect(
				process(query, [permission('orders', ['id', 'amount', 'sum']), permission('people', ['id', 'amount'])], schema)
			).resolves.toBeDefined();
		});

		it('requires the relation as before', async () => {
			await expect(
				process(query, [permission('orders', ['id', 'amount']), permission('people', ['id', 'amount'])], schema)
			).rejects.toBeInstanceOf(ForbiddenException);
		});

		it('requires the related field as before', async () => {
			await expect(
				process(query, [permission('orders', ['id', 'amount', 'sum']), permission('people', ['id'])], schema)
			).rejects.toBeInstanceOf(ForbiddenException);
		});
	});
});
