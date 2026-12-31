import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';
import lineChart from './index';
import { normalizeLineChartOptions } from './normalize-options';

beforeEach(() => {
	setActivePinia(createPinia());

	useFieldsStore().fields = [
		...['id', 'period', 'region', 'amount', 'group', 'sum', 'customer'].map((field) => ({
			collection: 'orders',
			field,
			name: field,
			type: field === 'amount' ? 'integer' : 'string',
		})),
		{ collection: 'orders', field: 'divider', name: 'divider', type: 'alias', schema: null },
	] as any;

	useRelationsStore().relations = [{ collection: 'orders', field: 'customer', related_collection: 'customers' }] as any;
});

const query = (options: Record<string, unknown>) => lineChart.query!(options as any);
const filter = { status: { _eq: 'paid' } };

describe('line chart query', () => {
	it.each(['countDistinct', 'avg', 'avgDistinct', 'sum', 'sumDistinct', 'min', 'max'])(
		'aggregates %s over the y-axis per x value, sorted by the x-axis',
		(aggregation) => {
			expect(
				query({ collection: 'orders', categoryField: 'period', measureField: 'amount', aggregation, filter })
			).toEqual({
				collection: 'orders',
				query: { filter, limit: -1, aggregate: { [aggregation]: ['amount'] }, group: ['period'], sort: ['period'] },
			});
		}
	);

	it('groups and sorts by the x-axis and then the series field', () => {
		expect(
			query({
				collection: 'orders',
				categoryField: 'period',
				measureField: 'amount',
				aggregation: 'sum',
				grouping: 'region',
			})
		).toMatchObject({ query: { group: ['period', 'region'], sort: ['period', 'region'] } });
	});

	it('counts rows without a y-axis, and counts a field with one', () => {
		expect(query({ collection: 'orders', categoryField: 'period', aggregation: 'count' })).toMatchObject({
			query: { aggregate: { count: ['*'] } },
		});

		expect(
			query({ collection: 'orders', categoryField: 'period', measureField: 'amount', aggregation: 'count' })
		).toMatchObject({
			query: { aggregate: { count: ['amount'] } },
		});
	});

	it("queries a saved raw values chart's selected fields", () => {
		const saved = { collection: 'orders', xAxis: 'period', yAxis: 'amount', filter };

		expect(query(normalizeLineChartOptions(saved))).toEqual({
			collection: 'orders',
			query: { fields: ['amount', 'period'], filter, limit: -1 },
		});
	});

	it("aggregates a saved grouped chart's field per group", () => {
		const saved = { collection: 'orders', group: 'region', function: 'sum', xAxis: 'amount', filter };

		expect(query(normalizeLineChartOptions(saved))).toEqual({
			collection: 'orders',
			query: { filter, limit: -1, aggregate: { sum: ['amount'] }, group: ['region'], sort: ['region'] },
		});
	});

	it.each([
		['no collection', { categoryField: 'period', measureField: 'amount', aggregation: 'sum' }],
		['no x-axis', { collection: 'orders', measureField: 'amount', aggregation: 'sum' }],
		['a sum without a y-axis', { collection: 'orders', categoryField: 'period', aggregation: 'sum' }],
		['raw values without a y-axis', { collection: 'orders', categoryField: 'period', aggregation: 'none' }],
		['no aggregation and no y-axis', { collection: 'orders', categoryField: 'period' }],
	])('requests nothing for %s', (_name, options) => {
		expect(query(options)).toBeUndefined();
	});

	it('plots raw values until an aggregation is chosen', () => {
		expect(query({ collection: 'orders', categoryField: 'period', measureField: 'amount' })).toEqual({
			collection: 'orders',
			query: { fields: ['amount', 'period'], filter: {}, limit: -1 },
		});
	});

	it.each([
		['a sum', { xAxis: 'region', yAxis: 'period', aggregation: 'sum' }],
		['a row count', { xAxis: 'region', aggregation: 'count' }],
	])('reads nothing from the names the earlier chart used, for %s', (_name, options) => {
		expect(query({ collection: 'orders', ...options })).toBeUndefined();
	});

	it.each([
		['an x-axis the viewer cannot read', { categoryField: 'secret' }],
		['a series field the viewer cannot read', { categoryField: 'period', grouping: 'secret' }],
	])('requests nothing for %s', (_name, options) => {
		expect(query({ collection: 'orders', measureField: 'amount', aggregation: 'sum', ...options })).toBeUndefined();
	});

	it.each([
		[
			'a series field named group',
			{ categoryField: 'period', measureField: 'amount', aggregation: 'sum', grouping: 'group' },
		],
		['an x-axis named after the aggregation', { categoryField: 'sum', measureField: 'amount', aggregation: 'sum' }],
	])('requests nothing for %s', (_name, options) => {
		expect(query({ collection: 'orders', ...options })).toBeUndefined();
	});

	it('still queries a saved grouped Sum chart on a collection with a relation named sum, since it sorts by its groups', () => {
		useRelationsStore().relations = [{ collection: 'orders', field: 'sum', related_collection: 'totals' }] as any;

		const saved = { collection: 'orders', group: 'region', function: 'sum', xAxis: 'amount' };

		expect(query(normalizeLineChartOptions(saved))).toMatchObject({ query: { aggregate: { sum: ['amount'] } } });
	});

	it('still counts rows on a collection with a field named countAll', () => {
		useFieldsStore().fields.push({ collection: 'orders', field: 'countAll', name: 'countAll', type: 'integer' } as any);

		expect(query({ collection: 'orders', categoryField: 'period', aggregation: 'count' })).toMatchObject({
			query: { aggregate: { count: ['*'] } },
		});
	});

	it.each([
		['an x-axis with no column', { categoryField: 'divider' }],
		['a series field with no column', { categoryField: 'period', grouping: 'divider' }],
	])('requests nothing for %s', (_name, options) => {
		expect(query({ collection: 'orders', measureField: 'amount', aggregation: 'sum', ...options })).toBeUndefined();
	});

	it('groups by a many-to-one field', () => {
		expect(
			query({
				collection: 'orders',
				categoryField: 'customer',
				measureField: 'amount',
				aggregation: 'sum',
				grouping: 'region',
			})
		).toMatchObject({ query: { group: ['customer', 'region'] } });
	});

	it('leaves raw values of a field with no column to the API', () => {
		expect(
			query({ collection: 'orders', categoryField: 'divider', measureField: 'amount', aggregation: 'none' })
		).toEqual({
			collection: 'orders',
			query: { fields: ['amount', 'divider'], filter: {}, limit: -1 },
		});
	});

	it('ignores a series field for raw values', () => {
		expect(
			query({
				collection: 'orders',
				categoryField: 'period',
				measureField: 'amount',
				aggregation: 'none',
				grouping: 'region',
			})
		).toEqual({ collection: 'orders', query: { fields: ['amount', 'period'], filter: {}, limit: -1 } });
	});
});

