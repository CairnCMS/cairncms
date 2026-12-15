import fse from 'fs-extra';
import path from 'path';
import env from '../env.js';

export const CUSTOM_MIGRATION_FILE_PATTERN = /\.(c|m)?js$/;

export function getCustomMigrationsPath(): string {
	return path.resolve(env['EXTENSIONS_PATH'], 'migrations');
}

export async function listCustomMigrationFiles(): Promise<string[]> {
	const directory = getCustomMigrationsPath();

	if ((await fse.pathExists(directory)) === false) return [];

	return (await fse.readdir(directory)).filter((file) => CUSTOM_MIGRATION_FILE_PATTERN.test(file));
}
