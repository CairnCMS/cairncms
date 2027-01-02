import { beforeEach, describe, expect, test } from 'vitest';

import { formatQuery, isSendableQuery, queryToGqlString } from '@/utils/query-to-gql-string';
import { useFieldsStore } from '@/stores/fields';

import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { Query } from '@cairncms/types';

const collectionName = 'users';
const primaryKeyField = 'id';
const key = 'query_abcde';

beforeEach(() => {
	setActivePinia(
		createTestingPinia({
			createSpy: () => (collection) => {
				return { collection, field: primaryKeyField };
			},
		})
	);
});

describe('Empty query returns the primary key', () => {
	test.each([true, false])(`System collection: %o`, (isSystemCollection) => {
		const query: Query = {};

		const collection = isSystemCollection ? `directus_${collectionName}` : collectionName;
		const formatted = formatQuery({ collection, key, query });

		expect(formatted).toStrictEqual({
			__aliasFor: collectionName,
			__args: query,
			[primaryKeyField]: true,
		});
	});
});

describe('Defined fields are requested', () => {
	test.each([true, false])(`System collection: %o`, (isSystemCollection) => {
		const query: Query = { fields: ['aaa', 'bbb', 'ccc'] };

		const collection = isSystemCollection ? `directus_${collectionName}` : collectionName;
		const formatted = formatQuery({ collection, key, query });

		expect(formatted).toStrictEqual({
			__aliasFor: collectionName,
			__args: {},
			aaa: true,
			bbb: true,
			ccc: true,
		});
	});
});

describe('Aggregation query without group', () => {
	test.each([true, false])(`System collection: %o`, (isSystemCollection) => {
		const query: Query = { aggregate: { count: ['aaa'], sum: ['bbb', 'ccc'] } };

		const collection = isSystemCollection ? `directus_${collectionName}` : collectionName;
		const formatted = formatQuery({ collection, key, query });

		expect(formatted).toStrictEqual({
			__aliasFor: `${collectionName}_aggregated`,
			__args: {},
			count: {
				aaa: true,
			},
			sum: {
				bbb: true,
				ccc: true,
			},
		});
	});
});

describe('Aggregation query with group', () => {
	test.each([true, false])(`System collection: %o`, (isSystemCollection) => {
		const query: Query = { aggregate: { count: ['aaa'], sum: ['bbb', 'ccc'] }, group: ['ddd', 'eee'] };

		const collection = isSystemCollection ? `directus_${collectionName}` : collectionName;
		const formatted = formatQuery({ collection, key, query });

		expect(formatted).toStrictEqual({
			__aliasFor: `${collectionName}_aggregated`,
			__args: {
				groupBy: ['ddd', 'eee'],
			},
			count: {
				aaa: true,
			},
			sum: {
				bbb: true,
				ccc: true,
			},
			group: true,
		});
	});
});

describe('Filter query without functions', () => {
	test.each([true, false])(`System collection: %o`, (isSystemCollection) => {
		const query: Query = { filter: { _and: [{ aaa: { _eq: '111' } }, { bbb: { ccc: { _eq: '222' } } }] } };

		const collection = isSystemCollection ? `directus_${collectionName}` : collectionName;
		const formatted = formatQuery({ collection, key, query });

		expect(formatted).toStrictEqual({
			__aliasFor: collectionName,
			__args: {
				filter: { _and: [{ aaa: { _eq: '111' } }, { bbb: { ccc: { _eq: '222' } } }] },
			},
			[primaryKeyField]: true,
		});
	});
});

describe('Filter query with functions', () => {
	test.each([true, false])(`System collection: %o`, (isSystemCollection) => {
		const query: Query = {
			filter: { _and: [{ 'count(aaa)': { _eq: '111' } }, { bbb: { 'sum(ccc)': { _eq: '222' } } }] },
		};

		const collection = isSystemCollection ? `directus_${collectionName}` : collectionName;
		const formatted = formatQuery({ collection, key, query });

		expect(formatted).toStrictEqual({
			__aliasFor: collectionName,
			__args: {
				filter: { _and: [{ aaa_func: { count: { _eq: '111' } } }, { bbb: { ccc_func: { sum: { _eq: '222' } } } }] },
			},
			[primaryKeyField]: true,
		});
	});
});

