import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, test } from 'vitest';
import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';
import { getCollectionFieldNames, getGroupConflict, getSentOperation } from './get-group-conflict';

describe('getSentOperation', () => {
	test('sends a row count as countAll and a field aggregate as its function', () => {
		expect(getSentOperation('count')).toBe('countAll');
		expect(getSentOperation('count', 'amount')).toBe('count');
		expect(getSentOperation('sum', 'amount')).toBe('sum');
		expect(getSentOperation(null)).toBeNull();
	});
});

describe('getGroupConflict', () => {
	test.each([
		['the first group is named group', ['group', 'region'], 'sum', 'amount', 'group-field-name'],
		['the second group is named group', ['period', 'group'], 'sum', 'amount', 'group-field-name'],
		['a group is named after the function', ['period', 'sum'], 'sum', 'amount', 'group-matches-operation'],
		['a group is named countAll for a row count', ['period', 'countAll'], 'count', null, 'group-matches-operation'],
		['a group is named count for a field count', ['count', 'region'], 'count', 'amount', 'group-matches-operation'],
	])('flags a grouped aggregate where %s', (_name, groups, aggregateFunction, aggregateField, conflict) => {
		expect(getGroupConflict({ groups, aggregateFunction, aggregateField })).toBe(conflict);
	});

	test.each([
		['a row count grouped by fields named count and period', ['count', 'period'], 'count', null],
		['a sum grouped by period and region', ['period', 'region'], 'sum', 'amount'],
		['a single group with no series', ['period', undefined], 'avg', 'amount'],
	])('allows %s', (_name, groups, aggregateFunction, aggregateField) => {
		expect(getGroupConflict({ groups, aggregateFunction, aggregateField })).toBeNull();
	});
});

describe('getCollectionFieldNames', () => {
	test('lists readable fields, the relational ones, and the ones with a column', () => {
		setActivePinia(createPinia());

		useFieldsStore().fields = [
			{ collection: 'orders', field: 'id', type: 'integer' },
			{ collection: 'orders', field: 'customer', type: 'uuid' },
			{ collection: 'orders', field: 'lines', type: 'alias' },
			{ collection: 'orders', field: 'divider', type: 'alias' },
			{ collection: 'customers', field: 'name', type: 'string' },
		] as any;

		useRelationsStore().relations = [
			{ collection: 'orders', field: 'customer', related_collection: 'customers' },
			{ collection: 'order_lines', field: 'order', related_collection: 'orders', meta: { one_field: 'lines' } },
		] as any;

		expect(getCollectionFieldNames('orders')).toEqual({
			fields: ['id', 'customer', 'lines', 'divider'],
			relations: ['customer', 'lines'],
			columns: ['id', 'customer'],
		});
	});
});
