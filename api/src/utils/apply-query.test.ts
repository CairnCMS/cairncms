import { InvalidQueryException } from '@cairncms/exceptions';
import type { Accountability, Aggregate, Permission, Query, SchemaOverview } from '@cairncms/types';
import knex from 'knex';
import { describe, expect, it } from 'vitest';
import applyQuery, { applyFilter, applySearch, applySort, validateGroupOperands } from './apply-query.js';
import getASTFromQuery from './get-ast-from-query.js';

const PUBLIC_ROLE_ID = '00000000-0000-0000-0000-000000000000';

const DB_TYPE_BY_FIELD_TYPE: Record<'string' | 'integer' | 'uuid', string> = {
	string: 'varchar',
	integer: 'integer',
	uuid: 'uuid',
};

function makeField(name: string, type: 'string' | 'integer' | 'uuid' = 'string', special: string[] = []): any {
	return {
		field: name,
		defaultValue: null,
		nullable: true,
		generated: false,
		type,
		dbType: DB_TYPE_BY_FIELD_TYPE[type],
		precision: null,
		scale: null,
		special,
		note: null,
		validation: null,
		alias: false,
	};
}

function makeSchema(): SchemaOverview {
	return {
		collections: {
			notes: {
				collection: 'notes',
				primary: 'id',
				singleton: false,
				sortField: null,
				note: null,
				accountability: null,
				fields: {
					id: makeField('id', 'uuid'),
					title: makeField('title'),
					body: makeField('body'),
					secret_note: makeField('secret_note'),
					secret_token: makeField('secret_token', 'string', ['conceal']),
					rank: makeField('rank', 'integer'),
				},
			},
		},
		relations: [],
	} as unknown as SchemaOverview;
}

function makeRelationalSchema(): SchemaOverview {
	return {
		collections: {
			notes: {
				collection: 'notes',
				primary: 'id',
				singleton: false,
				sortField: null,
				note: null,
				accountability: null,
				fields: {
					id: makeField('id', 'uuid'),
					title: makeField('title'),
					author: makeField('author', 'uuid'),
				},
			},
			users: {
				collection: 'users',
				primary: 'id',
				singleton: false,
				sortField: null,
				note: null,
				accountability: null,
				fields: {
					id: makeField('id', 'uuid'),
					name: makeField('name'),
					tfa_secret: makeField('tfa_secret', 'string', ['conceal']),
				},
			},
		},
		relations: [
			{
				collection: 'notes',
				field: 'author',
				related_collection: 'users',
				schema: null,
				meta: null,
			},
		],
	} as unknown as SchemaOverview;
}

function makeBuilder() {
	return knex.default({ client: 'sqlite3', useNullAsDefault: true }).from('notes').select('*');
}

function makePermission(fields: string[] | null): Permission {
	return {
		id: 1,
		role: 'role-uuid',
		collection: 'notes',
		action: 'read',
		permissions: null,
		validation: null,
		presets: null,
		fields,
	};
}

function makeAccountability(overrides: Partial<Accountability> = {}): Accountability {
	return {
		user: 'user-uuid',
		role: 'role-uuid',
		admin: false,
		app: true,
		ip: '127.0.0.1',
		permissions: [makePermission(['title', 'body'])],
		...overrides,
	};
}

