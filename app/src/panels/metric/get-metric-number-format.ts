import type { Notation } from '@/utils/format-number';

export type MetricNumberFormat = {
	notation: Notation;
	minimumFractionDigits: number;
	maximumFractionDigits: number;
};

function fractionDigits(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : undefined;
}

/**
 * Resolves a metric panel's notation and fraction digits from any mix of its current options and the earlier
 * `abbreviate` and `decimals` options. Current options win. Values outside 0 to 100 count as absent, and an
 * inherited value never pushes the minimum above the maximum, so the result is always accepted by Intl.
 */
export function getMetricNumberFormat(options: Record<string, unknown>): MetricNumberFormat {
	const legacyNotation: Notation = options['abbreviate'] === true ? 'compact' : 'standard';
	const notation = typeof options['notation'] === 'string' ? (options['notation'] as Notation) : legacyNotation;

	const decimals = fractionDigits(options['decimals']) ?? 0;
	let minimumFractionDigits = fractionDigits(options['minimumFractionDigits']);
	let maximumFractionDigits = fractionDigits(options['maximumFractionDigits']);

	if (minimumFractionDigits === undefined && maximumFractionDigits === undefined) {
		minimumFractionDigits = decimals;
		maximumFractionDigits = decimals;
	} else if (minimumFractionDigits === undefined) {
		minimumFractionDigits = Math.min(decimals, maximumFractionDigits!);
	} else if (maximumFractionDigits === undefined) {
		maximumFractionDigits = Math.max(decimals, minimumFractionDigits);
	} else if (minimumFractionDigits > maximumFractionDigits) {
		minimumFractionDigits = maximumFractionDigits;
	}

	return { notation, minimumFractionDigits, maximumFractionDigits: maximumFractionDigits! };
}

/**
 * Resolves the number format a metric panel displays `value` with. A panel with only the earlier options and
 * `abbreviate` on shows a value below 1,000 unrounded, as it always has. The most significant digits Intl
 * allows cover every digit JavaScript prints for a number.
 */
export function getMetricDisplayFormat(options: Record<string, unknown>, value: number): Intl.NumberFormatOptions {
	const onlyLegacyAbbreviation =
		options['abbreviate'] === true &&
		typeof options['notation'] !== 'string' &&
		fractionDigits(options['minimumFractionDigits']) === undefined &&
		fractionDigits(options['maximumFractionDigits']) === undefined;

	if (onlyLegacyAbbreviation && Math.abs(value) < 1000) {
		return { notation: 'standard', maximumSignificantDigits: 21 };
	}

	return getMetricNumberFormat(options);
}
