export type Notation = NonNullable<Intl.NumberFormatOptions['notation']>;

export type Style = NonNullable<Intl.NumberFormatOptions['style']>;

export type Unit = string;

/**
 * Formats a number with Intl.NumberFormat, ignoring a unit or currency the chosen style doesn't use.
 * Returns the number as plain text when Intl rejects the options. The caller's options are never changed.
 */
export function formatNumber(value: number, locales: string | string[], options?: Intl.NumberFormatOptions): string {
	const formatOptions: Intl.NumberFormatOptions = { ...options };

	if (formatOptions.style !== 'unit') delete formatOptions.unit;
	if (formatOptions.style !== 'currency') delete formatOptions.currency;

	try {
		return new Intl.NumberFormat(locales, formatOptions).format(value);
	} catch {
		return String(value);
	}
}
