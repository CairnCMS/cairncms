import { expect, test } from 'vitest';
import { dataOrNull } from './data-or-null.js';

test('returns an item unchanged', () => {
	const item = { id: 1 };

	expect(dataOrNull(item)).toBe(item);
});

test('returns an empty list unchanged', () => {
	const items: unknown[] = [];

	expect(dataOrNull(items)).toBe(items);
});

test.each([undefined, null, false])('returns null for %s', (value) => {
	expect(dataOrNull(value)).toBeNull();
});
