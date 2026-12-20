import type { StorageManager } from '@cairncms/storage';
import { toArray } from '@cairncms/utils';
import { getEnv } from '../env.js';
import logger from '../logger.js';
import { getConfigFromEnv } from '../utils/get-config-from-env.js';
import { safeLogFragment } from '../utils/safe-log-fragment.js';
import type { DriverFailure } from './register-drivers.js';
import { UnavailableLocation } from './unavailable-location.js';

const UNAVAILABLE_DRIVER = 'unavailable location';

/**
 * Registers every listed storage location. A location that can't be set up is logged once and
 * registered as an unavailable location, and the other locations are unaffected.
 */
export const registerLocations = async (
	storage: StorageManager,
	driverFailures: ReadonlyMap<string, DriverFailure>
) => {
	const env = getEnv();

	storage.registerDriver(UNAVAILABLE_DRIVER, UnavailableLocation);

	const registered = new Set<string>();

	for (const listed of toArray(env['STORAGE_LOCATIONS'])) {
		const location = String(listed).trim();

		if (registered.has(location)) continue;

		registered.add(location);

		const prefix = `STORAGE_${location.toUpperCase()}_`;
		const { driver, ...options } = getConfigFromEnv(prefix);
		const driverSetting = safeLogFragment(`${prefix}DRIVER`);

		let reason: string;

		if (driver === undefined || driver === '') {
			reason = `${driverSetting} isn't set`;
		} else if (typeof driver !== 'string') {
			reason = `${driverSetting} isn't a driver name`;
		} else {
			const shownDriver = safeLogFragment(driver);
			const failure = driverFailures.get(driver);

			if (failure?.reason === 'unknown') {
				reason = `its driver "${shownDriver}" doesn't exist`;
			} else if (failure?.reason === 'unloadable') {
				reason = `the "${shownDriver}" driver couldn't be loaded${errorKind(failure.error)}`;
			} else {
				try {
					storage.registerLocation(location, { driver, options });
					continue;
				} catch (error) {
					const settings = safeLogFragment(`${prefix}*`);
					reason = `the "${shownDriver}" driver rejected its ${settings} settings${errorKind(error)}`;
				}
			}
		}

		const message = `Storage location "${safeLogFragment(location)}" is unavailable: ${reason}.`;

		logger.error(message);
		storage.registerLocation(location, { driver: UNAVAILABLE_DRIVER, options: { message } });
	}
};

/**
 * Names an error by its class and code only. Its message can repeat the setting values that
 * caused it, which may include credentials.
 */
function errorKind(error: unknown): string {
	if (!(error instanceof Error)) return '';

	const { name, code } = error as { name: unknown; code?: unknown };
	const shownName = typeof name === 'string' ? safeLogFragment(name) : 'Error';

	return ` (${shownName}${typeof code === 'string' ? ` ${safeLogFragment(code)}` : ''})`;
}
