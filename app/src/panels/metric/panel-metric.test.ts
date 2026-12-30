import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';
import numberFormats from '@/lang/number-formats.yaml';
import PanelMetric from './panel-metric.vue';

enableAutoUnmount(afterEach);

const RED = '#ff0000';

/** Mounts a metric of the sum of `amount` showing a fixed font size, and returns the panel. */
function metric(props: Record<string, unknown>, locale = 'en-US') {
	return mount(PanelMetric, {
		props: {
			collection: 'orders',
			field: 'amount',
			function: 'sum',
			fontSize: '3rem',
			...props,
		},
		global: { plugins: [createI18n({ legacy: false, locale, numberFormats })] },
	});
}

const sum = (amount: unknown) => [{ sum: { amount } }];
const text = (wrapper: ReturnType<typeof metric>) => wrapper.find('.metric-text').text();
const color = (wrapper: ReturnType<typeof metric>) => (wrapper.find('.metric-text').element as HTMLElement).style.color;

describe('metric panel display', () => {
	it.each<[string, Record<string, unknown>, string]>([
		['two decimals', { decimals: 2 }, '1,234.50'],
		['no decimals', { decimals: 0 }, '1,235'],
		['abbreviation with one decimal', { abbreviate: true, decimals: 1 }, '1.2K'],
	])('renders a panel saved with %s', (_name, options, expected) => {
		expect(text(metric({ data: sum(1234.5), ...options }))).toBe(expected);
	});

	it.each([
		[1000, 0, '1K'],
		[12345, 1, '12.3K'],
		[1500000, 1, '1.5M'],
		[-4321, 1, '-4.3K'],
	])('abbreviates %d with %d decimals', (value, decimals, expected) => {
		expect(text(metric({ data: sum(value), abbreviate: true, decimals }))).toBe(expected);
	});

	it('shows the prefix and suffix right beside the value', () => {
		const wrapper = metric({ data: sum(10), prefix: '$', suffix: '%' });

		expect(wrapper.find('.metric-text').element.textContent).toBe('$10%');
	});

	it.each([
		[0.45, 0, '0.45'],
		[4.37, 0, '4.37'],
		[512.75, 0, '512.75'],
		[-0.125, 0, '-0.125'],
		[12.34, 1, '12.34'],
		[999.5, 0, '999.5'],
		[0.1 + 0.2, 0, '0.30000000000000004'],
		[1e-21, 0, '0.000000000000000000001'],
		[-1e-21, 0, '-0.000000000000000000001'],
	])('shows %d unrounded on a panel saved with abbreviation and %d decimals', (value, decimals, expected) => {
		expect(text(metric({ data: sum(value), abbreviate: true, decimals }))).toBe(expected);
	});

	it('rounds a value below 1,000 once the panel has its own fraction digits', () => {
		expect(text(metric({ data: sum(0.45), abbreviate: true, maximumFractionDigits: 0 }))).toBe('0');
	});

	it.each([
		[0.45, '0,45'],
		[12345, '12.345'],
		[1500000, '2\u00a0Mio.'],
	])('abbreviates %d the way German does on a panel saved with abbreviation', (value, expected) => {
		expect(text(metric({ data: sum(value), abbreviate: true }, 'de-DE'))).toBe(expected);
	});

	it('lets notation and fraction digits win over abbreviate and decimals', () => {
		const wrapper = metric({
			data: sum(1234.5),
			abbreviate: true,
			decimals: 2,
			notation: 'standard',
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		});

		expect(text(wrapper)).toBe('1,234.5');
	});

	it('changes when an older client turns abbreviation off on an untouched panel', () => {
		expect(text(metric({ data: sum(1234.5), abbreviate: false, decimals: 0 }))).toBe('1,235');
	});

	it.each<[string, Record<string, unknown>, string]>([
		['currency', { numberStyle: 'currency', unit: 'EUR', decimals: 2 }, '€1,234.50'],
		['percent', { numberStyle: 'percent' }, '123,450%'],
		['unit', { numberStyle: 'unit', unit: 'kilometer', decimals: 1 }, '1,234.5 km'],
	])('formats with the %s style', (_name, options, expected) => {
		expect(text(metric({ data: sum(1234.5), ...options }))).toBe(expected);
	});

	it('shows 21 decimals from a saved decimals option', () => {
		expect(text(metric({ data: sum(0.125), decimals: 21 }))).toBe('0.125000000000000000000');
	});

	it('shows text results from First and Last as they are', () => {
		const first = (value: string) => metric({ function: 'first', data: [{ amount: value }] });

		expect(text(first('Ready'))).toBe('Ready');
		expect(text(first('0017'))).toBe('0017');
	});

	it.each([
		['no data', undefined],
		['no rows', []],
	])('shows the No data message, without its prefix and suffix, with %s', (_name, data) => {
		const wrapper = metric({ data, prefix: 'Total', suffix: 'USD' });

		expect(wrapper.find('.no-data').text()).toBe('no_data');
		expect(wrapper.find('.metric-text').exists()).toBe(false);
	});

	it.each([
		['a missing aggregate field', [{ sum: {} }], {}],
		['a JSON object from First', [{ amount: { nested: true } }], { function: 'first' }],
	])('shows nothing, not NaN or its prefix and suffix, for %s', (_name, data, options) => {
		expect(text(metric({ data, prefix: 'Total', suffix: 'USD', ...options }))).toBe('');
	});

	it('shows a real zero', () => {
		expect(text(metric({ data: sum(0) }))).toBe('0');
	});

	it('sizes the text automatically when a panel has no saved font size', () => {
		const wrapper = metric({ data: sum(5), fontSize: undefined });

		expect((wrapper.find('.metric-text').element as HTMLElement).style.fontSize).toBe('');
		expect((metric({ data: sum(5) }).find('.metric-text').element as HTMLElement).style.fontSize).toBe('3rem');
	});

	it('uses the separators of the selected language', () => {
		expect(text(metric({ data: sum(1234.5), decimals: 2 }, 'de-DE'))).toBe('1.234,50');
	});
});

