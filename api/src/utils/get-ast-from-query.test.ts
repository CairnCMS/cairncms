import type { Accountability, Permission, Query, SchemaOverview } from '@cairncms/types';
import { describe, expect, it, vi } from 'vitest';
import type { AST, FieldNode, FunctionFieldNode, M2ONode, NestedCollectionNode } from '../types/index.js';
import getASTFromQuery from './get-ast-from-query.js';

vi.mock('../database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('sqlite'),
}));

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

function makeSchema(sortField: string | null = null): SchemaOverview {
	return {
		collections: {
			employees: {
				collection: 'employees',
				primary: 'id',
				singleton: false,
				sortField,
				note: null,
				accountability: null,
				fields: {
					id: makeField('id', 'uuid'),
					name: makeField('name'),
					salary: makeField('salary'),
				},
			},
		},
		relations: [],
	} as unknown as SchemaOverview;
}

function makePermission(fields: string[] | null): Permission {
	return {
		id: 1,
		role: 'role-uuid',
		collection: 'employees',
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
		permissions: [makePermission(['id', 'name'])],
		...overrides,
	};
}

describe('getASTFromQuery — default sort normalization for unread schema sortField', () => {
	describe('bug-exposing — implicit default sort silently falls back when sort field is unread', () => {
		it('falls back to primary key when caller cannot read the schema sortField', async () => {
			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'] }, makeSchema('salary'), {
				accountability: makeAccountability({ permissions: [makePermission(['id', 'name'])] }),
			});

			expect(ast.query.sort).toEqual(['id']);
		});
	});

	describe('regression — admin and wildcard preserve the schema sortField default', () => {
		it('admin caller uses the schema sortField default', async () => {
			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'] }, makeSchema('salary'), {
				accountability: makeAccountability({ admin: true }),
			});

			expect(ast.query.sort).toEqual(['salary']);
		});

		it('wildcard fields permission uses the schema sortField default', async () => {
			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'] }, makeSchema('salary'), {
				accountability: makeAccountability({ permissions: [makePermission(['*'])] }),
			});

			expect(ast.query.sort).toEqual(['salary']);
		});

		it('caller with read on the sortField uses it as default', async () => {
			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'] }, makeSchema('name'), {
				accountability: makeAccountability({ permissions: [makePermission(['id', 'name'])] }),
			});

			expect(ast.query.sort).toEqual(['name']);
		});

		it('no schema sortField configured: defaults to primary key', async () => {
			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'] }, makeSchema(null), {
				accountability: makeAccountability(),
			});

			expect(ast.query.sort).toEqual(['id']);
		});
	});

	describe('regression — explicit sort is preserved as-is', () => {
		it('explicit user sort is kept regardless of permissions', async () => {
			const ast = await getASTFromQuery(
				'employees',
				{ fields: ['id', 'name'], sort: ['salary'] },
				makeSchema('salary'),
				{ accountability: makeAccountability({ permissions: [makePermission(['id', 'name'])] }) }
			);

			expect(ast.query.sort).toEqual(['salary']);
		});
	});

	describe('regression — group-derived default sort is not normalized here', () => {
		it('first group column becomes the default sort even when caller cannot read it', async () => {
			const ast = await getASTFromQuery('employees', { fields: ['id', 'name'], group: ['salary'] }, makeSchema(null), {
				accountability: makeAccountability({ permissions: [makePermission(['id', 'name'])] }),
			});

			expect(ast.query.sort).toEqual(['salary']);
		});
	});
});

function makeCollection(collection: string, fields: Record<string, any>): any {
	return {
		collection,
		primary: 'id',
		singleton: false,
		sortField: null,
		note: null,
		accountability: null,
		fields: { id: makeField('id', 'uuid'), ...fields },
	};
}

function makeAlias(name: string): any {
	return { ...makeField(name), type: 'alias', alias: true, special: ['o2m'] };
}

function makeStrictSchema(allowedCollections: string[] = ['orgs']): SchemaOverview {
	return {
		collections: {
			directus_users: makeCollection('directus_users', {
				email: makeField('email'),
				birthday: { ...makeField('birthday'), type: 'date' },
				org: makeField('org', 'uuid'),
				role: makeField('role', 'uuid'),
				favorite: makeField('favorite'),
				favorite_collection: makeField('favorite_collection'),
				memberships: makeAlias('memberships'),
			}),
			directus_roles: makeCollection('directus_roles', { name: makeField('name') }),
			orgs: makeCollection('orgs', { name: makeField('name'), blocked_tenant: makeField('blocked_tenant') }),
			teams: makeCollection('teams', { name: makeField('name') }),
			memberships: makeCollection('memberships', {
				user: makeField('user', 'uuid'),
				blocked_tenant: makeField('blocked_tenant'),
			}),
		},
		relations: [
			{ collection: 'directus_users', field: 'org', related_collection: 'orgs', schema: null, meta: null },
			{ collection: 'directus_users', field: 'role', related_collection: 'directus_roles', schema: null, meta: null },
			{
				collection: 'memberships',
				field: 'user',
				related_collection: 'directus_users',
				schema: null,
				meta: { one_field: 'memberships' },
			},
			{
				collection: 'directus_users',
				field: 'favorite',
				related_collection: null,
				schema: null,
				meta: { one_collection_field: 'favorite_collection', one_allowed_collections: allowedCollections },
			},
		],
	} as unknown as SchemaOverview;
}

