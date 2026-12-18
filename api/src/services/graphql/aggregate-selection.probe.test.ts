import type { Query } from '@cairncms/types';
import { parse } from 'graphql';
import type { Knex } from 'knex';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const distPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../dist/services/graphql/index.js');
const describeIfBuilt = existsSync(distPath) ? describe : describe.skip;

function integerField(name: string): Record<string, unknown> {
	return {
		field: name,
		defaultValue: null,
		nullable: true,
		generated: false,
		type: 'integer',
		dbType: null,
		precision: null,
		scale: null,
		special: [],
		note: null,
		validation: null,
		alias: false,
	};
}

const schema = {
	collections: {
		articles: {
			collection: 'articles',
			primary: 'id',
			singleton: false,
			sortField: null,
			note: null,
			accountability: null,
			fields: { id: integerField('id'), tally: integerField('tally') },
		},
	},
	relations: [],
};

const articles = [
	{ id: 1, tally: 23 },
	{ id: 2, tally: 31 },
];

const totals: Record<string, Record<string, number>> = { count: { id: 2, tally: 2 }, max: { id: 2, tally: 31 } };

/**
 * Answer the way the SQL builder does. Each operand yields a value, `countAll` counts rows only for the `*` operand,
 * and a query without any aggregate expression reads the item rows.
 */
function readResult(aggregate: Query['aggregate']): Record<string, unknown>[] {
	const row: Record<string, unknown> = {};

	for (const [operation, fields] of Object.entries(aggregate ?? {})) {
		if (operation === 'countAll') {
			if (fields.includes('*')) row['countAll'] = articles.length;
		} else if (fields.length > 0) {
			row[operation] = Object.fromEntries(fields.map((name) => [name, totals[operation]?.[name]]));
		}
	}

	return Object.keys(row).length > 0 ? [row] : articles;
}

const accountability = { user: 'admin-id', role: 'admin-role-id', admin: true, app: true, ip: '127.0.0.1' };
const knex = {} as Knex;

describeIfBuilt('GraphQL aggregate selection (production-realm dist probe)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	async function run(source: string, variables: Record<string, unknown> = {}) {
		const { GraphQLService } = require(distPath);
		const prototype: { read: (collection: string, query: Query) => Promise<unknown> } = GraphQLService.prototype;

		const read = vi
			.spyOn(prototype, 'read')
			.mockImplementation(async (_collection, query) => readResult(query.aggregate));

		const service = new GraphQLService({ accountability, knex, schema, scope: 'items' });

		const result = await service.execute({
			query: null,
			variables,
			operationName: null,
			document: parse(source),
			contextValue: {},
		});

		return { result, aggregates: read.mock.calls.map(([, query]) => query.aggregate) };
	}

	it('reads a count requested inside a fragment alongside one requested directly', async () => {
		const { result, aggregates } = await run(`{
			articles_aggregated {
				count { ... { id } }
				... on articles_aggregated { count { tally } }
			}
		}`);

		expect(result.errors).toBeUndefined();
		expect(aggregates).toEqual([{ count: ['id', 'tally'] }]);
		expect(result.data).toEqual({ articles_aggregated: [{ count: { id: 2, tally: 2 } }] });
	});

	it('reads every occurrence of a repeated aggregate field', async () => {
		const { result, aggregates } = await run(`{
			articles_aggregated { count { ... { id } } }
			articles_aggregated { count { tally } }
		}`);

		expect(result.errors).toBeUndefined();
		expect(aggregates).toEqual([{ count: ['id', 'tally'] }]);
		expect(result.data).toEqual({ articles_aggregated: [{ count: { id: 2, tally: 2 } }] });
	});

	it.each([
		['a flat selection', '{ articles_aggregated { count { id tally } } }', {}, { count: ['id', 'tally'] }],
		[
			'an operation inside a fragment',
			'{ articles_aggregated { count { id } ... on articles_aggregated { max { tally } } } }',
			{},
			{ count: ['id'], max: ['tally'] },
		],
		[
			'named fragments at both levels',
			'{ articles_aggregated { ...Totals } } fragment Totals on articles_aggregated { count { ...Ids } } fragment Ids on articles_aggregated_count { id }',
			{},
			{ count: ['id'] },
		],
		[
			'skipped and included selections',
			'query ($all: Boolean!) { articles_aggregated { count { id tally @include(if: $all) } max @skip(if: true) { tally } } }',
			{ all: false },
			{ count: ['id'] },
		],
		[
			'a skipped fragment spread',
			'{ articles_aggregated { count { id ...Tally @skip(if: true) } } } fragment Tally on articles_aggregated_count { tally }',
			{},
			{ count: ['id'] },
		],
		[
			'metadata, repeated fields, and a scalar operation',
			'{ articles_aggregated { __typename countAll count { __typename id id } count { id } } }',
			{},
			{ countAll: ['*'], count: ['id'] },
		],
	])('builds the aggregate query from %s', async (_name, source, variables, expected) => {
		const { result, aggregates } = await run(source, variables);

		expect(result.errors).toBeUndefined();
		expect(aggregates).toEqual([expected]);
	});

	it('keeps separately aliased aggregate fields separate', async () => {
		const { result, aggregates } = await run(`{
			ids: articles_aggregated { count { id } }
			tallies: articles_aggregated { max { tally } }
		}`);

		expect(result.errors).toBeUndefined();
		expect(aggregates).toEqual([{ count: ['id'] }, { max: ['tally'] }]);
		expect(result.data).toEqual({ ids: [{ count: { id: 2 } }], tallies: [{ max: { tally: 31 } }] });
	});

	it.each([
		[
			'a count whose operands a directive excludes',
			'query ($detail: Boolean!) { articles_aggregated { count { __typename id @include(if: $detail) } } }',
			{ count: [], countAll: ['*'] },
			{ count: null },
		],
		[
			'countAll beside a count whose operands a directive excludes',
			'query ($detail: Boolean!) { articles_aggregated { countAll count { id @include(if: $detail) } } }',
			{ countAll: ['*'], count: [] },
			{ countAll: 2, count: null },
		],
		['countAll alone', '{ articles_aggregated { countAll } }', { countAll: ['*'] }, { countAll: 2 }],
		[
			'countAll beside a counted field',
			'{ articles_aggregated { countAll count { tally } } }',
			{ countAll: ['*'], count: ['tally'] },
			{ countAll: 2, count: { tally: 2 } },
		],
	])('returns one aggregate row for %s', async (_name, source, expected, row) => {
		const { result, aggregates } = await run(source, { detail: false });

		expect(result.errors).toBeUndefined();
		expect(aggregates).toEqual([expected]);
		expect(result.data).toEqual({ articles_aggregated: [row] });
	});
});
