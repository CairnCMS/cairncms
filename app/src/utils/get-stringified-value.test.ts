import { describe, expect, it } from 'vitest';
import { getStringifiedValue } from './get-stringified-value';

describe.each([
	['JSON-like', true],
	['plain', false],
])('getStringifiedValue in %s mode', (_mode, isObjectLike) => {
	it.each([
		['undefined', '', undefined],
		['null', '', null],
		['false', 'false', false],
		['0', '0', 0],
		['true', 'true', true],
	])('shows %s as %j', (_label, expected, value) => {
		expect(getStringifiedValue(value, isObjectLike)).toBe(expected);
	});

	it('shows an object as indented JSON', () => {
		expect(getStringifiedValue({ key: 'value' }, isObjectLike)).toBe('{\n    "key": "value"\n}');
	});
});

describe('getStringifiedValue with strings', () => {
	it.each([
		['a JSON string literal', '"{{op}}"', '"{{op}}"'],
		['the string false', 'false', '"false"'],
		['a JSON-looking string', '{"a":1}', '"{\\"a\\":1}"'],
		['plain text', 'abc', '"abc"'],
	])('shows %s in JSON-like mode', (_label, value, expected) => {
		expect(getStringifiedValue(value, true)).toBe(expected);
	});

	it.each(['"{{op}}"', 'false', '{"a":1}', 'abc'])('shows %s unchanged in plain mode', (value) => {
		expect(getStringifiedValue(value, false)).toBe(value);
	});
});
