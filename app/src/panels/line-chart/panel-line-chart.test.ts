import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import numberFormats from '@/lang/number-formats.yaml';
import { useFieldsStore } from '@/stores/fields';
import { useServerStore } from '@/stores/server';
import PanelLineChart from './panel-line-chart.vue';

const { charts, generateColors } = vi.hoisted(() => ({
	charts: [] as Record<string, any>[],
	generateColors: vi.fn((_base: string, length: number) => Array.from({ length }, (_, index) => `#00000${index % 10}`)),
}));

vi.mock('apexcharts', () => ({
	default: class {
		render = vi.fn();
		destroy = vi.fn();

		constructor(_element: unknown, options: Record<string, any>) {
			charts.push(options);
		}
	},
}));

vi.mock('../pie-chart/color-generator', () => ({ monoThemeGenerator: generateColors }));

enableAutoUnmount(afterEach);

beforeEach(() => {
	charts.length = 0;
	generateColors.mockReset();
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));
});

const tooltip = (el: HTMLElement, { value }: { value?: string }) => {
	el.dataset['tooltip'] = value ?? '';
};

function lineChart(props: Record<string, unknown>, locale = 'en-US') {
	return mount(PanelLineChart, {
		props: { collection: 'orders', width: 20, height: 12, categoryField: 'period', measureField: 'amount', ...props },
		global: {
			plugins: [createI18n({ legacy: false, locale, numberFormats })],
			stubs: { 'v-icon': { props: ['name'], template: '<i class="icon" :data-name="name" />' } },
			directives: { tooltip: { mounted: tooltip, updated: tooltip } },
		},
	});
}

const lastChart = () => charts.at(-1)!;
const pointsOf = (index = 0) => lastChart()['series'][index].data as { x: number; y: number | null }[];
const labelAt = (position: number) => lastChart()['xaxis'].labels.formatter(position);

const sums = (rows: [string, number | null, string?][]) =>
	rows.map(([period, amount, region]) => ({ group: { period, ...(region ? { region } : {}) }, sum: { amount } }));

describe('line chart points', () => {
	it('plots a saved grouped chart per category, with the values as numbers', () => {
		lineChart({
			aggregation: 'sum',
			data: sums([
				['Jan', 1234.5],
				['Feb', 0],
				['Mar', null],
			]),
		});

		expect(pointsOf()).toEqual([
			{ x: 0, y: 1234.5 },
			{ x: 1, y: 0 },
			{ x: 2, y: null },
		]);

		expect([0, 1, 2].map(labelAt)).toEqual(['Jan', 'Feb', 'Mar']);
	});

	it.each(['en-US', 'de-DE'])('keeps plotted values as numbers in %s', (locale) => {
		lineChart({ aggregation: 'sum', data: sums([['Jan', 1234.5]]) }, locale);

		expect(pointsOf()[0]!.y).toBe(1234.5);
	});

	it('plots raw values in row order, giving repeated x values their own points', () => {
		lineChart({
			aggregation: 'none',
			data: [
				{ period: 1, amount: 5 },
				{ period: 1, amount: 7 },
				{ period: 2, amount: 9 },
			],
		});

		expect(pointsOf()).toEqual([
			{ x: 0, y: 5 },
			{ x: 1, y: 7 },
			{ x: 2, y: 9 },
		]);

		expect([0, 1, 2].map(labelAt)).toEqual(['1', '1', '2']);
	});

	it('plots raw values when no aggregation is chosen', () => {
		lineChart({
			data: [
				{ period: 1, amount: 5 },
				{ period: 2, amount: 9 },
			],
		});

		expect(pointsOf()).toEqual([
			{ x: 0, y: 5 },
			{ x: 1, y: 9 },
		]);
	});

	it('plots a row count and a field count differently over nullable data', () => {
		lineChart({ aggregation: 'count', measureField: undefined, data: [{ group: { period: 'Jan' }, count: 3 }] });
		expect(pointsOf()[0]!.y).toBe(3);

		lineChart({ aggregation: 'count', data: [{ group: { period: 'Jan' }, count: { amount: 2 } }] });
		expect(pointsOf()[0]!.y).toBe(2);
	});

	it('places each point at its own category when series have different categories', () => {
		lineChart({
			aggregation: 'sum',
			grouping: 'region',
			data: sums([
				['Jan', 1, 'north'],
				['Feb', 2, 'south'],
				['Mar', 3, 'north'],
			]),
		});

		const series = lastChart()['series'];

		expect(series.map(({ name }: { name: string }) => name)).toEqual(['north', 'south']);

		expect(pointsOf(0)).toEqual([
			{ x: 0, y: 1 },
			{ x: 2, y: 3 },
		]);

		expect(pointsOf(1)).toEqual([{ x: 1, y: 2 }]);
		expect(lastChart()['colors']).toHaveLength(2);
	});

	it('labels only whole positions on the numeric axis', () => {
		lineChart({
			aggregation: 'sum',
			data: sums([
				['Jan', 1],
				['Feb', 2],
			]),
		});

		expect(lastChart()['xaxis'].type).toBe('numeric');
		expect(labelAt(0.5)).toBe('');
	});

	it('shows zero in the tooltip and nothing for a gap', () => {
		lineChart({ aggregation: 'sum', data: sums([['Jan', 0]]) });

		const formatter = lastChart()['tooltip'].y.formatter;

		expect(formatter(0)).toBe('0');
		expect(formatter(null)).toBeUndefined();
	});
});