describe('metric panel colour rules', () => {
	it('uses the colour of the last matching rule', () => {
		const wrapper = metric({
			data: sum(10),
			conditionalFormatting: [
				{ operator: '>=', value: '5', color: '#00ff00' },
				{ operator: '<=', value: '10', color: RED },
			],
		});

		expect(color(wrapper)).toBe(RED);
	});

	it('never matches a missing aggregate against a zero rule, while a real zero matches', () => {
		const rules = [{ operator: '=', value: '0', color: RED }];

		expect(color(metric({ data: sum(null), conditionalFormatting: rules }))).toBe('');
		expect(color(metric({ data: sum(0), conditionalFormatting: rules }))).toBe(RED);
	});

	it('treats saved rules of null as no rules', () => {
		expect(color(metric({ data: sum(10), conditionalFormatting: null }))).toBe('');
	});
});

describe('metric panel padding without a header', () => {
	function paddingFor(width: number, height: number) {
		document.documentElement.style.fontSize = '20px';

		const wrapper = metric({ data: sum(1), fontSize: 'auto', showHeader: false });
		const container = wrapper.find('.metric').element as HTMLElement;

		Object.defineProperty(container, 'offsetWidth', { configurable: true, get: () => width });
		Object.defineProperty(container, 'offsetHeight', { configurable: true, get: () => height });

		return { wrapper, container };
	}

	afterEach(() => {
		document.documentElement.style.fontSize = '';
	});

	it.each([
		[800, 400, '1rem'],
		[200, 100, '0.5rem'],
	])('pads a %ix%i panel by %s at a 20px root', async (width, height, expected) => {
		const { wrapper, container } = paddingFor(width, height);

		await wrapper.setProps({ data: sum(2) });
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(container.style.padding).toBe(expected);
	});
});
