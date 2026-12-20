import { registerDrivers } from './register-drivers.js';
import { registerLocations } from './register-locations.js';
import type { StorageManager } from '@cairncms/storage';

export const _cache: { storage: Promise<StorageManager> | null } = {
	storage: null,
};

/**
 * Returns the storage manager, setting it up on first use. Concurrent callers share one setup and
 * receive the manager only after every location is registered. A failed setup isn't kept, so the
 * next call tries again.
 */
export const getStorage = (): Promise<StorageManager> => {
	if (_cache.storage) return _cache.storage;

	const setup = createStorage();

	_cache.storage = setup;

	setup.catch(() => {
		if (_cache.storage === setup) _cache.storage = null;
	});

	return setup;
};

/** Creates a storage manager with every configured driver and location registered. */
async function createStorage(): Promise<StorageManager> {
	const { StorageManager } = await import('@cairncms/storage');

	const storage = new StorageManager();

	const driverFailures = await registerDrivers(storage);
	await registerLocations(storage, driverFailures);

	return storage;
}