describe('line chart sizing and redrawing', () => {
	it.each([
		[6, 6, true, 0],
		[6, 6, false, 5],
		[20, 12, true, -20],
		[20, 12, false, -2],
	])('pads a %d by %d chart with header %s by %d at the top', (width, height, showHeader, top) => {
		lineChart({ aggregation: 'sum', width, height, showHeader, data: sums([['Jan', 1]]) });

		expect(lastChart()['chart'].sparkline.enabled).toBe(width < 12 || height < 10);
		expect(lastChart()['grid'].padding.top).toBe(top);
	});

	it('hides the legend in sparkline mode', () => {
		lineChart({ aggregation: 'sum', showLegend: true, width: 6, height: 6, data: sums([['Jan', 1]]) });
		expect(lastChart()['legend'].show).toBe(false);

		lineChart({ aggregation: 'sum', showLegend: true, data: sums([['Jan', 1]]) });
		expect(lastChart()['legend'].show).toBe(true);
	});

	it('redraws when the header is toggled', async () => {
		const wrapper = lineChart({ aggregation: 'sum', data: sums([['Jan', 1]]) });
		expect(lastChart()['grid'].padding.top).toBe(-2);

		await wrapper.setProps({ showHeader: true });

		expect(charts).toHaveLength(2);
		expect(lastChart()['grid'].padding.top).toBe(-20);
	});

	it.each([
		['a maximum alone', { max: 10 }, { min: 0, max: 10 }],
		['a minimum above the maximum', { min: 20, max: 10 }, { min: 10, max: 20 }],
		['bounds that are not numbers as automatic', { min: 'abc', max: '' }, { min: 0.95, max: 1.05 }],
		['bounds saved as text', { min: '2', max: '8' }, { min: 2, max: 8 }],
	])('reads %s as the y-axis range', (_name, bounds, range) => {
		lineChart({ aggregation: 'sum', data: sums([['Jan', 1]]), ...bounds });

		expect({ min: lastChart()['yaxis'].min, max: lastChart()['yaxis'].max }).toEqual(range);
	});

	it.each([
		['a maximum above negative values', [-50, 20, 80], { max: 100 }, { min: -56.5, max: 100 }],
		['a negative maximum', [-50, -20, -5], { max: -10 }, { min: -52.25, max: -10 }],
		['a maximum of zero over negative values', [-50, -20, -5], { max: 0 }, { min: -52.25, max: 0 }],
		['a maximum below every value', [5, 10], { max: -1 }, { min: -6, max: -1 }],
		['a minimum alone', [5, 20, 50], { min: 10 }, { min: 10, max: 52.25 }],
		['a minimum above every value', [5, 20, 50], { min: 100 }, { min: 100, max: 145 }],
		['a minimum of zero over negative values', [-50, -20, -5], { min: 0 }, { min: 0, max: 45 }],
	])('keeps the automatic bound on the far side of %s', (_name, values, bounds, range) => {
		lineChart({
			aggregation: 'none',
			data: values.map((amount, index) => ({ period: `P${index}`, amount })),
			...bounds,
		});

		expect({ min: lastChart()['yaxis'].min, max: lastChart()['yaxis'].max }).toEqual(range);
	});

	it('leaves room above the highest point when the maximum is automatic', () => {
		lineChart({
			aggregation: 'sum',
			grouping: 'region',
			data: sums([
				['Jan', 10, 'north'],
				['Feb', 30, 'south'],
			]),
		});

		expect(lastChart()['yaxis'].max).toBe(31);
		expect(lastChart()['yaxis'].min).toBe(9);
	});

	it('floors the automatic minimum of non-negative data at zero', () => {
		lineChart({
			aggregation: 'sum',
			data: sums([
				['Jan', 0],
				['Feb', 0.000004],
			]),
		});

		expect(lastChart()['yaxis'].min).toBe(0);
		expect(lastChart()['yaxis'].max).toBeGreaterThan(0.000004);
	});

	it('fills single-point series solid and keeps the chosen fill on longer lines', () => {
		const data = sums([
			['Jan', 10, 'north'],
			['Feb', 20, 'north'],
			['Feb', 30, 'south'],
		]);

		lineChart({ aggregation: 'sum', grouping: 'region', max: 30, data });
		expect(lastChart()['fill'].type).toEqual(['gradient', 'solid']);
		expect(lastChart()['yaxis'].max).toBe(30);

		lineChart({ aggregation: 'sum', grouping: 'region', fillType: 'disabled', data });
		expect(lastChart()['fill'].type).toEqual(['solid', 'solid']);
	});

	it('fills a flat line solid beside a changing one', () => {
		const data = sums([
			['Jan', 0.000001, 'steady'],
			['Feb', 0.000001, 'steady'],
			['Mar', 0.000001, 'steady'],
			['Jan', 1, 'rising'],
			['Feb', 2, 'rising'],
			['Mar', 3, 'rising'],
		]);

		lineChart({ aggregation: 'sum', grouping: 'region', data });

		const series: { name: string }[] = lastChart()['series'];
		const types = Object.fromEntries(series.map(({ name }, index) => [name, lastChart()['fill'].type[index]]));
		const steady = series.findIndex(({ name }) => name === 'steady');

		expect(types).toEqual({ steady: 'solid', rising: 'gradient' });
		expect(pointsOf(steady).map(({ y }) => y)).toEqual([0.000001, 0.000001, 0.000001]);
	});

	it('keeps the top of the axis above seven single-point series without rounding it back down', () => {
		const values = [11, 12, 13, 14, 15, 16, 17];

		lineChart({
			aggregation: 'sum',
			grouping: 'region',
			width: 21,
			height: 13,
			data: sums(values.map((value, index): [string, number, string] => [`P${index}`, value, `S${index}`])),
		});

		expect(lastChart()['yaxis'].forceNiceScale).toBe(false);
		expect(lastChart()['yaxis'].max).toBeCloseTo(17.3);
		expect(lastChart()['yaxis'].max).toBeGreaterThan(Math.max(...values));
	});

	it('leaves room below the lowest point of negative data, and none past a chosen bound', () => {
		lineChart({
			aggregation: 'sum',
			data: sums([
				['Jan', -10],
				['Feb', 10],
			]),
		});

		expect({ min: lastChart()['yaxis'].min, max: lastChart()['yaxis'].max }).toEqual({ min: -11, max: 11 });

		lineChart({ aggregation: 'sum', data: sums([['Jan', 30]]), max: 30 });
		expect(lastChart()['yaxis'].max).toBe(30);
	});
});

