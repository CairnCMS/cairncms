import { AVAILABLE_LANGUAGES } from '@cairncms/constants';
import { describe, expect, test } from 'vitest';
import { i18n } from './index';
import numberFormats from './number-formats.yaml';

type NamedFormats = Record<'currency' | 'decimal' | 'percent', Intl.NumberFormatOptions>;

const formats = numberFormats as Record<string, NamedFormats>;
const locales = Object.keys(AVAILABLE_LANGUAGES);
const currencies = new Set(Intl.supportedValuesOf('currency'));

describe('number formats', () => {
	test('cover every supported language and nothing else', () => {
		expect(Object.keys(formats).sort()).toEqual([...locales].sort());
	});

	test.each(locales)('%s defines the currency, decimal and percent formats', (locale) => {
		const entry = formats[locale]!;

		expect(Object.keys(entry).sort()).toEqual(['currency', 'decimal', 'percent']);
		expect(entry.currency).toMatchObject({ style: 'currency', notation: 'standard' });
		expect(currencies.has(entry.currency.currency!)).toBe(true);
		expect(entry.decimal).toEqual({ style: 'decimal', minimumFractionDigits: 2, maximumFractionDigits: 2 });
		expect(entry.percent).toEqual({ style: 'percent', useGrouping: false });
	});

	test.each(['hr-HR', 'bg-BG'])('%s uses the euro', (locale) => {
		expect(formats[locale]!.currency.currency).toBe('EUR');
	});

	describe('through the app i18n configuration', () => {
		test('formats decimals with the separators of each language', () => {
			expect(i18n.global.n(1234.5, 'decimal', 'de-DE')).toBe('1.234,50');
			expect(i18n.global.n(1234.5, 'decimal', 'en-US')).toBe('1,234.50');
		});

		test.each(['de-DE', 'fr-FR', 'ja-JP', 'hr-HR'])('formats currency and percentages in %s as Intl does', (locale) => {
			const entry = formats[locale]!;

			expect(i18n.global.n(1234.5, 'currency', locale)).toBe(
				new Intl.NumberFormat(locale, entry.currency).format(1234.5)
			);

			expect(i18n.global.n(0.25, 'percent', locale)).toBe(new Intl.NumberFormat(locale, entry.percent).format(0.25));
		});
	});
});