describe('applySearch — field-permission scoping (GHSA-7wq3-jr35-275c)', () => {
	describe('bug-exposing — restricted field excluded from search', () => {
		it('non-admin caller with read permission on a subset of searchable fields scopes search to that subset', async () => {
			const dbQuery = makeBuilder();
			const accountability = makeAccountability({ permissions: [makePermission(['title', 'body'])] });

			applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).toContain('title');
			expect(sql).toContain('body');
			expect(sql).not.toContain('secret_note');
		});

		it('non-admin caller with empty read fields produces a forced-false predicate', async () => {
			const dbQuery = makeBuilder();
			const accountability = makeAccountability({ permissions: [makePermission([])] });

			applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).toContain('1 = 0');
			expect(sql).not.toContain('title');
			expect(sql).not.toContain('secret_note');
		});

		it('non-admin caller with no matching read permission for the collection produces a forced-false predicate', async () => {
			const dbQuery = makeBuilder();
			const accountability = makeAccountability({ permissions: [] });

			applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).toContain('1 = 0');
		});

		it('non-admin caller whose only allowed field has a non-matching type for the search term produces a forced-false predicate', async () => {
			const dbQuery = makeBuilder();
			const accountability = makeAccountability({ permissions: [makePermission(['id'])] });

			applySearch(makeSchema(), dbQuery, 'not-a-uuid', 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).not.toContain('LOWER(`notes`.`id`)');
			expect(sql).toContain('1 = 0');
		});
	});

	describe('regression guards — bypass paths preserved', () => {
		it('admin caller (admin === true) bypasses the filter and searches all type-matching fields', async () => {
			const dbQuery = makeBuilder();
			const accountability = makeAccountability({ admin: true, permissions: [] });

			applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).toContain('title');
			expect(sql).toContain('body');
			expect(sql).toContain('secret_note');
		});

		it('null accountability bypasses the filter (internal/trusted-caller convention)', async () => {
			const dbQuery = makeBuilder();

			applySearch(makeSchema(), dbQuery, 'foo', 'notes', null);

			const { sql } = dbQuery.toSQL();

			expect(sql).toContain('title');
			expect(sql).toContain('secret_note');
		});

		it('wildcard fields (["*"]) on the read permission bypasses the field filter', async () => {
			const dbQuery = makeBuilder();
			const accountability = makeAccountability({ permissions: [makePermission(['*'])] });

			applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).toContain('title');
			expect(sql).toContain('secret_note');
		});
	});

	describe('public-role enumeration (the advisory PoC surface)', () => {
		it('public-role-shaped accountability with restricted read fields scopes search away from secret fields', async () => {
			const dbQuery = makeBuilder();

			const accountability: Accountability = {
				user: null,
				role: PUBLIC_ROLE_ID,
				admin: false,
				app: false,
				ip: '127.0.0.1',
				permissions: [
					{
						id: 99,
						role: PUBLIC_ROLE_ID,
						collection: 'notes',
						action: 'read',
						permissions: null,
						validation: null,
						presets: null,
						fields: ['title'],
					},
				],
			};

			applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).toContain('title');
			expect(sql).not.toContain('secret_note');
			expect(sql).not.toContain('body');
		});
	});
});

describe('applySearch — conceal-field exclusion (GHSA-8jpw-gpr4-8cmh)', () => {
	it('non-admin with read permission on a concealed field still does not search it', async () => {
		const dbQuery = makeBuilder();
		const accountability = makeAccountability({ permissions: [makePermission(['title', 'secret_token'])] });

		applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

		const { sql } = dbQuery.toSQL();

		expect(sql).toContain('title');
		expect(sql).not.toContain('secret_token');
	});

	it('admin caller (admin === true) does not search concealed fields', async () => {
		const dbQuery = makeBuilder();
		const accountability = makeAccountability({ admin: true, permissions: [] });

		applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

		const { sql } = dbQuery.toSQL();

		expect(sql).toContain('title');
		expect(sql).toContain('body');
		expect(sql).not.toContain('secret_token');
	});

	it('trusted/null-accountability caller does not search concealed fields', async () => {
		const dbQuery = makeBuilder();

		applySearch(makeSchema(), dbQuery, 'foo', 'notes', null);

		const { sql } = dbQuery.toSQL();

		expect(sql).toContain('title');
		expect(sql).not.toContain('secret_token');
	});

	it('wildcard ["*"] permission does not widen search to concealed fields', async () => {
		const dbQuery = makeBuilder();
		const accountability = makeAccountability({ permissions: [makePermission(['*'])] });

		applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

		const { sql } = dbQuery.toSQL();

		expect(sql).toContain('title');
		expect(sql).toContain('secret_note');
		expect(sql).not.toContain('secret_token');
	});

	it('non-concealed permitted fields are still searched (regression)', async () => {
		const dbQuery = makeBuilder();
		const accountability = makeAccountability({ permissions: [makePermission(['title'])] });

		applySearch(makeSchema(), dbQuery, 'foo', 'notes', accountability);

		const { sql } = dbQuery.toSQL();

		expect(sql).toContain('title');
		expect(sql).not.toContain('secret_token');
	});
});

describe('applySearch — numeric field accepts only decimal values', () => {
	it.each(['0x56071c902718e681e274DB0AaC9B4Ed2d027924d', '0b11111', '0.42e3', 'Infinity', '42.000'])(
		'does not match %s against a numeric field',
		async (value) => {
			const dbQuery = makeBuilder();
			const accountability = makeAccountability({ permissions: [makePermission(['rank'])] });

			applySearch(makeSchema(), dbQuery, value, 'notes', accountability);

			const { sql } = dbQuery.toSQL();

			expect(sql).not.toContain('rank');
			expect(sql).toContain('1 = 0');
		}
	);

	it.each(['1234', '-128', '12.34'])('matches decimal %s against a numeric field', async (value) => {
		const dbQuery = makeBuilder();
		const accountability = makeAccountability({ permissions: [makePermission(['rank'])] });

		applySearch(makeSchema(), dbQuery, value, 'notes', accountability);

		const { sql, bindings } = dbQuery.toSQL();

		expect(sql).toContain('rank');
		expect(bindings).toContain(Number(value));
	});
});

