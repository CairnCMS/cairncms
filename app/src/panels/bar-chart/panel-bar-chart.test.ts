import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import numberFormats from '@/lang/number-formats.yaml';
import { useFieldsStore } from '@/stores/fields';
import PanelBarChart from './panel-bar-chart.vue';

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

const BASE = '#6644ff';
const RED = '#ff0000';

/** Builds grouped results of the sum of `amount` per `region`. */
function rows(pairs: [string, number | null][]) {
	return pairs.map(([region, amount]) => ({ group: { region }, sum: { amount } }));
}

/** Mounts the panel and returns the fill colour of each bar it hands to the chart. */
function fillColors(props: Record<string, unknown>) {
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));
	(useFieldsStore() as any).getField = () => ({ name: 'Amount', type: 'integer' });

	mount(PanelBarChart, {
		props: {
			collection: 'orders',
			xAxis: 'region',
			yAxis: 'amount',
			function: 'sum',
			height: 10,
			color: BASE,
			...props,
		},
		global: { plugins: [createI18n({ legacy: false, locale: 'en-US', numberFormats })] },
	});

	return charts.at(-1)!['series'][0].data.map((bar: Record<string, any>) => bar.fillColor);
}

describe('bar chart panel colour rules', () => {
	it('matches a Y axis rule against the bar value', () => {
		const colors = fillColors({
			data: rows([
				['north', 5],
				['south', 20],
			]),
			conditionalFill: [{ axis: 'Y', operator: '>=', value: '10', color: RED }],
		});

		expect(colors).toEqual([BASE, RED]);
	});

	it('matches an X axis rule against the group as text', () => {
		const colors = fillColors({
			data: rows([
				['north', 5],
				['south', 20],
			]),
			conditionalFill: [{ axis: 'X', operator: 'starts_with', value: 'no', color: RED }],
		});

		expect(colors).toEqual([RED, BASE]);
	});

	it.each(['', ' ', null])('never matches a Y axis rule with the threshold %j', (value) => {
		const colors = fillColors({
			data: rows([['north', 0]]),
			conditionalFill: [{ axis: 'Y', operator: '<=', value, color: RED }],
		});

		expect(colors).toEqual([BASE]);
	});

	it('never matches a missing aggregate against a zero rule, while a real zero matches', () => {
		const colors = fillColors({
			data: rows([
				['north', null],
				['south', 0],
			]),
			conditionalFill: [{ axis: 'Y', operator: '=', value: '0', color: RED }],
		});

		expect(colors).toEqual([BASE, RED]);
	});

	it('treats saved rules of null as no rules', () => {
		expect(fillColors({ data: rows([['north', 5]]), conditionalFill: null })).toEqual([BASE]);
	});
});
