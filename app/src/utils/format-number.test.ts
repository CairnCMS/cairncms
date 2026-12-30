import { describe, expect, test } from 'vitest';
import { formatNumber } from './format-number';

describe('formatNumber', () => {
	test('leaves the caller options unchanged', () => {
		const options: Intl.NumberFormatOptions = { style: 'decimal', unit: 'meter', currency: 'EUR' };
		const copy = structuredClone(options);

		formatNumber(1234.5, 'en-US', options);

		expect(options).toEqual(copy);
	});

	test.each<[string, Intl.NumberFormatOptions]>([
		['de-DE', { style: 'unit', unit: 'kilometer-per-hour' }],
		['en-US', { style: 'unit', unit: 'byte', unitDisplay: 'long' }],
		['ja-JP', { style: 'currency', currency: 'JPY' }],
		['fr-FR', { style: 'percent' }],
		['en-US', { notation: 'compact', maximumFractionDigits: 1 }],
	])('formats %s %j as Intl does', (locale, options) => {
		expect(formatNumber(0.875, locale, options)).toBe(new Intl.NumberFormat(locale, options).format(0.875));
	});

	test('ignores a unit unless the style is unit', () => {
		expect(formatNumber(12, 'en-US', { style: 'decimal', unit: 'meter' })).toBe('12');
	});

	test('ignores a currency unless the style is currency', () => {
		expect(formatNumber(12, 'en-US', { style: 'decimal', currency: 'EUR' })).toBe('12');
	});

	test.each<Intl.NumberFormatOptions>([
		{ style: 'unit', unit: 'parsec' },
		{ style: 'currency', currency: 'NOT-A-CODE' },
		{ minimumFractionDigits: 2, maximumFractionDigits: 1 },
	])('returns the plain number when Intl rejects %j', (options) => {
		expect(formatNumber(1234.5, 'en-US', options)).toBe('1234.5');
	});
});