describe('applySort — unknown column validation', () => {
	function callApplySort(sort: string[]) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		return applySort(knexInstance, makeSchema(), dbQuery, { sort }, 'notes', {});
	}

	describe('bug-exposing — unknown sort fields raise InvalidQueryException', () => {
		it('throws InvalidQueryException when the sort field does not exist', () => {
			expect(() => callApplySort(['sort'])).toThrow(InvalidQueryException);
		});

		it('throws InvalidQueryException with descending prefix on a missing field', () => {
			expect(() => callApplySort(['-sort'])).toThrow(InvalidQueryException);
		});

		it('throws InvalidQueryException when one of several sort fields is missing', () => {
			expect(() => callApplySort(['title', 'nonexistent'])).toThrow(InvalidQueryException);
		});

		it('error message names the unknown field', () => {
			expect(() => callApplySort(['nonexistent'])).toThrow(/nonexistent/);
		});
	});

	describe('regression — valid sorts continue to work', () => {
		it('accepts a known field ascending', () => {
			expect(() => callApplySort(['title'])).not.toThrow();
		});

		it('accepts a known field descending', () => {
			expect(() => callApplySort(['-title'])).not.toThrow();
		});

		it('accepts multiple known fields', () => {
			expect(() => callApplySort(['title', '-rank'])).not.toThrow();
		});
	});
});

describe('applyFilter — unknown field validation', () => {
	function callApplyFilter(filter: Record<string, any>) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		return applyFilter(knexInstance, makeRelationalSchema(), dbQuery, filter, 'notes', {});
	}

	describe('bug-exposing — unknown filter fields raise InvalidQueryException', () => {
		it('throws InvalidQueryException for an unknown top-level filter key', () => {
			expect(() => callApplyFilter({ nonexistent: { _eq: 'x' } })).toThrow(InvalidQueryException);
		});

		it('throws InvalidQueryException for an unknown key nested under a relation', () => {
			expect(() => callApplyFilter({ author: { nonexistent: { _eq: 'x' } } })).toThrow(InvalidQueryException);
		});

		it('error message names the unknown key', () => {
			expect(() => callApplyFilter({ nonexistent: { _eq: 'x' } })).toThrow(/nonexistent/);
		});
	});

	describe('regression — valid filters continue to apply', () => {
		it('accepts a known top-level field filter', () => {
			expect(() => callApplyFilter({ title: { _eq: 'hello' } })).not.toThrow();
		});

		it('accepts a known nested relational field filter', () => {
			expect(() => callApplyFilter({ author: { name: { _eq: 'Ada' } } })).not.toThrow();
		});
	});

	describe('a relational filter whose root does not resolve to a relation', () => {
		function makeSchemaWithAliases(): SchemaOverview {
			const schema = makeRelationalSchema() as any;

			schema.collections.notes.fields.details = { ...makeField('details'), type: 'alias', dbType: null };
			schema.collections.notes.fields.item = makeField('item');
			schema.collections.notes.fields.collection = makeField('collection');
			schema.collections.users.fields.notes = { ...makeField('notes'), type: 'alias', dbType: null };
			schema.relations[0].meta = { one_field: 'notes' };

			schema.relations.push({
				collection: 'notes',
				field: 'item',
				related_collection: null,
				schema: null,
				meta: { one_collection_field: 'collection', one_allowed_collections: ['users'] },
			});

			return schema as SchemaOverview;
		}

		function compile(filter: Record<string, any>, collection = 'notes') {
			const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
			const dbQuery = knexInstance.from(collection).select('*');
			return applyFilter(knexInstance, makeSchemaWithAliases(), dbQuery, filter, collection, {}).query.toSQL().sql;
		}

		function rejection(filter: Record<string, any>, collection = 'notes') {
			try {
				compile(filter, collection);
			} catch (error) {
				return error;
			}

			return undefined;
		}

		it('rejects a root key that is not a field, without naming the key or the collection', () => {
			const error = rejection({ organization: { name: { _eq: 'A' } } });

			expect(error).toBeInstanceOf(InvalidQueryException);
			expect((error as Error).message).toBe('Invalid relational filter');
		});

		it('rejects a root key that is a field but not a relation', () => {
			const error = rejection({ title: { name: { _eq: 'A' } } });

			expect(error).toBeInstanceOf(InvalidQueryException);
			expect((error as Error).message).toBe('Invalid relational filter');
		});

		it('rejects a filter on an alias field that has no relation', () => {
			const error = rejection({ details: { _eq: 'A' } });

			expect(error).toBeInstanceOf(InvalidQueryException);
			expect((error as Error).message).toBe('Invalid relational filter');
		});

		it('rejects the missing root inside _and, the shape stored permissions are merged into', () => {
			expect(() => compile({ _and: [{ organization: { name: { _eq: 'A' } } }] })).toThrow(InvalidQueryException);
		});

		it('rejects the missing root inside _or', () => {
			expect(() => compile({ _or: [{ title: { _eq: 'x' } }, { organization: { name: { _eq: 'A' } } }] })).toThrow(
				InvalidQueryException
			);
		});

		it('rejects the missing root inside a _some subquery', () => {
			expect(() => compile({ notes: { _some: { organization: { name: { _eq: 'A' } } } } }, 'users')).toThrow(
				InvalidQueryException
			);
		});

		it('still builds a join and a condition for a valid many-to-one filter', () => {
			const sql = compile({ _and: [{ author: { name: { _eq: 'Ada' } } }] });

			expect(sql).toContain('left join `users`');
			expect(sql).toMatch(/\.`name` = \?/);
		});

		it('still builds a subquery for a valid one-to-many _some filter', () => {
			const sql = compile({ notes: { _some: { title: { _eq: 'x' } } } }, 'users');

			expect(sql).toContain('in (select');
		});

		it('still resolves an implicit $FOLLOW relation', () => {
			const sql = compile({ '$FOLLOW(notes, author)': { _some: { title: { _eq: 'x' } } } }, 'users');

			expect(sql).toContain('in (select');
		});

		it('still resolves a many-to-any root with a collection scope', () => {
			const sql = compile({ 'item:users': { name: { _eq: 'Ada' } } });

			expect(sql).toContain('left join `users`');
		});
	});
});

