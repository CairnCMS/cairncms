import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';
import numberFormats from '@/lang/number-formats.yaml';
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