describe('line chart settings', () => {
	function fieldsFor(options: Record<string, unknown>) {
		const fields = typeof lineChart.options === 'function' ? lineChart.options({ options }) : lineChart.options;
		return (Array.isArray(fields) ? fields : []) as Record<string, any>[];
	}

	const field = (options: Record<string, unknown>, name: string) => fieldsFor(options).find((f) => f.field === name);

	it('requires a y-axis unless the aggregation is Count', () => {
		expect(field({ aggregation: 'sum' }, 'measureField')?.meta?.required).toBe(true);
		expect(field({ aggregation: 'count' }, 'measureField')?.meta?.required).toBe(false);
		expect(field({ aggregation: 'count' }, 'measureField')?.meta?.options?.allowNone).toBe(true);
	});

	it('offers raw values as an aggregation', () => {
		expect(field({}, 'aggregation')?.meta?.options?.choices).toContainEqual({
			text: '$t:panels.linechart.raw_values',
			value: 'none',
		});
	});

	it('defaults the aggregation to raw values, and treats a chart without one as raw values', () => {
		expect(field({}, 'aggregation')?.schema?.default_value).toBe('none');
		expect(field({ collection: 'orders' }, 'grouping')?.meta?.readonly).toBe(true);
		expect(field({ collection: 'orders' }, 'measureField')?.meta?.required).toBe(true);
		expect(field({ collection: 'orders' }, 'categoryField')?.meta?.options?.fieldDenyList).toEqual([]);
	});

	it('names the axis settings apart from the names the earlier chart used', () => {
		const names = fieldsFor({ collection: 'orders', aggregation: 'sum' }).map((f) => f.field);

		expect(names).toEqual(expect.arrayContaining(['categoryField', 'measureField', 'aggregation', 'grouping']));
		expect(names.filter((name) => ['xAxis', 'yAxis', 'group', 'function'].includes(name))).toEqual([]);
	});

	it('leaves the series grouping optional, and read-only for raw values', () => {
		expect(field({}, 'grouping')?.meta?.required).toBeUndefined();
		expect(field({ aggregation: 'none' }, 'grouping')?.meta?.readonly).toBe(true);
		expect(field({ aggregation: 'sum' }, 'grouping')?.meta?.readonly).toBe(false);
	});

	it('leaves fields with no column out of the aggregated chart pickers', () => {
		const grouping = field({ collection: 'orders', aggregation: 'sum' }, 'grouping')?.meta?.options?.choices;
		const values = grouping.map(({ value }: { value: string }) => value);

		expect(values).toContain('customer');
		expect(values).not.toContain('divider');

		expect(field({ collection: 'orders', aggregation: 'sum' }, 'categoryField')?.meta?.options?.fieldDenyList).toEqual([
			'divider',
		]);
	});

	it('offers every field on the x-axis for raw values', () => {
		expect(field({ collection: 'orders', aggregation: 'none' }, 'categoryField')?.meta?.options?.fieldDenyList).toEqual(
			[]
		);
	});

	it('offers the axis label values the chart reads', () => {
		const values = field({}, 'showAxisLabels')?.meta?.options?.choices.map(({ value }: { value: string }) => value);

		expect(values).toEqual(['both', 'yAxis', 'xAxis', 'none']);
	});

	it('shows the current settings for a current chart beside a grouping variable an earlier version added', () => {
		const names = fieldsFor({ collection: 'orders', categoryField: 'period', group: '{{ split }}' }).map(
			(f) => f.field
		);

		expect(names).toContain('categoryField');
		expect(names).not.toContain('group');
	});

	it('keeps the group and function settings for a saved chart whose group is a variable', () => {
		const names = fieldsFor({ collection: 'orders', group: '{{ split }}', xAxis: 'period' }).map((f) => f.field);

		expect(names).toContain('group');
		expect(names).toContain('function');
		expect(names).not.toContain('aggregation');
	});

	it('converts saved options with its normalizer and has a 6 by 6 minimum size', () => {
		expect(lineChart.normalizeOptions).toBe(normalizeLineChartOptions);
		expect([lineChart.minWidth, lineChart.minHeight]).toEqual([6, 6]);
	});
});
