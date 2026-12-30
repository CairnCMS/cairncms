import { describe, it, expect } from 'vitest';
import { checkMatchingConditionalFill, type ConditionalFillFormat } from './conditional-fill';

const baseFormat = { color: 'red' };

describe('checkMatchingConditionalFill', () => {
	describe('numeric column', () => {
		it('Matches exact equality with <= (regression: <= must not be strict <)', () => {
			expect(checkMatchingConditionalFill(100, { ...baseFormat, operator: '<=', value: 100 }, true)).toBe(true);
		});

		it('Matches strictly less than with <=', () => {
			expect(checkMatchingConditionalFill(99, { ...baseFormat, operator: '<=', value: 100 }, true)).toBe(true);
		});

		it('Rejects strictly greater than with <=', () => {
			expect(checkMatchingConditionalFill(101, { ...baseFormat, operator: '<=', value: 100 }, true)).toBe(false);
		});

		it('Matches > strictly', () => {
			expect(checkMatchingConditionalFill(101, { ...baseFormat, operator: '>', value: 100 }, true)).toBe(true);
			expect(checkMatchingConditionalFill(100, { ...baseFormat, operator: '>', value: 100 }, true)).toBe(false);
		});

		it('Matches >= with equality', () => {
			expect(checkMatchingConditionalFill(100, { ...baseFormat, operator: '>=', value: 100 }, true)).toBe(true);
		});

		it('Matches = and !=', () => {
			expect(checkMatchingConditionalFill(50, { ...baseFormat, operator: '=', value: 50 }, true)).toBe(true);
			expect(checkMatchingConditionalFill(50, { ...baseFormat, operator: '!=', value: 50 }, true)).toBe(false);
		});

		it('Returns false when the data value cannot be coerced to a number', () => {
			expect(checkMatchingConditionalFill('not-a-number', { ...baseFormat, operator: '<=', value: 100 }, true)).toBe(
				false
			);
		});
	});

	describe('string column', () => {
		it('Matches contains: data value contains the threshold', () => {
			expect(
				checkMatchingConditionalFill('electronics', { ...baseFormat, operator: 'contains', value: 'elect' }, false)
			).toBe(true);
		});

		it('Rejects contains when the data value does not contain the threshold', () => {
			expect(
				checkMatchingConditionalFill('books', { ...baseFormat, operator: 'contains', value: 'elect' }, false)
			).toBe(false);
		});

		it('Matches ncontains as negated contains', () => {
			expect(
				checkMatchingConditionalFill('books', { ...baseFormat, operator: 'ncontains', value: 'elect' }, false)
			).toBe(true);

			expect(
				checkMatchingConditionalFill('electronics', { ...baseFormat, operator: 'ncontains', value: 'elect' }, false)
			).toBe(false);
		});

		it('Matches starts_with: data value starts with the threshold', () => {
			expect(
				checkMatchingConditionalFill('electronics', { ...baseFormat, operator: 'starts_with', value: 'elect' }, false)
			).toBe(true);
		});

		it('Rejects starts_with when the data value does not start with the threshold', () => {
			expect(
				checkMatchingConditionalFill('electronics', { ...baseFormat, operator: 'starts_with', value: 'tron' }, false)
			).toBe(false);
		});

		it('Matches ends_with: data value ends with the threshold', () => {
			expect(
				checkMatchingConditionalFill('electronics', { ...baseFormat, operator: 'ends_with', value: 'nics' }, false)
			).toBe(true);
		});

		it('ends_with must reject non-ending matches (regression: ends_with must not behave as ncontains)', () => {
			expect(
				checkMatchingConditionalFill('electronics', { ...baseFormat, operator: 'ends_with', value: 'elect' }, false)
			).toBe(false);
		});

		it.each([
			['nstarts_with', 'elect', 'books', 'electronics'],
			['istarts_with', 'ELECT', 'Electronics', 'books'],
			['nistarts_with', 'ELECT', 'books', 'Electronics'],
			['nends_with', 'nics', 'books', 'electronics'],
			['iends_with', 'NICS', 'ElectroNics', 'books'],
			['niends_with', 'NICS', 'books', 'ElectroNics'],
		] as const)('Matches %s against %j', (operator, value, matching, other) => {
			expect(checkMatchingConditionalFill(matching, { ...baseFormat, operator, value }, false)).toBe(true);
			expect(checkMatchingConditionalFill(other, { ...baseFormat, operator, value }, false)).toBe(false);
		});

		it('Falls back to false for the default case when an unknown operator slips through', () => {
			expect(
				checkMatchingConditionalFill('foo', { ...baseFormat, operator: 'unknown' as never, value: 'bar' }, false)
			).toBe(false);
		});
	});

	describe('missing values and thresholds', () => {
		it.each(['', ' ', '\t', null])('Never matches a number column with the threshold %j', (value) => {
			for (const operator of ['=', '>=', '<='] as const) {
				expect(checkMatchingConditionalFill(0, { ...baseFormat, operator, value }, true)).toBe(false);
			}
		});

		it.each([null, undefined, '', ' ', 'abc', Number.NaN])('Never matches the number column value %j', (value) => {
			for (const operator of ['=', '>=', '<='] as const) {
				expect(checkMatchingConditionalFill(value, { ...baseFormat, operator, value: 0 }, true)).toBe(false);
			}
		});

		it('Never matches a number column rule saved without a threshold', () => {
			for (const operator of ['=', '>=', '<='] as const) {
				const savedRule: Omit<ConditionalFillFormat, 'value'> = { ...baseFormat, operator };

				expect(checkMatchingConditionalFill(0, savedRule as ConditionalFillFormat, true)).toBe(false);
			}
		});

		it('Still matches a real zero', () => {
			expect(checkMatchingConditionalFill(0, { ...baseFormat, operator: '=', value: 0 }, true)).toBe(true);
			expect(checkMatchingConditionalFill(0, { ...baseFormat, operator: '<=', value: '0' }, true)).toBe(true);
		});

		it('Matches a threshold saved as a numeric string', () => {
			expect(checkMatchingConditionalFill(75, { ...baseFormat, operator: '>=', value: '75' }, true)).toBe(true);
		});

		it.each([null, undefined])('Never matches the string column value %j', (value) => {
			expect(checkMatchingConditionalFill(value, { ...baseFormat, operator: '=', value: 'x' }, false)).toBe(false);
		});

		it('Never matches a string column rule without a threshold', () => {
			expect(checkMatchingConditionalFill('x', { ...baseFormat, operator: '>=', value: null }, false)).toBe(false);
			expect(checkMatchingConditionalFill('x', { ...baseFormat, operator: '!=', value: null }, false)).toBe(false);
		});
	});
});