describe('getASTFromQuery strict mode', () => {
	it.each([
		'email',
		'year(birthday)',
		'org.blocked_tenant',
		'role.name',
		'memberships.blocked_tenant',
		'favorite:orgs.blocked_tenant',
		'favorite.blocked_tenant',
	])('accepts the resolvable path %s', async (path) => {
		await expect(
			getASTFromQuery('directus_users', { fields: [path] }, makeStrictSchema(), { strict: true })
		).resolves.toBeDefined();
	});

	it.each([
		['a missing plain field', 'tenant'],
		['a function over a missing column', 'year(missing)'],
		['a missing relation', 'team.name'],
		['a plain field used as a relation', 'email.domain'],
		['a missing field behind a relation', 'org.missing'],
		['a missing relation below the root', 'org.parent.name'],
		['a missing field behind a reverse alias', 'memberships.missing'],
		['a many-to-any scope that is not allowed', 'favorite:teams.name'],
		['a missing path behind a many-to-any scope', 'favorite:orgs.missing.deep'],
	])('rejects %s', async (_case, path) => {
		await expect(
			getASTFromQuery('directus_users', { fields: [path] }, makeStrictSchema(), { strict: true })
		).rejects.toThrow('Invalid field path');
	});

	it('rejects an unscoped many-to-any path that one allowed collection cannot resolve', async () => {
		await expect(
			getASTFromQuery('directus_users', { fields: ['favorite.blocked_tenant'] }, makeStrictSchema(['orgs', 'teams']), {
				strict: true,
			})
		).rejects.toThrow('Invalid field path');
	});

	it('rejects a many-to-any path with no allowed collections', async () => {
		await expect(
			getASTFromQuery('directus_users', { fields: ['favorite.name'] }, makeStrictSchema([]), { strict: true })
		).rejects.toThrow('Invalid field path');
	});

	it('rejects a relation whose target collection is not in the schema', async () => {
		const schema = makeStrictSchema();
		delete (schema.collections as Record<string, unknown>)['orgs'];

		await expect(
			getASTFromQuery('directus_users', { fields: ['org.blocked_tenant'] }, schema, { strict: true })
		).rejects.toThrow('Invalid field path');
	});

	it('leaves unresolvable paths out without throwing when not strict', async () => {
		const ast = await getASTFromQuery(
			'directus_users',
			{ fields: ['email', 'team.name', 'org.missing'] },
			makeStrictSchema()
		);

		expect(ast.children.map((child) => child.fieldKey)).toEqual(['email', 'org']);
	});

	it('keeps a function-shaped key that encloses nothing as a plain field when not strict', async () => {
		const malformed = ')' + '('.repeat(20_000);

		const ast = await getASTFromQuery('directus_users', { fields: [malformed] }, makeStrictSchema());

		expect(ast.children).toEqual([{ type: 'field', name: malformed, fieldKey: malformed }]);
	});

	it('rejects a function-shaped key that encloses nothing when strict', async () => {
		await expect(
			getASTFromQuery('directus_users', { fields: ['year)(birthday'] }, makeStrictSchema(), { strict: true })
		).rejects.toThrow('Invalid field path');
	});
});

function makeAliasSchema(): SchemaOverview {
	return {
		collections: {
			directus_users: makeCollection('directus_users', {
				label: makeField('label'),
				token: makeField('token'),
				secret: makeField('secret'),
				org: makeField('org', 'uuid'),
				team: makeField('team', 'uuid'),
				favorite: makeField('favorite'),
				favorite_collection: makeField('favorite_collection'),
			}),
			orgs: makeCollection('orgs', { name: makeField('name'), secret: makeField('secret') }),
			teams: makeCollection('teams', { name: makeField('name'), secret: makeField('secret') }),
		},
		relations: [
			{ collection: 'directus_users', field: 'org', related_collection: 'orgs', schema: null, meta: null },
			{ collection: 'directus_users', field: 'team', related_collection: 'teams', schema: null, meta: null },
			{
				collection: 'directus_users',
				field: 'favorite',
				related_collection: null,
				schema: null,
				meta: { one_collection_field: 'favorite_collection', one_allowed_collections: ['orgs', 'teams'] },
			},
		],
	} as unknown as SchemaOverview;
}

