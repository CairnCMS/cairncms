import { describe, expect, test } from 'vitest';
import { getMetricNumberFormat } from './get-metric-number-format';

const format = (notation: string, minimumFractionDigits: number, maximumFractionDigits: number) => ({
	notation,
	minimumFractionDigits,
	maximumFractionDigits,
});

describe('getMetricNumberFormat', () => {
	test.each<[string, Record<string, unknown>, ReturnType<typeof format>]>([
		['a set notation', { notation: 'scientific', abbreviate: true }, format('scientific', 0, 0)],
		['abbreviate on', { abbreviate: true }, format('compact', 0, 0)],
		['abbreviate off', { abbreviate: false }, format('standard', 0, 0)],
		['no notation or abbreviate', {}, format('standard', 0, 0)],
		[
			'both fraction digits set',
			{ minimumFractionDigits: 1, maximumFractionDigits: 3, decimals: 5 },
			format('standard', 1, 3),
		],
		['only decimals', { decimals: 2 }, format('standard', 2, 2)],
		['decimals of 0', { decimals: 0 }, format('standard', 0, 0)],
		['decimals of null', { decimals: null }, format('standard', 0, 0)],
		['only a minimum, with decimals', { minimumFractionDigits: 1, decimals: 3 }, format('standard', 1, 3)],
		['only a maximum, with decimals', { maximumFractionDigits: 4, decimals: 2 }, format('standard', 2, 4)],
		['only a minimum, without decimals', { minimumFractionDigits: 2 }, format('standard', 2, 2)],
		['only a maximum, without decimals', { maximumFractionDigits: 2 }, format('standard', 0, 2)],
	])('resolves %s', (_name, options, expected) => {
		expect(getMetricNumberFormat(options)).toEqual(expected);
	});

	test.each<[string, Record<string, unknown>, ReturnType<typeof format>]>([
		['a maximum of 0 with decimals of 2', { maximumFractionDigits: 0, decimals: 2 }, format('standard', 0, 0)],
		['a minimum of 3 with decimals of 2', { minimumFractionDigits: 3, decimals: 2 }, format('standard', 3, 3)],
		[
			'an explicit minimum above the maximum',
			{ minimumFractionDigits: 2, maximumFractionDigits: 1 },
			format('standard', 1, 1),
		],
	])('keeps %s valid', (_name, options, expected) => {
		expect(getMetricNumberFormat(options)).toEqual(expected);
	});

	test('keeps a legacy precision above 20', () => {
		expect(getMetricNumberFormat({ decimals: 21 })).toEqual(format('standard', 21, 21));
	});

	test.each([-1, 1.5, 101, '2', Number.NaN, null, true])('treats the fraction digits %j as absent', (value) => {
		expect(
			getMetricNumberFormat({ decimals: value, minimumFractionDigits: value, maximumFractionDigits: value })
		).toEqual(format('standard', 0, 0));
	});

	test.each<Record<string, unknown>>([
		{ maximumFractionDigits: 0, decimals: 2 },
		{ minimumFractionDigits: 2, maximumFractionDigits: 1 },
		{ minimumFractionDigits: 100, maximumFractionDigits: 100 },
		{ decimals: 21, abbreviate: true },
		{ minimumFractionDigits: -3, maximumFractionDigits: 200 },
	])('always gives options Intl accepts for %j', (options) => {
		expect(() => new Intl.NumberFormat('en-US', getMetricNumberFormat(options))).not.toThrow();
	});
});