describe('applyFilter case-insensitive starts and ends operators', () => {
	const OPERATORS = ['_istarts_with', '_nistarts_with', '_iends_with', '_niends_with'];

	function makeSchemaWithNotes(column?: { type: string; dbType: string | null }): SchemaOverview {
		const schema = makeRelationalSchema() as any;

		schema.collections.users.fields.notes = { ...makeField('notes'), type: 'alias', dbType: null };
		schema.relations[0].meta = { one_field: 'notes' };

		if (column) schema.collections.notes.fields.code = { ...makeField('code'), ...column };

		return schema as SchemaOverview;
	}

	function compile(
		filter: Record<string, any>,
		collection = 'notes',
		column?: { type: string; dbType: string | null }
	) {
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		const dbQuery = knexInstance.from(collection).select('*');
		return applyFilter(knexInstance, makeSchemaWithNotes(column), dbQuery, filter, collection, {}).query.toSQL();
	}

	function rejection(
		filter: Record<string, any>,
		collection = 'notes',
		column?: { type: string; dbType: string | null }
	) {
		try {
			compile(filter, collection, column);
		} catch (error) {
			return error;
		}

		return undefined;
	}

	it.each([
		['binary', 'blob'],
		['binary', 'mediumblob'],
		['binary', 'varbinary'],
		['string', 'interval'],
		['csv', 'ARRAY'],
		['string', null],
	])('rejects the operators on a %s field stored as %s', (type, dbType) => {
		for (const operator of OPERATORS) {
			const error = rejection({ code: { [operator]: 'abc' } }, 'notes', { type, dbType });

			expect(error, operator).toBeInstanceOf(InvalidQueryException);
			expect((error as Error).message).toBe(`The "${operator}" filter operator requires a text column`);
		}
	});

	it.each([
		['string', 'varchar(255)'],
		['string', 'character varying'],
		['string', 'CHAR'],
		['string', 'bpchar'],
		['text', 'text'],
		['text', 'longtext'],
		['csv', 'text'],
	])('accepts the operators on a %s field stored as %s', (type, dbType) => {
		for (const operator of OPERATORS) {
			expect(rejection({ code: { [operator]: 'abc' } }, 'notes', { type, dbType }), operator).toBeUndefined();
		}
	});

	it.each(OPERATORS)('rejects every operand of %s that is not a non-empty string', (operator) => {
		for (const operand of [null, 42, true, new Date(0), '', ['a']]) {
			const error = rejection({ title: { [operator]: operand } });

			expect(error, JSON.stringify(operand)).toBeInstanceOf(InvalidQueryException);
			expect((error as Error).message).toBe(`The filter value for "${operator}" has to be a non-empty string`);
		}
	});

	it.each(OPERATORS)('rejects an unusable %s operand inside _and, _some, and _none', (operator) => {
		const rule = { title: { [operator]: null } };
		const message = `The filter value for "${operator}" has to be a non-empty string`;

		for (const [filter, collection] of [
			[{ _and: [rule] }, 'notes'],
			[{ notes: { _some: rule } }, 'users'],
			[{ notes: { _none: rule } }, 'users'],
		] as const) {
			const error = rejection(filter, collection);

			expect(error, JSON.stringify(filter)).toBeInstanceOf(InvalidQueryException);
			expect((error as Error).message).toBe(message);
		}
	});

	const bytes = 'CAST(LOWER(`notes`.`title`) AS BLOB)';
	const prefix = `COALESCE(substr(${bytes}, 1, length(CAST(LOWER(?) AS BLOB))), ${bytes})`;
	const suffix = `COALESCE(substr(${bytes}, -length(CAST(LOWER(?) AS BLOB))), ${bytes})`;

	it.each([
		['_istarts_with', `${prefix} =`],
		['_nistarts_with', `${prefix} <>`],
		['_iends_with', `${suffix} =`],
		['_niends_with', `${suffix} <>`],
	])('compares a %s operand with the database lowercasing both sides', (operator, comparison) => {
		const { sql, bindings } = compile({ title: { [operator]: 'Team_A!50%' } });

		expect(sql).toContain(`${comparison} CAST(LOWER(?) AS BLOB)`);
		expect(bindings).toEqual(['Team_A!50%', 'Team_A!50%']);
	});
});

