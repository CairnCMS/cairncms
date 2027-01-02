import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';
import numberFormats from '@/lang/number-formats.yaml';
import PanelMetricList from './panel-metric-list.vue';

enableAutoUnmount(afterEach);

const RED = '#ff0000';

/** Builds grouped results of the sum of `amount` per `region`. */
const sums = (pairs: [string, number | null][]) =>
	pairs.map(([region, amount]) => ({ group: { region }, sum: { amount } } as any));

function metricList(props: Record<string, unknown>) {
	return mount(PanelMetricList, {
		props: {
			collection: 'orders',
			dashboard: 'dash-1',
			groupByField: 'region',
			aggregateFunction: 'sum',
			aggregateField: 'amount',
			...props,
		},
		global: {
			plugins: [createI18n({ legacy: false, locale: 'en-US', numberFormats })],
			stubs: {
				'v-list': { template: '<div><slot /></div>' },
				'v-list-item': { template: '<div class="metric-list-item"><slot /></div>' },
				'render-template': { props: ['item', 'template'], template: '<span>{{ item.region }}</span>' },
			},
		},
	});
}

const rowsOf = (wrapper: ReturnType<typeof metricList>) =>
	wrapper.findAll('.metric-row').map((row) => ({
		region: row.find('.metric-bar-text').text(),
		value: row.find('.metric-bar-number').text(),
		width: (row.find('.metric-bar').element as HTMLElement).style.width,
	}));

describe('metric list panel', () => {
	it('shows the rows in the order the API returned them, without changing its data', () => {
		const data = sums([
			['south', 5],
			['north', 20],
			['east', 10],
		]);

		const before = structuredClone(data);
		const rows = rowsOf(metricList({ data }));

		expect(rows.map(({ region }) => region)).toEqual(['south', 'north', 'east']);
		expect(data).toEqual(before);
	});

	it('shows zero and negative results with bounded bars', () => {
		const rows = rowsOf(
			metricList({
				data: sums([
					['north', 50],
					['south', 0],
					['east', -25],
				]),
			})
		);

		expect(rows.map(({ value }) => value)).toEqual(['50', '0', '-25']);
		expect(rows.map(({ width }) => width)).toEqual(['100%', '0%', '50%']);
	});

	it('gives every bar no width when every result is zero', () => {
		expect(rowsOf(metricList({ data: sums([['north', 0]]) })).map(({ width }) => width)).toEqual(['0%']);
	});

	it('shows nothing for a missing result', () => {
		expect(rowsOf(metricList({ data: sums([['north', null]]) }))[0]).toMatchObject({ value: '', width: '0%' });
	});

	it('formats values with the chosen options', () => {
		const wrapper = metricList({
			data: sums([['north', 1234.5]]),
			prefix: '~',
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		});

		expect(rowsOf(wrapper)[0]!.value).toBe('~1,234.50');
	});

	it('formats a lone minimum of decimals as a metric panel does', () => {
		expect(rowsOf(metricList({ data: sums([['north', 1.234]]), minimumFractionDigits: 2 }))[0]!.value).toBe('1.23');
	});

	it('keeps the label and value outside the proportional bar', () => {
		const bar = metricList({ data: sums([['north', 0]]) }).find('.metric-bar');

		expect(bar.element.children).toHaveLength(0);
		expect(bar.text()).toBe('');
	});

	it('reads the row count of a Count without a field', () => {
		const wrapper = metricList({
			aggregateFunction: 'count',
			aggregateField: '',
			data: [{ group: { region: 'north' }, count: 7 }] as any,
		});

		expect(rowsOf(wrapper)[0]!.value).toBe('7');
	});

	it('tints the bar with the matching rule colour', () => {
		const wrapper = metricList({
			data: sums([
				['north', 20],
				['south', 5],
			]),
			conditionalFormatting: [{ operator: '>=', value: '10', color: RED }],
		});

		const bars = wrapper.findAll('.metric-bar').map((bar) => (bar.element as HTMLElement).style.backgroundColor);

		expect(bars[0]).toBe('rgba(255, 0, 0, 0.31)');
		expect(bars[1]).not.toBe('rgba(255, 0, 0, 0.31)');
	});

	it('never matches a missing result against a zero rule', () => {
		const wrapper = metricList({
			data: sums([
				['north', null],
				['south', 0],
			]),
			conditionalFormatting: [{ operator: '=', value: '0', color: RED }],
		});

		const bars = wrapper.findAll('.metric-bar').map((bar) => (bar.element as HTMLElement).style.backgroundColor);

		expect(bars[0]).not.toBe('rgba(255, 0, 0, 0.31)');
		expect(bars[1]).toBe('rgba(255, 0, 0, 0.31)');
	});

	it('falls back to the theme primary colour when no rule matches', () => {
		document.body.style.setProperty('--primary', '#00ff00');

		try {
			const wrapper = metricList({
				data: sums([['north', 1]]),
				conditionalFormatting: [{ operator: '>=', value: '10', color: RED }],
			});

			expect((wrapper.find('.metric-bar').element as HTMLElement).style.backgroundColor).toBe('rgba(0, 255, 0, 0.31)');
		} finally {
			document.body.style.removeProperty('--primary');
		}
	});

	it('treats saved rules of null as no rules', () => {
		expect(() => metricList({ data: sums([['north', 1]]), conditionalFormatting: null })).not.toThrow();
	});

	it.each([
		['no data', undefined],
		['no rows', []],
	])('shows the No data message with %s', (_name, data) => {
		const wrapper = metricList({ data });

		expect(wrapper.find('.no-data').text()).toBe('no_data');
		expect(wrapper.findAll('.metric-row')).toHaveLength(0);
	});
});