describe('line chart colours', () => {
	const twoSeries = () =>
		sums([
			['Jan', 1, 'north'],
			['Jan', 2, 'south'],
		]);

	beforeEach(async () => {
		const { monoThemeGenerator } = await vi.importActual<typeof import('../pie-chart/color-generator')>(
			'../pie-chart/color-generator'
		);

		generateColors.mockImplementationOnce(monoThemeGenerator);
		document.body.style.setProperty('--primary', '#6644ff');
	});

	afterEach(() => {
		document.body.style.removeProperty('--primary');
	});

	it.each(['hsl(200deg, 50%, 50%)', 'rgba(10, 20, 30, 80%)', 'oklch(60% 0.15 250)'])(
		'draws a single series in %s, which chroma-js cannot read',
		(color) => {
			lineChart({ aggregation: 'none', color, data: [{ period: 'Jan', amount: 1 }] });

			expect(charts).toHaveLength(1);
			expect(lastChart()['colors']).toEqual([color]);
		}
	);

	it('shades several series from the theme primary when chroma-js cannot read the saved colour', () => {
		lineChart({ aggregation: 'sum', grouping: 'region', color: 'oklch(60% 0.15 250)', data: twoSeries() });

		expect(charts).toHaveLength(1);
		expect(generateColors).toHaveBeenCalledWith('#6644ff', 2);
		expect(lastChart()['colors']).toHaveLength(2);
		expect(lastChart()['colors'][0]).toBe('#6644ff');
	});

	it('shades several series from a saved theme colour', () => {
		lineChart({ aggregation: 'sum', grouping: 'region', color: 'var(--primary)', data: twoSeries() });

		const colors: string[] = lastChart()['colors'];

		expect(colors[0]).toBe('#6644ff');
		expect(colors[1]).toMatch(/^#[0-9a-f]{6}$/);
		expect(colors[1]).not.toBe(colors[0]);
	});

	it.each([
		['an empty colour', ''],
		['a theme colour that resolves to nothing', 'var(--missing)'],
	])('draws %s in the theme primary', (_name, color) => {
		lineChart({ aggregation: 'none', color, data: [{ period: 'Jan', amount: 1 }] });

		expect(lastChart()['colors']).toEqual(['#6644ff']);
	});
});

describe('line chart tooltips and axis labels', () => {
	it("shows a series grouping's names as they are", () => {
		lineChart({
			aggregation: 'sum',
			grouping: 'region',
			data: sums([
				['Jan', 1, '001'],
				['Jan', 2, '1'],
				['Feb', 3, 'count'],
			]),
		});

		const title = lastChart()['tooltip'].y.title.formatter;

		expect(['001', '1', 'count'].map(title)).toEqual(['001:', '1:', 'count:']);
	});

	it('names a single series after its field or aggregation', () => {
		useFieldsStore().getField = vi.fn((_collection: string, field: string) =>
			field === 'amount' ? ({ name: 'Amount' } as any) : null
		);

		lineChart({ aggregation: 'sum', data: sums([['Jan', 1]]) });

		expect(lastChart()['tooltip'].y.title.formatter('amount')).toBe('Amount');
	});

	it.each([
		[1, '12.3'],
		[2, '12.35'],
		[0, '12'],
	])('rounds tooltip values to %d decimals', (decimals, expected) => {
		lineChart({ aggregation: 'none', decimals, data: [{ period: 'Jan', amount: 12.3456 }] });

		expect(lastChart()['tooltip'].y.formatter(12.3456)).toBe(expected);
		expect(pointsOf()[0]!.y).toBe(12.3456);
	});

	it('centres a single category and labels it once', () => {
		lineChart({ aggregation: 'sum', data: sums([['Jan', 1]]) });

		const { min, max, tickAmount } = lastChart()['xaxis'];
		expect({ min, max, tickAmount }).toEqual({ min: -1, max: 1, tickAmount: 2 });
		expect([-1, 0, 1].map(labelAt)).toEqual(['', 'Jan', '']);
	});

	it.each([2, 22, 100, 365])('puts every tick of %d categories on a whole, labelled position', (count) => {
		const data = sums(Array.from({ length: count }, (_, index): [string, number] => [`C${index}`, index]));
		lineChart({ aggregation: 'sum', data });

		const { min, max, tickAmount } = lastChart()['xaxis'];
		const step = (max - min) / tickAmount;
		const ticks = Array.from({ length: tickAmount + 1 }, (_, index) => min + index * step);

		expect(Number.isInteger(step)).toBe(true);
		expect(max).toBeGreaterThanOrEqual(count - 1);
		expect(tickAmount).toBeLessThanOrEqual(Math.max(1, Math.floor(20 / 3)));
		expect(ticks.filter((position) => position <= count - 1).every((position) => labelAt(position) !== '')).toBe(true);
	});

	it('runs the axis one more step when a single-point series would sit on the right edge', () => {
		const rows: [string, number, string][] = Array.from({ length: 12 }, (_, index) => [`C${index}`, index, 'north']);
		lineChart({ aggregation: 'sum', grouping: 'region', data: sums([...rows, ['C12', 5, 'south']]) });

		expect({ max: lastChart()['xaxis'].max, tickAmount: lastChart()['xaxis'].tickAmount }).toEqual({
			max: 14,
			tickAmount: 7,
		});
	});

	it('leaves the axis ending on the last category when no single-point series sits there', () => {
		const data = sums(Array.from({ length: 13 }, (_, index): [string, number] => [`C${index}`, index]));
		lineChart({ aggregation: 'sum', data });

		expect({ max: lastChart()['xaxis'].max, tickAmount: lastChart()['xaxis'].tickAmount }).toEqual({
			max: 12,
			tickAmount: 6,
		});
	});
});

describe('line chart while a changed grouping loads', () => {
	const byMonth = [{ group: { period: 'Jan', month: 1 }, sum: { amount: 4 } }];

	it('keeps its last drawing until rows for the new grouping arrive', async () => {
		const byRegion = sums([
			['Jan', 1, 'north'],
			['Jan', 2, 'south'],
		]);

		const wrapper = lineChart({ aggregation: 'sum', grouping: 'region', data: byRegion });
		expect(charts).toHaveLength(1);

		await wrapper.setProps({ grouping: 'month' });
		expect(charts).toHaveLength(1);

		await wrapper.setProps({ data: byMonth });
		expect(charts).toHaveLength(2);
		expect(lastChart()['series'].map(({ name }: { name: string }) => name)).toEqual(['1']);
	});

	it('keeps its last drawing when a series grouping is removed, until rows grouped without it arrive', async () => {
		const wrapper = lineChart({ aggregation: 'sum', grouping: 'month', data: byMonth });

		await wrapper.setProps({ grouping: null });
		expect(charts).toHaveLength(1);

		await wrapper.setProps({ data: sums([['Jan', 4]]) });
		expect(charts).toHaveLength(2);
	});

	it('keeps its last drawing when a series grouping is added, until rows grouped by it arrive', async () => {
		const wrapper = lineChart({ aggregation: 'sum', data: sums([['Jan', 4]]) });

		await wrapper.setProps({ grouping: 'region' });
		expect(charts).toHaveLength(1);

		await wrapper.setProps({ data: sums([['Jan', 4, 'north']]) });
		expect(charts).toHaveLength(2);
	});

	it('draws nothing for rows grouped by other fields when it has no drawing yet', () => {
		lineChart({ aggregation: 'sum', grouping: 'region', data: byMonth });

		expect(charts).toHaveLength(0);
	});

	it('draws a group that is present but null', () => {
		lineChart({
			aggregation: 'sum',
			grouping: 'region',
			data: [{ group: { period: 'Jan', region: null }, sum: { amount: 1 } }],
		});

		expect(charts).toHaveLength(1);
		expect(pointsOf()).toEqual([{ x: 0, y: 1 }]);
	});
});

describe('line chart messages', () => {
	it.each([
		['no data', undefined],
		['no rows', []],
	])('shows the No data message with %s', (_name, data) => {
		const wrapper = lineChart({ aggregation: 'sum', data });

		expect(wrapper.find('.message').text()).toBe('no_data');
		expect(charts).toHaveLength(0);
	});

	it('keeps the incomplete-result notice out of the plot, as one line with its text in a tooltip', () => {
		useServerStore().info.queryLimit = { default: 100, max: 1 };

		const notice = lineChart({ aggregation: 'sum', data: sums([['Jan', 1]]) }).find('.notice');

		expect(notice.element.closest('.chart')).toBeNull();
		expect(notice.find('.notice-text').text()).toBe('panels.linechart.may_be_incomplete');
		expect((notice.element as HTMLElement).dataset['tooltip']).toBe('panels.linechart.may_be_incomplete');
	});

	it('shrinks both messages to an icon with a tooltip on a small panel', () => {
		useServerStore().info.queryLimit = { default: 100, max: 1 };

		const notice = lineChart({ aggregation: 'sum', width: 6, height: 6, data: sums([['Jan', 1]]) }).find('.notice');

		expect(notice.find('.icon').exists()).toBe(true);
		expect(notice.find('.notice-text').exists()).toBe(false);

		const data = sums(Array.from({ length: 101 }, (_, index): [string, number, string] => ['Jan', index, `S${index}`]));
		const message = lineChart({ aggregation: 'sum', grouping: 'region', width: 6, height: 6, data }).find('.message');

		expect(message.find('.icon').exists()).toBe(true);
		expect(message.text()).toBe('');
		expect((message.element as HTMLElement).dataset['tooltip']).toBe('panels.linechart.too_many_points');
	});

	it('renders the chart into its own sized container', () => {
		const wrapper = lineChart({ aggregation: 'sum', data: sums([['Jan', 1]]) });

		expect(wrapper.find('.chart > .chart-canvas').exists()).toBe(true);
	});

	it.each([
		['with the server maximum reached', 3, 3, true],
		['below the server maximum', 3, 2, false],
		['with no server maximum', -1, 3, false],
	])('shows the incomplete-result notice %s', (_name, max, rows, shown) => {
		useServerStore().info.queryLimit = { default: 100, max };

		const data = sums(Array.from({ length: rows }, (_, index): [string, number] => [`P${index}`, index]));
		const wrapper = lineChart({ aggregation: 'sum', data });

		expect(wrapper.find('.notice').exists()).toBe(shown);
	});
});

describe('line chart rendering limits', () => {
	function seriesRows(seriesCount: number, longest: number) {
		const rows: [string, number, string][] = [];

		for (let point = 0; point < longest; point++) rows.push([`P${point}`, point, 'S0']);
		for (let series = 1; series < seriesCount; series++) rows.push(['P0', series, `S${series}`]);

		return sums(rows);
	}

	function evenRows(seriesCount: number, length: number) {
		const rows: [string, number, string][] = [];

		for (let series = 0; series < seriesCount; series++) {
			for (let point = 0; point < length; point++) rows.push([`P${point}`, point, `S${series}`]);
		}

		return sums(rows);
	}

	const chartOf = (data: Record<string, any>[]) => lineChart({ aggregation: 'sum', grouping: 'region', data });

	it('draws 100 short series', () => {
		chartOf(seriesRows(100, 1));

		expect(charts).toHaveLength(1);
	});

	it('shows the message for 101 series, well under the point budget, without generating colours', () => {
		const wrapper = chartOf(seriesRows(101, 1));

		expect(wrapper.find('.message').text()).toBe('panels.linechart.too_many_points');
		expect(charts).toHaveLength(0);
		expect(generateColors).not.toHaveBeenCalled();
	});

	it('draws 100 series of 100 points, exactly 10,000 internal points', () => {
		chartOf(evenRows(100, 100));

		expect(charts).toHaveLength(1);
	});

	it('shows the message for 73 series with a longest series of 137, exactly 10,001 internal points', () => {
		const wrapper = chartOf(seriesRows(73, 137));

		expect(wrapper.find('.message').text()).toBe('panels.linechart.too_many_points');
		expect(charts).toHaveLength(0);
		expect(generateColors).not.toHaveBeenCalled();
	});

	it('draws a single series of 20,000 rows', () => {
		const data = Array.from({ length: 20_000 }, (_, index) => ({ period: index, amount: index }));
		lineChart({ aggregation: 'none', data });

		expect(charts).toHaveLength(1);
		expect(pointsOf()).toHaveLength(20_000);
	});
});
