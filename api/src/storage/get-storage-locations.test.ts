import { ServiceUnavailableException } from '@cairncms/exceptions';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { getEnv } from '../env.js';
import { defaultStorageLocation, getStorageLocations } from './get-storage-locations.js';

// A factory prevents the real env module from processing the developer's .env during test setup.
vi.mock('../env.js', () => ({ getEnv: vi.fn() }));

afterEach(() => {
	vi.resetAllMocks();
});

function configure(locations: unknown) {
	vi.mocked(getEnv).mockReturnValue({ STORAGE_LOCATIONS: locations });
}

describe('getStorageLocations', () => {
	test.each([
		['a single name', 'local', ['local']],
		['a string the loader leaves unsplit', 'local, s3 ,backup', ['local', 's3', 'backup']],
		['the array the loader makes of a comma-separated value', ['local', ' s3 ', 'backup'], ['local', 's3', 'backup']],
		['a JSON array of one name', ['local'], ['local']],
		['a numeric name given with the string: prefix', '2024', ['2024']],
	])('reads %s', (_form, locations, names) => {
		configure(locations);

		expect(getStorageLocations()).toStrictEqual({ names, defaultLocation: names[0], invalidEntries: [] });
	});

	test.each([
		['null', null],
		['a number the loader made of a space', 0],
		['a number the loader made of 1e3', 1000],
		['a boolean', true],
		['an object', { toString: 'not callable' }],
		['a nested array', ['local']],
		['an empty string', ''],
		['a string of spaces', '   '],
	])('treats %s as an invalid entry, never a name', (_kind, entry) => {
		configure([entry, 'local']);

		expect(getStorageLocations()).toStrictEqual({ names: ['local'], defaultLocation: undefined, invalidEntries: [1] });
	});

	test('has no default when the first entry is empty, rather than using the next one', () => {
		configure(['', 'local']);

		expect(getStorageLocations().defaultLocation).toBeUndefined();
	});

	test('keeps the default when a later entry is empty', () => {
		configure(['local', '']);

		expect(getStorageLocations()).toStrictEqual({ names: ['local'], defaultLocation: 'local', invalidEntries: [2] });
	});

	test('has no names and no default for an empty list', () => {
		configure('');

		expect(getStorageLocations()).toStrictEqual({ names: [], defaultLocation: undefined, invalidEntries: [1] });
	});

	test('lists a repeated name once, in its first position', () => {
		configure(['s3', 'local', ' s3', 'local ']);

		expect(getStorageLocations()).toStrictEqual({ names: ['s3', 'local'], defaultLocation: 's3', invalidEntries: [] });
	});
});

describe('defaultStorageLocation', () => {
	test('returns the first entry', () => {
		configure(['s3', 'local']);

		expect(defaultStorageLocation()).toBe('s3');
	});

	test('refuses with a generic 503 when the first entry is invalid', () => {
		configure([null, 'local']);

		expect(() => defaultStorageLocation()).toThrow(ServiceUnavailableException);
		expect(() => defaultStorageLocation()).toThrow('No default storage location is available.');
	});
});
