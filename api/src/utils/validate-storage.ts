import env from '../env.js';
import logger from '../logger.js';
import { access, stat } from 'node:fs/promises';
import { constants } from 'fs';
import path from 'path';
import { getStorageLocations, INVALID_DEFAULT_LOCATION } from '../storage/get-storage-locations.js';
import { getConfigFromEnv } from './get-config-from-env.js';
import { safeLogFragment } from './safe-log-fragment.js';

/**
 * Warns at startup about STORAGE_LOCATIONS entries that aren't location names, a missing default
 * location, and SQLite, upload and extension directories CairnCMS can't use. It only warns, so
 * startup continues.
 */
export async function validateStorage(): Promise<void> {
	if (env['DB_CLIENT'] === 'sqlite3') {
		try {
			await access(path.dirname(env['DB_FILENAME']), constants.R_OK | constants.W_OK);
		} catch {
			const shown = safeLogFragment(path.resolve(path.dirname(env['DB_FILENAME'])), 1024);
			logger.warn(`Directory for SQLite database file (${shown}) is not read/writeable!`);
		}
	}

	const { names, defaultLocation, invalidEntries } = getStorageLocations();

	for (const position of invalidEntries) {
		logger.warn(`STORAGE_LOCATIONS entry ${position} isn't a location name.`);
	}

	if (defaultLocation === undefined) logger.warn(INVALID_DEFAULT_LOCATION);

	for (const location of names) {
		const prefix = `STORAGE_${location.toUpperCase()}_`;
		const { driver, root } = getConfigFromEnv(prefix);

		if (driver !== 'local') continue;

		const name = safeLogFragment(location);

		if (typeof root !== 'string' || root === '') {
			logger.warn(
				`Storage location "${name}" uses the local driver, but ${safeLogFragment(`${prefix}ROOT`)} isn't set to a path.`
			);

			continue;
		}

		const directory = path.resolve(root);

		if ((await isWritableDirectory(directory)) === false) {
			const shown = safeLogFragment(directory, 1024);
			logger.warn(`Upload directory for storage location "${name}" (${shown}) is not a read/writeable directory!`);
		}
	}

	try {
		await access(env['EXTENSIONS_PATH'], constants.R_OK);
	} catch {
		const shown = safeLogFragment(path.resolve(env['EXTENSIONS_PATH']), 1024);
		logger.warn(`Extensions directory (${shown}) is not readable!`);
	}
}

/** Whether a path is an existing directory that this process can read and write. */
async function isWritableDirectory(directory: string): Promise<boolean> {
	try {
		if ((await stat(directory)).isDirectory() === false) return false;

		await access(directory, constants.R_OK | constants.W_OK);

		return true;
	} catch {
		return false;
	}
}