describe('Row counts', () => {
	test('sends a row count as the scalar countAll under the alias count', () => {
		const formatted = formatQuery({ collection: collectionName, key, query: { aggregate: { count: ['*'] } } });

		expect(formatted).toStrictEqual({
			__aliasFor: `${collectionName}_aggregated`,
			__args: {},
			count: { __aliasFor: 'countAll' },
		});
	});

	test('sends countAll unaliased beside field counts', () => {
		const formatted = formatQuery({ collection: collectionName, key, query: { aggregate: { count: ['*', 'id'] } } });

		expect(formatted['countAll']).toBe(true);
		expect(formatted['count']).toStrictEqual({ id: true });
	});

	test('sorts by the row count as countAll', () => {
		const formatted = formatQuery({
			collection: collectionName,
			key,
			query: { aggregate: { count: ['*'] }, group: ['region'], sort: ['-count.*', 'region'] },
		});

		expect(formatted['__args'].sort).toEqual(['-countAll', 'region']);
	});

	test.each(['countDistinct', 'sum', 'avg', 'min', 'max'])('skips a * entry for %s', (operation) => {
		const formatted = formatQuery({
			collection: collectionName,
			key,
			query: { aggregate: { [operation]: ['*', 'amount'] } },
		});

		expect(formatted[operation]).toStrictEqual({ amount: true });
	});

	test('keeps field counts as subfields', () => {
		const formatted = formatQuery({ collection: collectionName, key, query: { aggregate: { count: ['id'] } } });

		expect(formatted['count']).toStrictEqual({ id: true });
		expect(formatted['countAll']).toBeUndefined();
	});

	test('never writes a * selection', () => {
		const gql = queryToGqlString([
			{ collection: collectionName, key: 'query_00000000', query: { aggregate: { count: ['*'] } } },
			{ collection: collectionName, key: 'query_00000001', query: { aggregate: { countDistinct: ['*', 'id'] } } },
		])!;

		expect(gql).not.toContain('*');
		expect(gql).toContain('count: countAll');
	});
});

describe('Aggregate names from stored panel options', () => {
	const aggregateOf = (json: string) => ({ aggregate: JSON.parse(json) } as Query);

	test.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])(
		'never writes through the built-in object member %s',
		(operation) => {
			queryToGqlString({ collection: collectionName, key, query: aggregateOf(`{"${operation}": ["polluted"]}`) });

			expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
			expect((Object as unknown as Record<string, unknown>)['polluted']).toBeUndefined();
		}
	);

	test.each(['__proto__', 'constructor', '__args', '__aliasFor', 'median'])(
		'leaves out the operation %s',
		(operation) => {
			const query = aggregateOf(`{"${operation}": ["amount"], "sum": ["amount"]}`);

			expect(formatQuery({ collection: collectionName, key, query })).toEqual({
				__args: {},
				__aliasFor: `${collectionName}_aggregated`,
				sum: { amount: true },
			});
		}
	);

	test('has nothing to send when every operation is unsupported', () => {
		expect(isSendableQuery(aggregateOf('{"__proto__": ["amount"], "median": ["amount"]}'))).toBe(false);
	});

	test('sets a field named after a built-in object member as an ordinary selection', () => {
		const formatted = formatQuery({ collection: collectionName, key, query: aggregateOf('{"sum": ["__proto__"]}') });

		expect(Object.keys(formatted['sum'])).toEqual(['__proto__']);
		expect(Object.getPrototypeOf(formatted['sum'])).toBe(Object.prototype);
	});

	test('skips entries that are not field names', () => {
		const query = aggregateOf('{"sum": ["amount", 7, null, {"x": 1}]}');

		expect(formatQuery({ collection: collectionName, key, query })['sum']).toEqual({ amount: true });
	});
});

describe('Collections whose primary key the role cannot read', () => {
	beforeEach(() => {
		(useFieldsStore() as any).getPrimaryKeyFieldForCollection = () => null;
	});

	test('serializes an aggregate query without the primary key', () => {
		expect(() =>
			formatQuery({ collection: collectionName, key, query: { aggregate: { sum: ['amount'] }, group: ['region'] } })
		).not.toThrow();
	});

	test('selects only the requested fields of an item query', () => {
		const formatted = formatQuery({ collection: collectionName, key, query: { fields: ['title'] } });

		expect(formatted).toStrictEqual({ __aliasFor: collectionName, __args: {}, title: true });
	});
});

describe('isSendableQuery', () => {
	test.each<[string, Query]>([
		['an item query', { fields: ['id'] }],
		['a row count', { aggregate: { count: ['*'] } }],
		['countAll', { aggregate: { countAll: ['*'] } } as Query],
		['a field aggregate', { aggregate: { sum: ['amount'] } }],
	])('sends %s', (_name, query) => {
		expect(isSendableQuery(query)).toBe(true);
	});

	test.each<[string, Query]>([
		['only countDistinct of *', { aggregate: { countDistinct: ['*'] } }],
		['only sum of *', { aggregate: { sum: ['*'] } }],
		['empty entry lists', { aggregate: { sum: [] } }],
	])('does not send %s', (_name, query) => {
		expect(isSendableQuery(query)).toBe(false);
	});
});