describe('applySort — nested relational sort validation', () => {
	function callApplySort(sort: string[]) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		return applySort(knexInstance, makeRelationalSchema(), dbQuery, { sort }, 'notes', {});
	}

	describe('bug-exposing — unknown nested sort targets raise InvalidQueryException', () => {
		it('throws InvalidQueryException for an unknown field on the related collection', () => {
			expect(() => callApplySort(['author.nonexistent'])).toThrow(InvalidQueryException);
		});

		it('error message names the unknown sort target', () => {
			expect(() => callApplySort(['author.nonexistent'])).toThrow(/nonexistent/);
		});
	});

	describe('regression — valid nested sorts continue to work', () => {
		it('accepts a known field on the related collection', () => {
			expect(() => callApplySort(['author.name'])).not.toThrow();
		});
	});
});

describe('applyQuery — explicit accountability required when search is present (GHSA-7wq3-jr35-275c follow-up)', () => {
	function callApplyQuery(query: Parameters<typeof applyQuery>[3], options?: Parameters<typeof applyQuery>[5]) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		return applyQuery(knexInstance, 'notes', dbQuery, query, makeSchema(), options);
	}

	describe('bug-exposing — missing accountability with a search throws', () => {
		function thrownBy(run: () => unknown): unknown {
			try {
				run();
			} catch (error) {
				return error;
			}

			return undefined;
		}

		function expectMissingAccountabilityError(error: unknown) {
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).constructor).toBe(Error);

			expect((error as Error).message).toBe(
				'applyQuery: query.search requires explicit accountability; pass null for trusted/system callers'
			);
		}

		it('throws when options is undefined and query.search is present', () => {
			expectMissingAccountabilityError(thrownBy(() => callApplyQuery({ search: 'foo' })));
		});

		it('throws when options is provided without an accountability key and query.search is present', () => {
			expectMissingAccountabilityError(thrownBy(() => callApplyQuery({ search: 'foo' }, {})));
		});

		it('reports the missing accountability as an internal error, not an invalid query', () => {
			const error = thrownBy(() => callApplyQuery({ search: 'foo' }));

			expect(error).toBeInstanceOf(Error);
			expect(error).not.toBeInstanceOf(InvalidQueryException);
		});
	});

	describe('regression — explicit context and non-search paths continue to work', () => {
		it('does not throw when accountability is explicit null (trusted/system caller)', () => {
			expect(() => callApplyQuery({ search: 'foo' }, { accountability: null })).not.toThrow();
		});

		it('does not throw when accountability is a real Accountability', () => {
			const accountability = makeAccountability({ permissions: [makePermission(['title'])] });
			expect(() => callApplyQuery({ search: 'foo' }, { accountability })).not.toThrow();
		});

		it('does not throw when there is no search and no options', () => {
			expect(() => callApplyQuery({})).not.toThrow();
		});

		it('does not throw on filter-only queries without accountability', () => {
			expect(() => callApplyQuery({ filter: { title: { _eq: 'x' } } })).not.toThrow();
		});
	});
});

