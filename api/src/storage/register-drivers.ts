import { getConfigFromEnv } from '../utils/get-config-from-env.js';
import { _aliasMap, getStorageDriver } from './get-storage-driver.js';
import { getStorageLocations } from './get-storage-locations.js';
import type { StorageManager } from '@cairncms/storage';

export type DriverFailure = { reason: 'unknown' } | { reason: 'unloadable'; error: unknown };

/**
 * Registers the driver of every listed storage location, loading each distinct driver once. A
 * driver that doesn't exist or fails to load stays unregistered and is returned with the reason,
 * so only the locations that use it are affected.
 */
export const registerDrivers = async (storage: StorageManager): Promise<Map<string, DriverFailure>> => {
	const driverNames = new Set<string>();
	const failures = new Map<string, DriverFailure>();

	for (const location of getStorageLocations().names) {
		const { driver } = getConfigFromEnv(`STORAGE_${location.toUpperCase()}_`);

		if (typeof driver === 'string' && driver !== '') driverNames.add(driver);
	}

	for (const driverName of driverNames) {
		if (Object.hasOwn(_aliasMap, driverName) === false) {
			failures.set(driverName, { reason: 'unknown' });
			continue;
		}

		try {
			storage.registerDriver(driverName, await getStorageDriver(driverName));
		} catch (error) {
			failures.set(driverName, { reason: 'unloadable', error });
		}
	}

	return failures;
};
