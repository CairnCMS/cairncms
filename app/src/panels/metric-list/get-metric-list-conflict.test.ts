import { describe, expect, test } from 'vitest';
import { getMetricListConflict, getSentOperation } from './get-metric-list-conflict';

const FIELDS = ['id', 'region', 'amount', 'count', 'sum'];

describe('getSentOperation', () => {
	test('sends a row count as countAll', () => {
		expect(getSentOperation({ aggregateFunction: 'count' })).toBe('countAll');
	});

	test('sends a field aggregate as its function', () => {
		expect(getSentOperation({ aggregateFunction: 'sum', aggregateField: 'amount' })).toBe('sum');
	});

	test('sends nothing without a function', () => {
		expect(getSentOperation({})).toBeNull();
	});
});

describe('getMetricListConflict', () => {
	test.each([
		['a grouping field named group', { groupByField: 'group', aggregateFunction: 'count' }, 'group-field-name'],
		[
			'a grouping field named after the function',
			{ groupByField: 'sum', aggregateFunction: 'sum', aggregateField: 'amount' },
			'group-matches-operation',
		],
		[
			'a grouping field named countAll with a row count',
			{ groupByField: 'countAll', aggregateFunction: 'count' },
			'group-matches-operation',
		],
		[
			'a field count grouped by a field named count',
			{ groupByField: 'count', aggregateFunction: 'count', aggregateField: 'amount' },
			'group-matches-operation',
		],
	])('flags %s', (_name, options, conflict) => {
		expect(getMetricListConflict(options, FIELDS, [])).toBe(conflict);
	});

	test('flags a row count on a collection with a countAll field', () => {
		expect(
			getMetricListConflict({ groupByField: 'region', aggregateFunction: 'count' }, [...FIELDS, 'countAll'], [])
		).toBe('row-count-field');
	});

	test('flags a function named after a relation of the collection', () => {
		expect(
			getMetricListConflict({ groupByField: 'region', aggregateFunction: 'sum', aggregateField: 'amount' }, FIELDS, [
				'sum',
			])
		).toBe('relation-function');
	});

	test.each([
		['a row count grouped by a field named count', { groupByField: 'count', aggregateFunction: 'count' }],
		['a sum grouped by region', { groupByField: 'region', aggregateFunction: 'sum', aggregateField: 'amount' }],
		['a row count grouped by region', { groupByField: 'region', aggregateFunction: 'count' }],
	])('allows %s', (_name, options) => {
		expect(getMetricListConflict(options, FIELDS, [])).toBeNull();
	});
});
