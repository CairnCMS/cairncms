import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import numberFormats from '@/lang/number-formats.yaml';
import { useFieldsStore } from '@/stores/fields';
import meterPanel from './index';
import PanelMeter from './panel-meter.vue';

enableAutoUnmount(afterEach);

const BASE = '#6644ff';
const RED = '#ff0000';

/** Mounts a meter showing the sum of `amount`, and returns the panel. */
function meter(amount: number | null, props: Record<string, unknown> = {}) {
	return mount(PanelMeter, {
		props: {
			showHeader: false,
			collection: 'orders',
			field: 'amount',
			fn: 'sum',
			width: 10,
			height: 10,
			color: BASE,
			max: 50,
			data: [{ sum: { amount } }],
			...props,
		},
		global: { plugins: [createI18n({ legacy: false, locale: 'en-US', numberFormats })] },
	});
}

function gaugeColor(wrapper: ReturnType<typeof meter>) {
	return wrapper.findAll('circle')[1]!.attributes('stroke');
}

describe('meter panel colour rules', () => {
	it('compares rules against the percentage', () => {
		const wrapper = meter(40, { conditionalFill: [{ operator: '>=', value: 75, color: RED }] });

		expect(gaugeColor(wrapper)).toBe(RED);
	});

	it('keeps its configured colour when no rule matches', () => {
		const wrapper = meter(20, { conditionalFill: [{ operator: '>=', value: 75, color: RED }] });

		expect(gaugeColor(wrapper)).toBe(BASE);
	});

	it('never matches a missing aggregate against a zero rule, while a real zero matches', () => {
		const rules = [{ operator: '=', value: 0, color: RED }];

		expect(gaugeColor(meter(null, { conditionalFill: rules }))).toBe(BASE);
		expect(gaugeColor(meter(0, { conditionalFill: rules }))).toBe(RED);
	});

	it.each(['', ' ', null])('never matches a rule with the threshold %j', (value) => {
		const wrapper = meter(0, { conditionalFill: [{ operator: '<=', value, color: RED }] });

		expect(gaugeColor(wrapper)).toBe(BASE);
	});

	it('never matches a rule saved without a threshold, and still matches a zero threshold', () => {
		expect(gaugeColor(meter(40, { conditionalFill: [{ operator: '>=', color: RED }] }))).toBe(BASE);
		expect(gaugeColor(meter(40, { conditionalFill: [{ operator: '>=', value: 0, color: RED }] }))).toBe(RED);
	});

	it('treats saved rules of null as no rules', () => {
		expect(gaugeColor(meter(40, { conditionalFill: null }))).toBe(BASE);
	});
});

describe('meter panel percentage', () => {
	it('shows the percentage by default', () => {
		expect(meter(40).find('output').text()).toBe('80%');
	});

	it('hides the percentage when the option is off', () => {
		expect(meter(40, { showPercentage: false }).find('output').text()).toBe('');
	});
});

describe('meter panel options', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ createSpy: vi.fn }));
	});

	function fieldsFor(options: Record<string, unknown>) {
		return typeof meterPanel.options === 'function' ? meterPanel.options({ options }) : meterPanel.options ?? [];
	}

	it('offers the percentage option, on by default', () => {
		const option = fieldsFor({}).find((field) => field.field === 'showPercentage');

		expect(option?.schema?.default_value).toBe(true);
	});

	it('builds its options when the chosen field no longer exists', () => {
		(useFieldsStore() as any).getField = () => null;

		expect(() => fieldsFor({ collection: 'orders', field: 'removed' })).not.toThrow();
	});

	it('keeps the 10 by 10 minimum size, taller than the panel header', () => {
		expect([meterPanel.minWidth, meterPanel.minHeight]).toEqual([10, 10]);
		expect(meterPanel.minHeight! * 1.25).toBeGreaterThan(2.625);
	});

	it.each(
		['full', 'half'].flatMap((size) =>
			[false, true].flatMap((showHeader) => [8, 20, 48].map((strokeWidth) => ({ size, showHeader, strokeWidth })))
		)
	)('fits the gauge inside a minimum-size panel: %o', ({ size, showHeader, strokeWidth }) => {
		const { minWidth, minHeight } = meterPanel;
		const svg = meter(25, { size, showHeader, strokeWidth, width: minWidth, height: minHeight }).find('svg');

		expect(Number(svg.attributes('width'))).toBeLessThanOrEqual(minWidth! * 20 - 28);
		expect(Number(svg.attributes('height'))).toBeLessThanOrEqual(minHeight! * 20 - 28 - (showHeader ? 42 : 0));
		expect(Number(svg.attributes('width'))).toBeGreaterThan(strokeWidth * 2);
	});

	it.each(
		[
			[20, 10],
			[30, 12],
			[40, 10],
			[10, 30],
			[16, 16],
		].flatMap(([width, height]) =>
			['full', 'half'].flatMap((size) =>
				[false, true].flatMap((showHeader) =>
					[8, 20, 48].map((strokeWidth) => ({ width, height, size, showHeader, strokeWidth }))
				)
			)
		)
	)('fits the gauge inside its panel: %o', ({ width, height, size, showHeader, strokeWidth }) => {
		const svg = meter(25, { size, showHeader, strokeWidth, width, height }).find('svg');

		expect(Number(svg.attributes('width'))).toBeLessThanOrEqual(width! * 20 - 28);
		expect(Number(svg.attributes('height'))).toBeLessThanOrEqual(height! * 20 - 28 - (showHeader ? 42 : 0));
	});

	it('fills a square panel with a half gauge as wide as it can be', () => {
		const svg = meter(25, { size: 'half', width: 10, height: 10, strokeWidth: 8 }).find('svg');

		expect(Number(svg.attributes('width'))).toBe(10 * 20 - 28);
	});
});
