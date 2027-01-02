import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import numberFormats from '@/lang/number-formats.yaml';
import { useFieldsStore } from '@/stores/fields';
import PanelPieChart from './panel-pie-chart.vue';

const { charts } = vi.hoisted(() => ({ charts: [] as Record<string, any>[] }));

vi.mock('apexcharts', () => ({
	default: class {
		render = vi.fn();
		destroy = vi.fn();

		constructor(_element: unknown, options: Record<string, any>) {
			charts.push(options);
		}
	},
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
	charts.length = 0;
});

const RED = '#ff0000';

const COUNTS = [
	[7, 1],
	[8, 2],
];

const FRACTIONAL_SUMS = [
	[0.004, 0.004],
	[0.003, 0.006],
];

/** Builds grouped results from pairs of a field value and the aggregate for that value. */
function slices(pairs: number[][], fn = 'count') {
	return pairs.map(([group, value]) => ({ group: { choice: group }, [fn]: { choice: value } }));
}

/** Mounts the panel and returns the options it hands to the chart. */
function chartOptions(props: Record<string, unknown>, locale = 'en-US') {
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));
	(useFieldsStore() as any).getField = () => ({ type: 'float' });

	mount(PanelPieChart, {
		props: {
			collection: 'votes',
			column: 'choice',
			height: 10,
			width: 10,
			color: '#6644ff',
			showLabels: true,
			...props,
		},
		global: { plugins: [createI18n({ legacy: false, locale, numberFormats })] },
	});

	return charts.at(-1)!;
}

/** Returns a data label, which the chart only shows when labels are enabled. */
function label(options: Record<string, any>, percent: number) {
	expect(options['dataLabels'].enabled).toBe(true);
	return options['dataLabels'].formatter(percent);
}

const tooltip = (options: Record<string, any>, index: number) =>
	options['tooltip'].y.formatter(options['series'][index]);

describe('pie chart panel', () => {
	it('rounds labels and keeps tooltip values whole at zero decimals', () => {
		const options = chartOptions({ data: slices(COUNTS), decimals: 0 });

		expect(label(options, 100 / 3)).toBe('33%');
		expect(label(options, 200 / 3)).toBe('67%');
		expect(tooltip(options, 0)).toBe('33% (1)');
	});

	it('keeps two decimals in labels and the existing tooltip value', () => {
		const options = chartOptions({ data: slices(COUNTS), decimals: 2 });

		expect(label(options, 100 / 3)).toBe('33.33%');
		expect(tooltip(options, 0)).toBe('33.33% (1)');
	});

	it('colours only the slices that a saved rule matches', () => {
		const options = chartOptions({
			data: slices(COUNTS),
			decimals: 0,
			conditionalFill: [{ operator: '>=', value: '2', color: RED }],
		});

		expect(options['colors'][0]).not.toBe(RED);
		expect(options['colors'][1]).toBe(RED);
	});

	it('keeps the proportions of fractional sums at zero decimals', () => {
		const options = chartOptions({ data: slices(FRACTIONAL_SUMS, 'sum'), function: 'sum', decimals: 0 });

		expect(tooltip(options, 0)).toBe('40% (0.004)');
		expect(tooltip(options, 1)).toBe('60% (0.006)');
	});

	it('formats with the separators of the selected language', () => {
		expect(label(chartOptions({ data: slices(COUNTS), decimals: 2 }, 'de-DE'), 100 / 3)).toBe('33,33%');

		expect(
			tooltip(chartOptions({ data: slices(FRACTIONAL_SUMS, 'sum'), function: 'sum', decimals: 0 }, 'de-DE'), 0)
		).toBe('40% (0,004)');
	});

	it('keeps comparing rules against the scaled series at nonzero precision', () => {
		const options = chartOptions({
			data: slices(COUNTS),
			decimals: 2,
			conditionalFill: [{ operator: '>=', value: '150', color: RED }],
		});

		expect(options['colors'][0]).not.toBe(RED);
		expect(options['colors'][1]).toBe(RED);
	});

	it.each([0, 2])('never matches a missing aggregate against a zero rule at precision %i', (decimals) => {
		const data = [
			{ group: { choice: 7 }, count: { choice: null } },
			{ group: { choice: 8 }, count: { choice: 0 } },
		];

		const options = chartOptions({ data, decimals, conditionalFill: [{ operator: '=', value: '0', color: RED }] });

		expect(options['colors'][0]).not.toBe(RED);
		expect(options['colors'][1]).toBe(RED);
	});

	it('treats saved rules of null as no rules', () => {
		const options = chartOptions({ data: slices(COUNTS), decimals: 0, conditionalFill: null });

		expect(options['colors']).toHaveLength(2);
		expect(options['colors']).not.toContain(RED);
	});
});