describe('applyAggregate — concealed operand rejection (GHSA-38hg-ww64-rrwc follow-up)', () => {
	function callApplyQuery(aggregate: Aggregate) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		return applyQuery(knexInstance, 'notes', dbQuery, { aggregate }, makeSchema(), { accountability: null });
	}

	describe('bug-exposing — value-deriving aggregates on concealed operands raise InvalidQueryException', () => {
		it('throws on min over a concealed field', () => {
			expect(() => callApplyQuery({ min: ['secret_token'] })).toThrow(InvalidQueryException);
		});

		it('throws on max over a concealed field', () => {
			expect(() => callApplyQuery({ max: ['secret_token'] })).toThrow(InvalidQueryException);
		});

		it('throws on sum over a concealed field', () => {
			expect(() => callApplyQuery({ sum: ['secret_token'] })).toThrow(InvalidQueryException);
		});

		it('throws on sumDistinct over a concealed field', () => {
			expect(() => callApplyQuery({ sumDistinct: ['secret_token'] })).toThrow(InvalidQueryException);
		});

		it('throws on avg over a concealed field', () => {
			expect(() => callApplyQuery({ avg: ['secret_token'] })).toThrow(InvalidQueryException);
		});

		it('throws on avgDistinct over a concealed field', () => {
			expect(() => callApplyQuery({ avgDistinct: ['secret_token'] })).toThrow(InvalidQueryException);
		});

		it('error message names the operation and the concealed field', () => {
			expect(() => callApplyQuery({ min: ['secret_token'] })).toThrow(/min/);
			expect(() => callApplyQuery({ min: ['secret_token'] })).toThrow(/secret_token/);
		});
	});

	describe('regression — count-style aggregates on concealed operands continue to work', () => {
		it('accepts count over a concealed field', () => {
			expect(() => callApplyQuery({ count: ['secret_token'] })).not.toThrow();
		});

		it('accepts countDistinct over a concealed field', () => {
			expect(() => callApplyQuery({ countDistinct: ['secret_token'] })).not.toThrow();
		});

		it('accepts countAll (handled by applyAggregate but not in the Aggregate type)', () => {
			expect(() => callApplyQuery({ countAll: ['*'] } as unknown as Aggregate)).not.toThrow();
		});
	});

	describe('regression — value-deriving aggregates on non-concealed operands continue to work', () => {
		it('accepts min on title', () => {
			expect(() => callApplyQuery({ min: ['title'] })).not.toThrow();
		});

		it('accepts max on body', () => {
			expect(() => callApplyQuery({ max: ['body'] })).not.toThrow();
		});

		it('accepts sum on rank', () => {
			expect(() => callApplyQuery({ sum: ['rank'] })).not.toThrow();
		});
	});

	describe('regression — role-independence', () => {
		it('throws on concealed-field aggregate even when caller is admin', () => {
			const dbQuery = makeBuilder();
			const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });

			const adminAccountability: Accountability = {
				user: 'user-uuid',
				role: 'role-uuid',
				admin: true,
				app: true,
				ip: '127.0.0.1',
				permissions: [],
			};

			expect(() =>
				applyQuery(knexInstance, 'notes', dbQuery, { aggregate: { min: ['secret_token'] } }, makeSchema(), {
					accountability: adminAccountability,
				})
			).toThrow(InvalidQueryException);
		});
	});

	describe('regression — empty and absent aggregate queries', () => {
		it('does not throw when no aggregate is present', () => {
			const dbQuery = makeBuilder();
			const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });

			expect(() =>
				applyQuery(knexInstance, 'notes', dbQuery, {}, makeSchema(), { accountability: null })
			).not.toThrow();
		});

		it('does not throw on an empty aggregate object', () => {
			expect(() => callApplyQuery({})).not.toThrow();
		});

		it('does not throw on a value-deriving aggregate with an empty operand list', () => {
			expect(() => callApplyQuery({ min: [] })).not.toThrow();
		});
	});
});

describe('applySort — concealed operand rejection', () => {
	function callApplySort(sort: string[]) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		return applySort(knexInstance, makeSchema(), dbQuery, { sort }, 'notes', {});
	}

	describe('bug-exposing — concealed sort operand raises InvalidQueryException', () => {
		it('throws on plain concealed field', () => {
			expect(() => callApplySort(['secret_token'])).toThrow(InvalidQueryException);
		});

		it('throws on descending concealed field', () => {
			expect(() => callApplySort(['-secret_token'])).toThrow(InvalidQueryException);
		});

		it('throws on function-wrapped concealed field', () => {
			expect(() => callApplySort(['year(secret_token)'])).toThrow(InvalidQueryException);
		});

		it('error message names the concealed field', () => {
			expect(() => callApplySort(['secret_token'])).toThrow(/secret_token/);
		});
	});

	describe('regression — non-concealed sort continues to work', () => {
		it('accepts a non-concealed field', () => {
			expect(() => callApplySort(['title'])).not.toThrow();
		});

		it('accepts descending non-concealed field', () => {
			expect(() => callApplySort(['-title'])).not.toThrow();
		});

		it('does not raise the conceal error for function-wrapped non-concealed fields', () => {
			expect(() => callApplySort(['year(title)'])).not.toThrow(/concealed/);
		});
	});

	describe('bug-exposing — relational sort by a concealed field on the related collection is rejected', () => {
		function callRelationalSort(sort: string[]) {
			const dbQuery = knex.default({ client: 'sqlite3', useNullAsDefault: true }).from('notes').select('*');

			const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
			return applySort(knexInstance, makeRelationalSchema(), dbQuery, { sort }, 'notes', {});
		}

		it('throws InvalidQueryException for sort on a concealed field on the related collection', () => {
			expect(() => callRelationalSort(['author.tfa_secret'])).toThrow(InvalidQueryException);
		});

		it('error message names the concealed field', () => {
			expect(() => callRelationalSort(['author.tfa_secret'])).toThrow(/tfa_secret/);
		});

		it('accepts sort on a non-concealed field on the related collection (regression)', () => {
			expect(() => callRelationalSort(['author.name'])).not.toThrow(/concealed/);
		});
	});
});

