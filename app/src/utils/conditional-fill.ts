import type { StringConditionalFillOperators } from '@/types/panels';

export type ConditionalFillFormat = {
	operator: StringConditionalFillOperators;
	color: string;
	value: string | number | null;
};

function toNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value !== 'string' || value.trim() === '') return null;

	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Checks whether a value matches one conditional colour rule. A missing value or threshold never matches. For a
 * number column, a value or threshold that isn't a number never matches, including an empty or blank threshold.
 */
export function checkMatchingConditionalFill(
	value: string | number | null | undefined,
	format: ConditionalFillFormat,
	isNumberColumn: boolean
): boolean {
	if (value === null || value === undefined) return false;
	if (format.value === null || format.value === undefined) return false;

	let baseValue: string | number = value;
	let compareValue: string | number | null = format.value;

	if (isNumberColumn) {
		const numericValue = toNumber(value);
		const numericThreshold = toNumber(format.value);
		if (numericValue === null || numericThreshold === null) return false;
		baseValue = numericValue;
		compareValue = numericThreshold;
	}

	switch (format.operator || '>=') {
		case '=':
			return baseValue === compareValue;
		case '!=':
			return baseValue !== compareValue;
		case '>':
			return Number(baseValue) > Number(compareValue);
		case '>=':
			return Number(baseValue) >= Number(compareValue);
		case '<':
			return Number(baseValue) < Number(compareValue);
		case '<=':
			return Number(baseValue) <= Number(compareValue);
		case 'contains':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? baseValue.includes(compareValue)
				: false;
		case 'ncontains':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? !baseValue.includes(compareValue)
				: false;
		case 'starts_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? baseValue.startsWith(compareValue)
				: false;
		case 'nstarts_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? !baseValue.startsWith(compareValue)
				: false;
		case 'istarts_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? baseValue.toLowerCase().startsWith(compareValue.toLowerCase())
				: false;
		case 'nistarts_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? !baseValue.toLowerCase().startsWith(compareValue.toLowerCase())
				: false;
		case 'ends_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? baseValue.endsWith(compareValue)
				: false;
		case 'nends_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? !baseValue.endsWith(compareValue)
				: false;
		case 'iends_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? baseValue.toLowerCase().endsWith(compareValue.toLowerCase())
				: false;
		case 'niends_with':
			return typeof baseValue === 'string' && typeof compareValue === 'string'
				? !baseValue.toLowerCase().endsWith(compareValue.toLowerCase())
				: false;
		default:
			return false;
	}
}