/** `_alias` is accepted in `deep` at runtime but absent from the deep query type. */
const deepWith = (deep: Record<string, unknown>) => deep as NonNullable<Query['deep']>;

const relationNamed = (ast: AST, fieldKey: string) =>
	ast.children.find((child) => child.fieldKey === fieldKey) as M2ONode;

const resolved = (children: (NestedCollectionNode | FieldNode | FunctionFieldNode)[]) =>
	children.map((child) => [child.fieldKey, child.type === 'a2o' ? child.names : child.name]);

describe('getASTFromQuery aliases at each level', () => {
	it('keeps the root alias map after parsing a relation with its own aliases', async () => {
		const ast = await getASTFromQuery(
			'directus_users',
			{ fields: ['t', 'org.n'], alias: { t: 'token' }, deep: deepWith({ org: { _alias: { n: 'name' } } }) },
			makeAliasSchema()
		);

		expect(ast.query.alias).toEqual({ t: 'token' });
		expect(ast.children.find((child) => child.fieldKey === 't')).toMatchObject({ type: 'field', name: 'token' });

		const org = relationNamed(ast, 'org');

		expect(org.query.alias).toEqual({ n: 'name' });
		expect(resolved(org.children)).toEqual([['n', 'name']]);
	});

	it.each([
		['org first', ['org.name', 'team.name']],
		['team first', ['team.name', 'org.name']],
	])('resolves each sibling relation through its own aliases, %s', async (_order, fields) => {
		const ast = await getASTFromQuery(
			'directus_users',
			{ fields, deep: deepWith({ org: { _alias: { name: 'secret' } } }) },
			makeAliasSchema()
		);

		expect(resolved(relationNamed(ast, 'org').children)).toEqual([['name', 'secret']]);
		expect(resolved(relationNamed(ast, 'team').children)).toEqual([['name', 'name']]);
	});

	it('resolves a nested level without aliases of its own as written', async () => {
		const ast = await getASTFromQuery(
			'directus_users',
			{ fields: ['name', 'org.name'], alias: { name: 'label' } },
			makeAliasSchema()
		);

		expect(ast.children.find((child) => child.fieldKey === 'name')).toMatchObject({ type: 'field', name: 'label' });
		expect(resolved(relationNamed(ast, 'org').children)).toEqual([['name', 'name']]);
	});

	it('keeps a field named after an object built-in when an unrelated alias is present', async () => {
		const schema = makeAliasSchema();
		schema.collections['directus_users']!.fields['toString'] = makeField('toString');
		schema.collections['orgs']!.fields['toString'] = makeField('toString');

		const ast = await getASTFromQuery(
			'directus_users',
			{
				fields: ['toString', 't', 'org.toString'],
				alias: { t: 'token' },
				deep: deepWith({ org: { _alias: { n: 'name' } } }),
			},
			schema
		);

		expect(ast.children.find((child) => child.fieldKey === 'toString')).toMatchObject({
			type: 'field',
			name: 'toString',
		});

		expect(resolved(relationNamed(ast, 'org').children)).toEqual([['toString', 'toString']]);
	});

	it('parses each collection of a many-to-any relation with its own aliases', async () => {
		const ast = await getASTFromQuery(
			'directus_users',
			{
				fields: ['favorite:orgs.n', 'favorite:teams.n'],
				deep: deepWith({
					'favorite:orgs': { _alias: { n: 'name' } },
					'favorite:teams': { _alias: { n: 'secret' } },
				}),
			},
			makeAliasSchema()
		);

		const favorite = ast.children.find((child) => child.fieldKey === 'favorite');

		expect(favorite?.type).toBe('a2o');
		if (favorite?.type !== 'a2o') return;

		expect(resolved(favorite.children['orgs']!)).toEqual([['n', 'name']]);
		expect(resolved(favorite.children['teams']!)).toEqual([['n', 'secret']]);
		expect(favorite.query['orgs']?.alias).toEqual({ n: 'name' });
		expect(favorite.query['teams']?.alias).toEqual({ n: 'secret' });
	});

	it('adds only the level own aliases when expanding a wildcard', async () => {
		const ast = await getASTFromQuery(
			'directus_users',
			{
				fields: ['s', 'org.*', 'team.*'],
				alias: { s: 'secret' },
				deep: deepWith({ team: { _alias: { k: 'name' } } }),
			},
			makeAliasSchema()
		);

		expect(resolved(relationNamed(ast, 'org').children)).toEqual([
			['id', 'id'],
			['name', 'name'],
			['secret', 'secret'],
		]);

		expect(resolved(relationNamed(ast, 'team').children)).toEqual([
			['id', 'id'],
			['name', 'name'],
			['secret', 'secret'],
			['k', 'name'],
		]);
	});
});
