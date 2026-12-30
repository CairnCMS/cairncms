import { ServiceUnavailableException } from '@cairncms/exceptions';
import { toArray } from '@cairncms/utils';
import { getEnv } from '../env.js';

export const INVALID_DEFAULT_LOCATION = "STORAGE_LOCATIONS doesn't start with a valid storage location.";

export type StorageLocations = {
	/** Every valid location name, trimmed, deduplicated and in listed order. */
	names: string[];
	/** The first entry's name, or undefined when the first entry isn't a valid name or the list is empty. */
	defaultLocation: string | undefined;
	/** The one-based positions of the entries that aren't location names. */
	invalidEntries: number[];
};

/**
 * Reads STORAGE_LOCATIONS as the env loader produced it. Only non-empty strings are location
 * names, and the default is always the first entry, never a later one standing in for it.
 */
export function getStorageLocations(): StorageLocations {
	const names: string[] = [];
	const invalidEntries: number[] = [];
	let defaultLocation: string | undefined;

	toArray(getEnv()['STORAGE_LOCATIONS']).forEach((entry: unknown, index: number) => {
		const name = typeof entry === 'string' ? entry.trim() : '';

		if (name === '') {
			invalidEntries.push(index + 1);
			return;
		}

		if (index === 0) defaultLocation = name;
		if (names.includes(name) === false) names.push(name);
	});

	return { names, defaultLocation, invalidEntries };
}

/**
 * The location for an upload, import or export that doesn't choose its own. Throws when there's no
 * valid default, so the work isn't silently sent to another location.
 */
export function defaultStorageLocation(): string {
	const { defaultLocation } = getStorageLocations();

	if (defaultLocation === undefined) {
		throw new ServiceUnavailableException('No default storage location is available.', { service: 'files' });
	}

	return defaultLocation;
}