describe('validateGroupOperands — concealed operand rejection', () => {
	describe('bug-exposing — concealed group operand raises InvalidQueryException', () => {
		it('throws on direct concealed field', () => {
			expect(() => validateGroupOperands(makeSchema(), 'notes', ['secret_token'])).toThrow(InvalidQueryException);
		});

		it('throws on function-wrapped concealed field', () => {
			expect(() => validateGroupOperands(makeSchema(), 'notes', ['year(secret_token)'])).toThrow(InvalidQueryException);
		});

		it('error message names the concealed field', () => {
			expect(() => validateGroupOperands(makeSchema(), 'notes', ['secret_token'])).toThrow(/secret_token/);
		});
	});

	describe('regression — non-concealed group continues to work', () => {
		it('accepts a non-concealed field', () => {
			expect(() => validateGroupOperands(makeSchema(), 'notes', ['title'])).not.toThrow();
		});

		it('accepts multiple non-concealed fields', () => {
			expect(() => validateGroupOperands(makeSchema(), 'notes', ['title', 'body'])).not.toThrow();
		});

		it('does not throw on empty group array', () => {
			expect(() => validateGroupOperands(makeSchema(), 'notes', [])).not.toThrow();
		});
	});
});

describe('applySort by aggregate results', () => {
	function makeOrdersSchema(extraFields: string[] = [], relationFields: string[] = []): SchemaOverview {
		const fields: Record<string, any> = {
			id: makeField('id', 'integer'),
			region: makeField('region'),
			amount: makeField('amount', 'integer'),
			pin: makeField('pin', 'integer', ['conceal']),
		};

		for (const name of [...extraFields, ...relationFields]) fields[name] = makeField(name);

		return {
			collections: {
				orders: {
					collection: 'orders',
					primary: 'id',
					singleton: false,
					sortField: null,
					note: null,
					accountability: null,
					fields,
				},
				people: {
					collection: 'people',
					primary: 'id',
					singleton: false,
					sortField: null,
					note: null,
					accountability: null,
					fields: { id: makeField('id', 'integer'), amount: makeField('amount', 'integer') },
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

	function compile(query: Query, schema = makeOrdersSchema()) {
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		const dbQuery = knexInstance.from('orders');

		applyQuery(knexInstance, 'orders', dbQuery, query, schema, { accountability: null });

		return dbQuery.toSQL().sql;
	}

	function orderBy(query: Query, schema = makeOrdersSchema()) {
		return compile(query, schema).split(' order by ')[1];
	}

	it.each([
		[['-count.id'], { count: ['id'] }, '`count->id` desc'],
		[['sum.amount'], { sum: ['amount'] }, '`sum->amount` asc'],
		[['-count'], { count: ['*'] }, '`count` desc'],
		[['count.*'], { count: ['*'] }, '`count` asc'],
		[['-countAll'], { countAll: ['*'] }, '`countAll` desc'],
		[['-count.id', 'region'], { count: ['id'] }, '`count->id` desc, `orders`.`region` asc'],
	])('orders %j by the result column', (sort, aggregate, expected) => {
		expect(orderBy({ sort, aggregate: aggregate as Aggregate, group: ['region'] })).toBe(expected);
	});

	it('keeps the default sort of a grouped read on a field named after an operation', async () => {
		const schema = makeOrdersSchema(['sum']);
		const ast = await getASTFromQuery('orders', { aggregate: { sum: ['amount'] }, group: ['sum'] }, schema);

		expect(ast.query.sort).toEqual(['sum']);
		expect(orderBy(ast.query, schema)).toBe('`orders`.`sum` asc');
	});

	it('keeps a single name that is a field on that field', () => {
		const schema = makeOrdersSchema(['count']);

		expect(orderBy({ sort: ['count'], aggregate: { count: ['*'] }, group: ['count'] }, schema)).toBe(
			'`orders`.`count` asc'
		);
	});

	it('keeps a path through a relation on the related field', () => {
		const schema = makeOrdersSchema([], ['sum']);
		const sql = compile({ sort: ['sum.amount'], aggregate: { sum: ['amount'] }, group: ['id'] }, schema);
		const alias = sql.match(/left join `people` as `(\w+)` on `orders`\.`sum` = `\1`\.`id`/)?.[1];

		expect(alias).toBeDefined();
		expect(sql.split(' order by ')[1]).toBe(`\`${alias}\`.\`amount\` asc`);
	});

	it.each([
		[['sum.price'], { sum: ['amount'] }],
		[['median.amount'], { median: ['amount'] }],
		[['countAll.id'], { countAll: ['id'] }],
	])('rejects %j when the query builds no such column', (sort, aggregate) => {
		expect(() => orderBy({ sort, aggregate: aggregate as Aggregate, group: ['region'] })).toThrow(
			InvalidQueryException
		);
	});

	it('rejects a sort by a value-derived aggregate of a concealed field', () => {
		expect(() => orderBy({ sort: ['-max.pin'], aggregate: { max: ['pin'] }, group: ['region'] })).toThrow(
			/concealed field "pin"/
		);
	});
});

describe('applyAggregate primary key countDistinct optimization', () => {
	function runAggregateQuery(schema: SchemaOverview, query: Query) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });

		applyQuery(knexInstance, 'notes', dbQuery, query, schema, { accountability: null });

		return dbQuery.toSQL().sql.toLowerCase();
	}

	it('emits a plain count for the primary key when the query adds no joins', () => {
		const sql = runAggregateQuery(makeSchema(), { aggregate: { countDistinct: ['id'] } });

		expect(sql).toContain('count(');
		expect(sql).not.toContain('count(distinct');
	});

	it('keeps countDistinct for the primary key when a relational filter adds a join', () => {
		const sql = runAggregateQuery(makeRelationalSchema(), {
			aggregate: { countDistinct: ['id'] },
			filter: { author: { name: { _eq: 'Rijk' } } },
		});

		expect(sql).toContain('count(distinct');
	});

	it('keeps countDistinct for the primary key when a relational sort adds a join', () => {
		const sql = runAggregateQuery(makeRelationalSchema(), {
			aggregate: { countDistinct: ['id'] },
			sort: ['author.name'],
		});

		expect(sql).toContain('count(distinct');
	});

	it('keeps countDistinct for non-primary-key fields without joins', () => {
		const sql = runAggregateQuery(makeSchema(), { aggregate: { countDistinct: ['title'] } });

		expect(sql).toContain('count(distinct');
	});

	it('still rejects value-deriving aggregates on concealed operands with a filter present', () => {
		expect(() =>
			runAggregateQuery(makeSchema(), { aggregate: { min: ['secret_token'] }, filter: { title: { _eq: 'x' } } })
		).toThrow(InvalidQueryException);
	});
});

describe('applyFilter flag operator null and empty semantics', () => {
	const FLAG_OPERATORS = [
		{ operator: '_null', affirmative: 'null', family: 'null' },
		{ operator: '_nnull', affirmative: 'notnull', family: 'null' },
		{ operator: '_empty', affirmative: 'null', family: 'empty' },
		{ operator: '_nempty', affirmative: 'notnull', family: 'empty' },
	] as const;

	const FLAG_VALUES = [true, '', null, false];

	function whereSql(operator: string, value: unknown) {
		const dbQuery = makeBuilder();
		const knexInstance = knex.default({ client: 'sqlite3', useNullAsDefault: true });
		applyFilter(knexInstance, makeSchema(), dbQuery, { title: { [operator]: value } }, 'notes', {});
		return dbQuery.toSQL().sql.toLowerCase();
	}

	function flip(affirmative: 'null' | 'notnull') {
		return affirmative === 'null' ? 'notnull' : 'null';
	}

	function valueLabel(value: unknown) {
		if (value === false) return 'false';
		if (value === '') return 'empty string';
		return String(value);
	}

	for (const { operator, affirmative, family } of FLAG_OPERATORS) {
		for (const value of FLAG_VALUES) {
			const direction = value === false ? flip(affirmative) : affirmative;

			it(`${operator} with ${valueLabel(value)} applies the ${direction} condition`, () => {
				const sql = whereSql(operator, value);

				if (direction === 'null') {
					expect(sql).toContain('is null');
					expect(sql).not.toContain('is not null');
				} else {
					expect(sql).toContain('is not null');
					expect(sql).not.toContain('is null');
				}

				if (family === 'empty') {
					expect(sql).toContain(direction === 'null' ? ' = ?' : ' != ?');
				}
			});
		}
	}
});
