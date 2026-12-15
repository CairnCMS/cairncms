import { i18n } from '@/lang';
import { expect, test } from 'vitest';
import datetime from './index';

function getCurrentTestDate() {
	const isoTestDate = '2023-01-01T00:00:00.000Z';

	const now = new Date(isoTestDate);
	const timezoneOffsetInMinutes = now.getTimezoneOffset();
	const timezoneOffsetInMilliseconds = timezoneOffsetInMinutes * 60 * 1000;
	const nowUTC = new Date(new Date(isoTestDate).valueOf() + timezoneOffsetInMilliseconds);

	return nowUTC;
}

i18n.global.locale.value = 'en-US';

test('handler formats a timestamp when display_options has no explicit format (saved at its default)', () => {
	const now = getCurrentTestDate();

	// A field saved with the format select kept at its default has no
	// explicit `format` key in display_options (see issue: "Download Page
	// as CSV fails with the default date format").
	const options: Record<string, any> = {};

	expect(() => datetime.handler!(now.toISOString(), options, { field: { type: 'timestamp' } as any })).not.toThrow();

	expect(datetime.handler!(now.toISOString(), options, { field: { type: 'timestamp' } as any })).toBe(
		'January 1st, 2023 12:00:00 AM'
	);
});

test('handler still honors an explicit "short" format', () => {
	const now = getCurrentTestDate();

	expect(datetime.handler!(now.toISOString(), { format: 'short' }, { field: { type: 'timestamp' } as any })).toBe(
		'Jan 1, 2023 12:00AM'
	);
});
