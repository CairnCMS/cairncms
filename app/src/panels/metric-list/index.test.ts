import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';
import { useServerStore } from '@/stores/server';
import metricList from './index';

beforeEach(() => {
	setActivePinia(createPinia());

	useCollectionsStore().collections = [
		{ collection: 'orders', meta: { singleton: false } },
		{ collection: 'settings', meta: { singleton: true } },
	] as any;

	useFieldsStore().fields = ['id', 'region', 'amount', 'customer', 'group'].map((field) => ({
		collection: 'orders',
		field,
		type: field === 'amount' ? 'integer' : 'string',
	})) as any;

	useRelationsStore().relations = [{ collection: 'orders', field: 'customer', related_collection: 'customers' }] as any;
});

const query = (options: Record<string, unknown>) => metricList.query!(options as any);

describe('metric list query', () => {
	it.each([
		['descending', 'desc', '-sum.amount'],
		['ascending', 'asc', 'sum.amount'],
	])('sorts a field aggregate %s', (_name, sortDirection, sort) => {
		expect(
			query({
				collection: 'orders',
				groupByField: 'region',
				aggregateFunction: 'sum',
				aggregateField: 'amount',
				sortDirection,
			})
		).toEqual({
			collection: 'orders',
			query: { sort: [sort], limit: 5, aggregate: { sum: ['amount'] }, group: ['region'] },
		});
	});

	it.each([
		['descending', undefined, '-count.*'],
		['ascending', 'asc', 'count.*'],
	])('sorts a row count %s by count.*', (_name, sortDirection, sort) => {
		expect(
			query({ collection: 'orders', groupByField: 'region', aggregateFunction: 'count', sortDirection })
		).toMatchObject({
			query: { sort: [sort], aggregate: { count: ['*'] } },
		});
	});

	it('keeps a chosen limit and filter', () => {
		expect(
			query({
				collection: 'orders',
				groupByField: 'region',
				aggregateFunction: 'count',
				limit: 3,
				filter: { id: { _gt: 1 } },
			})
		).toMatchObject({ query: { limit: 3, filter: { id: { _gt: 1 } } } });
	});

	it.each([
		['no collection', { groupByField: 'region', aggregateFunction: 'count' }],
		['no grouping field', { collection: 'orders', aggregateFunction: 'count' }],
		['no function', { collection: 'orders', groupByField: 'region' }],
		['Sum without a field', { collection: 'orders', groupByField: 'region', aggregateFunction: 'sum' }],
		[
			'Count Distinct without a field',
			{ collection: 'orders', groupByField: 'region', aggregateFunction: 'countDistinct' },
		],
		['a singleton', { collection: 'settings', groupByField: 'region', aggregateFunction: 'count' }],
		['an unknown collection', { collection: 'missing', groupByField: 'region', aggregateFunction: 'count' }],
	])('requests nothing for %s', (_name, options) => {
		expect(query(options)).toEqual([]);
	});

	it.each([
		['a grouping field named group', { groupByField: 'group', aggregateFunction: 'count' }],
		[
			'a function named after a relation',
			{ groupByField: 'region', aggregateFunction: 'customer', aggregateField: 'amount' },
		],
	])('requests nothing for %s', (_name, options) => {
		expect(query({ collection: 'orders', ...options })).toEqual([]);
	});

	it('requests nothing when the viewer cannot read the grouping field', () => {
		expect(query({ collection: 'orders', groupByField: 'secret', aggregateFunction: 'count' })).toEqual([]);
	});

	it.each([-5, 0, 2.5, '7', null])('falls back to the default limit for a limit of %j', (limit) => {
		expect(query({ collection: 'orders', groupByField: 'region', aggregateFunction: 'count', limit })).toMatchObject({
			query: { limit: 5 },
		});
	});

	it.each([
		['the default limit', undefined, 3, 3],
		['a smaller chosen limit', 2, 3, 2],
		['no maximum', 8, -1, 8],
	])("keeps %s within the server's query limit", (_name, limit, max, expected) => {
		useServerStore().info.queryLimit = { default: 100, max };

		expect(query({ collection: 'orders', groupByField: 'region', aggregateFunction: 'count', limit })).toMatchObject({
			query: { limit: expected },
		});
	});
});

describe('metric list options', () => {
	function fieldsFor(options: Record<string, unknown>) {
		return typeof metricList.options === 'function' ? metricList.options({ options }) : metricList.options ?? [];
	}

	function disabledFunctions(options: Record<string, unknown>) {
		const choices = (fieldsFor(options).find((field) => field.field === 'aggregateFunction')?.meta?.options?.[
			'choices'
		] ?? []) as { value?: string; disabled?: boolean }[];

		return choices.filter(({ value, disabled }) => value && disabled).map(({ value }) => value);
	}

	it('opens with the decimals the panel displays', () => {
		const defaults = (options: Record<string, unknown>) =>
			Object.fromEntries(
				fieldsFor(options)
					.filter(({ field }) => field === 'minimumFractionDigits' || field === 'maximumFractionDigits')
					.map(({ field, schema }) => [field, schema?.default_value])
			);

		expect(defaults({ minimumFractionDigits: 2 })).toEqual({ minimumFractionDigits: 2, maximumFractionDigits: 2 });
		expect(defaults({})).toEqual({ minimumFractionDigits: 0, maximumFractionDigits: 0 });
	});

	it('leaves out grouping fields named group or after the operation sent', () => {
		const groupField = fieldsFor({ collection: 'orders', aggregateFunction: 'sum', aggregateField: 'amount' }).find(
			(field) => field.field === 'groupByField'
		);

		expect(groupField?.meta?.options?.['fieldDenyList']).toEqual(['group', 'sum']);
	});

	it('leaves out countAll as a grouping field for a row count', () => {
		const groupField = fieldsFor({ collection: 'orders', aggregateFunction: 'count' }).find(
			(field) => field.field === 'groupByField'
		);

		expect(groupField?.meta?.options?.['fieldDenyList']).toEqual(['group', 'countAll']);
	});

	it('only offers Count until a field is chosen', () => {
		expect(disabledFunctions({ collection: 'orders', groupByField: 'region' })).not.toContain('count');
		expect(disabledFunctions({ collection: 'orders', groupByField: 'region' })).toContain('countDistinct');
	});

	it('disables a function that the grouping field is named after', () => {
		expect(
			disabledFunctions({ collection: 'orders', groupByField: 'countDistinct', aggregateField: 'amount' })
		).toContain('countDistinct');
	});

	it('keeps the 12 by 6 minimum size, taller than the panel header', () => {
		expect([metricList.minWidth, metricList.minHeight]).toEqual([12, 6]);
		expect(metricList.minHeight! * 1.25).toBeGreaterThan(2.625);
	});
});
