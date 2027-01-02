import { applyOptionsData } from '@cairncms/utils';
import { describe, expect, it } from 'vitest';
import { isVariableDrivenChart, normalizeLineChartOptions } from './normalize-options';

const filter = { status: { _eq: 'paid' } };

describe('normalizeLineChartOptions', () => {
	it('converts a saved grouped chart', () => {
		expect(
			normalizeLineChartOptions({ collection: 'orders', group: 'region', function: 'sum', xAxis: 'amount', filter })
		).toEqual({ collection: 'orders', categoryField: 'region', measureField: 'amount', aggregation: 'sum', filter });
	});

	it('counts the rows of a saved grouped chart without a function', () => {
		expect(normalizeLineChartOptions({ collection: 'orders', group: 'region', xAxis: 'amount' })).toEqual({
			collection: 'orders',
			categoryField: 'region',
			measureField: 'amount',
			aggregation: 'count',
		});
	});

	it.each([
		['without a group', { collection: 'orders', xAxis: 'period', yAxis: 'amount' }],
		['with an empty group', { collection: 'orders', group: '', xAxis: 'period', yAxis: 'amount' }],
		['with a function left over', { collection: 'orders', function: 'sum', xAxis: 'period', yAxis: 'amount' }],
	])('converts a saved raw values chart %s', (_name, options) => {
		expect(normalizeLineChartOptions(options)).toEqual({
			collection: 'orders',
			categoryField: 'period',
			measureField: 'amount',
			aggregation: 'none',
		});
	});

	it.each([
		[
			'a raw values chart',
			{ xAxis: 'period', yAxis: 'amount' },
			{ categoryField: 'period', measureField: 'amount', aggregation: 'none' },
		],
		[
			'a grouped chart',
			{ group: 'region', function: 'sum', xAxis: 'amount' },
			{ categoryField: 'region', measureField: 'amount', aggregation: 'sum' },
		],
	])('converts %s that kept the options of a Time Series it was switched from', (_name, saved, converted) => {
		const timeSeries = { valueField: 'total', dateField: 'created', precision: 'day', range: '1 week' };

		expect(normalizeLineChartOptions({ collection: 'orders', ...timeSeries, ...saved })).toEqual({
			collection: 'orders',
			...timeSeries,
			...converted,
		});
	});

	it.each([
		{ group: 'region', function: 'sum', xAxis: 'amount', yAxis: 'period' },
		{ group: 'region', xAxis: 'amount' },
		{ group: '', function: 'sum', xAxis: 'period', yAxis: 'amount' },
		{ xAxis: 'period', yAxis: 'amount' },
	])('keeps none of the names the earlier chart reads: %j', (options) => {
		const converted = normalizeLineChartOptions({ collection: 'orders', ...options });

		expect(Object.keys(converted).filter((key) => ['group', 'function', 'xAxis', 'yAxis'].includes(key))).toEqual([]);
	});

	it('leaves a current chart alone', () => {
		const options = {
			collection: 'orders',
			categoryField: 'period',
			measureField: 'amount',
			aggregation: 'avg',
			grouping: 'region',
		};

		expect(normalizeLineChartOptions(options)).toEqual(options);
	});

	it('leaves a new chart without a chosen aggregation alone', () => {
		const options = { collection: 'orders', categoryField: 'period', measureField: 'amount' };

		expect(normalizeLineChartOptions(options)).toEqual(options);
	});

	it('leaves a current chart that an earlier version also edited alone, so each version reads its own names', () => {
		const options = {
			collection: 'orders',
			categoryField: 'period',
			measureField: 'amount',
			aggregation: 'sum',
			group: 'region',
			function: 'avg',
			xAxis: 'amount',
		};

		expect(normalizeLineChartOptions(options)).toEqual(options);
	});

	it.each([
		[
			'raw values left at the default',
			{ collection: 'orders', categoryField: 'period', measureField: 'amount', xAxis: 'amount', yAxis: 'period' },
		],
		['only a category field', { collection: 'orders', categoryField: 'period', group: 'region', xAxis: 'amount' }],
		['only a value field', { collection: 'orders', measureField: 'amount', xAxis: 'period' }],
	])('leaves %s alone beside names an earlier version added', (_name, options) => {
		expect(normalizeLineChartOptions(options)).toEqual(options);
	});

	it('leaves a current chart alone beside a grouping variable an earlier version added, before and after it is filled in', () => {
		const options = {
			collection: 'orders',
			categoryField: 'period',
			measureField: 'amount',
			group: '{{ split }}',
			function: 'sum',
			xAxis: 'amount',
		};

		expect(isVariableDrivenChart(options)).toBe(false);
		expect(normalizeLineChartOptions(options)).toEqual(options);

		const filled = applyOptionsData(options, { split: 'region' });
		expect(normalizeLineChartOptions(filled)).toEqual(filled);
	});

	it.each([{}, { collection: 'orders' }])('leaves the options of an unconfigured chart alone: %j', (options) => {
		expect(normalizeLineChartOptions(options)).toEqual(options);
	});

	it.each([
		['xOnly', 'xAxis'],
		['yOnly', 'yAxis'],
		['both', 'both'],
		['none', 'none'],
	])('reads the saved axis label choice %s as %s', (saved, expected) => {
		const shapes = [
			{ group: 'region', xAxis: 'amount' },
			{ xAxis: 'period', yAxis: 'amount' },
			{ categoryField: 'period', measureField: 'amount', aggregation: 'sum' },
		];

		for (const shape of shapes) {
			expect(normalizeLineChartOptions({ ...shape, showAxisLabels: saved })['showAxisLabels']).toBe(expected);
		}
	});

	it.each([
		{ collection: 'orders', group: 'region', function: 'sum', xAxis: 'amount', showAxisLabels: 'xOnly' },
		{ collection: 'orders', xAxis: 'period', yAxis: 'amount', showAxisLabels: 'yOnly' },
		{ collection: 'orders', categoryField: 'period', measureField: 'amount', aggregation: 'max' },
		{ collection: 'orders', categoryField: 'period' },
		{ collection: 'orders', group: '{{ split }}', xAxis: 'period', yAxis: 'amount' },
		{},
	])('gives the same result when run twice: %j', (options) => {
		const once = normalizeLineChartOptions(options);

		expect(normalizeLineChartOptions(once)).toEqual(once);
	});

	it('keeps variable templates in the fields it moves', () => {
		expect(normalizeLineChartOptions({ group: 'region', function: '{{ fn }}', xAxis: '{{ measure }}' })).toEqual({
			categoryField: 'region',
			measureField: '{{ measure }}',
			aggregation: '{{ fn }}',
		});
	});

	it('never changes its input', () => {
		const options = Object.freeze({ group: 'region', function: 'sum', xAxis: 'amount', showAxisLabels: 'xOnly' });

		normalizeLineChartOptions(options);

		expect(options).toEqual({ group: 'region', function: 'sum', xAxis: 'amount', showAxisLabels: 'xOnly' });
	});

	describe('a chart that switches with a variable', () => {
		const saved = { collection: 'orders', group: '{{ split }}', function: 'sum', xAxis: 'period', yAxis: 'amount' };

		it('keeps its saved options, for its settings', () => {
			expect(isVariableDrivenChart(saved)).toBe(true);
			expect(normalizeLineChartOptions(saved)).toBe(saved);
		});

		it('is grouped while the variable is set', () => {
			expect(normalizeLineChartOptions(applyOptionsData(saved, { split: 'region' }))).toEqual({
				collection: 'orders',
				categoryField: 'region',
				measureField: 'period',
				aggregation: 'sum',
			});
		});

		it.each([null, ''])('plots raw values once the variable is cleared to %j', (cleared) => {
			expect(normalizeLineChartOptions(applyOptionsData(saved, { split: cleared }))).toEqual({
				collection: 'orders',
				categoryField: 'period',
				measureField: 'amount',
				aggregation: 'none',
			});
		});

		it.each([
			['a group without a template', { group: 'region', xAxis: 'amount' }],
			['a current chart', { group: '{{ split }}', aggregation: 'sum' }],
			['a current chart left at the default aggregation', { group: '{{ split }}', categoryField: 'period' }],
			['no group', { xAxis: 'period' }],
		])('does not include %s', (_name, options) => {
			expect(isVariableDrivenChart(options)).toBe(false);
		});
	});
});
