import { afterEach, describe, expect, test, vi } from 'vitest';

import { format } from 'date-fns';
import { merge } from 'lodash';
import { createI18n, type I18nOptions } from 'vue-i18n';
import { AVAILABLE_LANGUAGES } from '@cairncms/constants';
import { loadDateFNSLocale } from '@/utils/get-date-fns-locale';
import { VALUE_FREE_TYPES } from '@/utils/validation-error-message';
import enUS from './translations/en-US.yaml';

const locales = Object.keys(AVAILABLE_LANGUAGES).sort();
const consoleErrorSpy = vi.spyOn(console, 'error');
const leapDayNoon = new Date(2024, 1, 29, 12);

afterEach(() => {
	vi.clearAllMocks();
});

/**
 * Flatten nested objects to dot notations, keeping empty and null values as leaves
 * Example input: { a: { b: 'b', c: 'c' }, d: 'd' }
 * Example output: { 'a.b': 'b', 'a.c': 'c', d: 'd' }
 */
function flatten(item: unknown, path: string[] = []): Record<string, unknown> {
	if (item === null || typeof item !== 'object') return { [path.join('.')]: item };
	return Object.entries(item).reduce((acc, [key, value]) => merge(acc, flatten(value, [...path, key])), {});
}

const dateKeys = Object.keys(flatten(enUS)).filter((key) => key.startsWith('date-fns_'));
const timeKeys = dateKeys.filter((key) => key.startsWith('date-fns_time'));

async function importLanguageFile(locale: string): Promise<{ isImported: boolean; translations: Record<string, any> }> {
	try {
		const { default: translations } = await import(`./translations/${locale}.yaml`);
		// A language with no translations yet holds an empty document, which parses as null.
		return { isImported: true, translations: translations ?? {} };
	} catch (e) {
		return { isImported: false, translations: {} };
	}
}

/** Creates i18n the way the app does, falling back to English for untranslated keys. */
function createLocaleI18n(locale: string, translations: Record<string, any>) {
	const i18n = createI18n({
		legacy: false,
		locale,
		fallbackLocale: 'en-US',
		fallbackWarn: false,
		missingWarn: false,
		messages: { 'en-US': enUS } as I18nOptions['messages'],
	});

	i18n.global.mergeLocaleMessage(locale, translations);
	return i18n;
}

describe.each(locales)('Locale %s', async (locale) => {
	const { isImported, translations } = await importLanguageFile(locale);
	const i18n = createLocaleI18n(locale, translations);
	const messages = flatten(translations);
	const translationKeys = Object.keys(messages);
	const dateLocale = await loadDateFNSLocale(locale);

	test(`import ${locale} language file successfully`, () => {
		expect(isImported).toBe(true);
	});

	test.each(translationKeys)('%s', (key) => {
		i18n.global.t(key);
		expect(consoleErrorSpy).not.toBeCalled();
	});

	test('has no empty values', () => {
		expect(translationKeys.filter((key) => messages[key] === null || messages[key] === '')).toEqual([]);
	});

	test('has no placeholder in a validation message the app can select', () => {
		const valueFreeKeys = new Set([...VALUE_FREE_TYPES, 'unique'].map((type) => `validationError.${type}`));

		const selectable = translationKeys.filter((key) => valueFreeKeys.has(key) || key.startsWith('validation_failure.'));

		for (const key of selectable) expect(messages[key], key).not.toContain('{');
	});

	test.each(dateKeys)('formats %s with date-fns', (key) => {
		expect(() => format(leapDayNoon, i18n.global.t(key), { locale: dateLocale })).not.toThrow();
	});

	test.each(timeKeys)('shows only the time for %s', (key) => {
		const pattern = i18n.global.t(key);

		expect(format(leapDayNoon, pattern, { locale: dateLocale })).toBe(
			format(new Date(2023, 6, 15, 12), pattern, { locale: dateLocale })
		);
	});
});

describe('date patterns', () => {
	async function formatted(locale: string, key: string, date: Date) {
		const { translations } = await importLanguageFile(locale);
		const i18n = createLocaleI18n(locale, translations);
		return format(date, i18n.global.t(key), { locale: await loadDateFNSLocale(locale) });
	}

	test('Vietnamese short dates show the year', async () => {
		expect(await formatted('vi-VN', 'date-fns_date_short', leapDayNoon)).toBe('thg 2 29, 2024');
	});

	test('Slovenian short dates show the calendar year at a year boundary', async () => {
		expect(await formatted('sl-SI', 'date-fns_date_short', new Date(2024, 11, 30, 12))).toBe('30. 12. 24');
	});
});
