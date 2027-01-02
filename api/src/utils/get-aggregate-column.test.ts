import type { Aggregate, SchemaOverview } from '@cairncms/types';
import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { applyAggregate } from './apply-query.js';
import { getAggregateColumn, getAggregateSortColumn } from './get-aggregate-column.js';

const FIELD_OPERATIONS = ['avg', 'avgDistinct', 'count', 'countDistinct', 'sum', 'sumDistinct', 'min', 'max'];

function field(name: string): any {
	return { field: name, type: 'string', special: [] };
}

function makeSchema(extraFields: string[] = [], relationFields: string[] = []): SchemaOverview {
	const fields = ['id', 'region', 'amount', ...extraFields, ...relationFields];

	return {
		collections: {
			orders: {
				collection: 'orders',
				primary: 'id',
				fields: Object.fromEntries(fields.map((name) => [name, field(name)])),
			},
			people: {
				collection: 'people',
				primary: 'id',
				fields: { id: field('id'), amount: field('amount') },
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

function compile(aggregate: Record<string, string[] | null>, hasJoins = false) {
	const dbQuery = knex.default({ client: 'sqlite3', useNullAsDefault: true }).from('notes');
	const schema = { collections: { notes: { primary: 'id', fields: {} } }, relations: [] } as unknown as SchemaOverview;

	applyAggregate(schema, dbQuery, aggregate as Aggregate, 'notes', hasJoins);

	return dbQuery.toSQL().sql;
}

describe('getAggregateColumn', () => {
	test.each(FIELD_OPERATIONS)('names %s of a field after the operation and the field', (operation) => {
		expect(getAggregateColumn(operation, 'amount')).toBe(`${operation}->amount`);
	});

	test.each(FIELD_OPERATIONS.filter((operation) => operation !== 'count'))(
		'keeps the column the builder names for %s of every field',
		(operation) => {
			expect(getAggregateColumn(operation, '*')).toBe(`${operation}->*`);
		}
	);

	test('names a row count after the operation', () => {
		expect(getAggregateColumn('count', '*')).toBe('count');
		expect(getAggregateColumn('countAll', '*')).toBe('countAll');
		expect(getAggregateColumn('countAll', 'id')).toBe('countAll');
	});

	test.each(['median', 'constructor', 'toString', ''])(
		'builds no column for the unknown operation "%s"',
		(operation) => {
			expect(getAggregateColumn(operation, 'amount')).toBeNull();
		}
	);
});

describe('applyAggregate', () => {
	test.each([
		[{ avg: ['rank'] }, 'select avg(`notes`.`rank`) as `avg->rank` from `notes`'],
		[{ avg: ['*'] }, 'select avg(`notes`.*) as `avg->*` from `notes`'],
		[{ avgDistinct: ['rank'] }, 'select avg(distinct `notes`.`rank`) as `avgDistinct->rank` from `notes`'],
		[{ avgDistinct: ['*'] }, 'select avg(distinct `notes`.*) as `avgDistinct->*` from `notes`'],
		[{ count: ['rank'] }, 'select count(`notes`.`rank`) as `count->rank` from `notes`'],
		[{ count: ['*'] }, 'select count(*) as `count` from `notes`'],
		[{ countDistinct: ['rank'] }, 'select count(distinct `notes`.`rank`) as `countDistinct->rank` from `notes`'],
		[{ countDistinct: ['*'] }, 'select count(distinct `notes`.*) as `countDistinct->*` from `notes`'],
		[{ sum: ['rank'] }, 'select sum(`notes`.`rank`) as `sum->rank` from `notes`'],
		[{ sum: ['*'] }, 'select sum(`notes`.*) as `sum->*` from `notes`'],
		[{ sumDistinct: ['rank'] }, 'select sum(distinct `notes`.`rank`) as `sumDistinct->rank` from `notes`'],
		[{ sumDistinct: ['*'] }, 'select sum(distinct `notes`.*) as `sumDistinct->*` from `notes`'],
		[{ min: ['rank'] }, 'select min(`notes`.`rank`) as `min->rank` from `notes`'],
		[{ min: ['*'] }, 'select min(`notes`.*) as `min->*` from `notes`'],
		[{ max: ['rank'] }, 'select max(`notes`.`rank`) as `max->rank` from `notes`'],
		[{ max: ['*'] }, 'select max(`notes`.*) as `max->*` from `notes`'],
		[{ countAll: ['*'] }, 'select count(*) as `countAll` from `notes`'],
		[{ countAll: ['id'] }, 'select count(*) as `countAll` from `notes`'],
		[{ countAll: ['*', 'id'] }, 'select count(*) as `countAll`, count(*) as `countAll` from `notes`'],
		[{ countDistinct: ['id'] }, 'select count(`notes`.`id`) as `countDistinct->id` from `notes`'],
		[{ median: ['rank'] }, 'select * from `notes`'],
		[{ sum: [] }, 'select * from `notes`'],
		[{ sum: null }, 'select * from `notes`'],
		[
			{ count: ['*', 'rank'], sum: ['rank'] },
			'select count(*) as `count`, count(`notes`.`rank`) as `count->rank`, sum(`notes`.`rank`) as `sum->rank` from `notes`',
		],
	])('compiles %j to the same SQL as before', (aggregate, sql) => {
		expect(compile(aggregate)).toBe(sql);
	});

	test('keeps the distinct count of the primary key when the query has joins', () => {
		expect(compile({ countDistinct: ['id'] }, true)).toBe(
			'select count(distinct `notes`.`id`) as `countDistinct->id` from `notes`'
		);
	});

	test.each([...FIELD_OPERATIONS, 'countAll'])('selects the column getAggregateColumn names for %s', (operation) => {
		for (const entry of ['rank', '*']) {
			expect(compile({ [operation]: [entry] })).toContain(`as \`${getAggregateColumn(operation, entry)}\``);
		}
	});
});

describe('getAggregateSortColumn', () => {
	const schema = makeSchema();

	test.each([
		['sum.amount', { sum: ['amount'] }, { column: 'sum->amount', field: 'amount' }],
		['count.id', { count: ['id'] }, { column: 'count->id', field: 'id' }],
		['countDistinct.region', { countDistinct: ['region'] }, { column: 'countDistinct->region', field: 'region' }],
		['avg.amount', { avg: ['region', 'amount'] }, { column: 'avg->amount', field: 'amount' }],
		['count', { count: ['*'] }, { column: 'count', field: null }],
		['count.*', { count: ['*'] }, { column: 'count', field: null }],
		['countAll', { countAll: ['*'] }, { column: 'countAll', field: null }],
		['countAll', { countAll: ['id'] }, { column: 'countAll', field: null }],
	])('matches %s to an aggregate the query builds', (operand, aggregate, expected) => {
		expect(getAggregateSortColumn(schema, 'orders', aggregate as Aggregate, operand)).toEqual(expected);
	});

	test.each([
		['sum', { sum: ['amount'] }],
		['sum.price', { sum: ['amount'] }],
		['min.amount', { max: ['amount'] }],
		['median.amount', { median: ['amount'] }],
		['countAll.id', { countAll: ['id'] }],
		['countAll', { countAll: [] }],
		['count', { count: ['id'] }],
		['count.*', { count: ['id'] }],
		['sum.*', { sum: ['*'] }],
		['countDistinct.*', { countDistinct: ['*'] }],
		['sum.amount.id', { sum: ['amount'] }],
		['sum.amount', { sum: null }],
		['sum.amount', { sum: 'amount' }],
		['region', { count: ['*'] }],
		['constructor.amount', { sum: ['amount'] }],
		['toString.amount', { sum: ['amount'] }],
		['hasOwnProperty.*', { count: ['*'] }],
	])('leaves %s to the field and relational sort', (operand, aggregate) => {
		expect(getAggregateSortColumn(schema, 'orders', aggregate as unknown as Aggregate, operand)).toBeNull();
	});

	test.each([undefined, null])('matches nothing without an aggregate (%s)', (aggregate) => {
		expect(getAggregateSortColumn(schema, 'orders', aggregate, 'count')).toBeNull();
	});

	test('keeps the field meaning of a single name that is a field', () => {
		const withFields = makeSchema(['count', 'countAll']);

		expect(getAggregateSortColumn(withFields, 'orders', { count: ['*'] }, 'count')).toBeNull();
		expect(getAggregateSortColumn(withFields, 'orders', { countAll: ['*'] } as Aggregate, 'countAll')).toBeNull();
	});

	test('keeps the relational meaning of a path through a relation', () => {
		const withRelation = makeSchema([], ['sum']);

		expect(getAggregateSortColumn(withRelation, 'orders', { sum: ['amount'] }, 'sum.amount')).toBeNull();
	});

	test('matches the row count even when a field or relation is named count', () => {
		expect(getAggregateSortColumn(makeSchema(['count']), 'orders', { count: ['*'] }, 'count.*')).toEqual({
			column: 'count',
			field: null,
		});

		expect(getAggregateSortColumn(makeSchema([], ['count']), 'orders', { count: ['*'] }, 'count.*')).toEqual({
			column: 'count',
			field: null,
		});
	});
});
