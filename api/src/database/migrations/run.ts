import formatTitle from '@cairncms/format-title';
import fse from 'fs-extra';
import type { Knex } from 'knex';
import { orderBy } from 'lodash-es';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import path from 'path';
import { flushCaches } from '../../cache.js';
import logger from '../../logger.js';
import type { Migration } from '../../types/index.js';
import getModuleDefault from '../../utils/get-module-default.js';
import { getCustomMigrationsPath, listCustomMigrationFiles } from '../custom-migrations.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function getMigrationFunction(file: string, module: object, name: 'up' | 'down'): (knex: Knex) => Promise<void> {
	const exports = getModuleDefault(module) as Record<string, unknown> | null | undefined;
	const migrationFunction = exports?.[name];

	if (typeof migrationFunction !== 'function') {
		throw new Error(`Migration "${path.basename(file)}" has no "${name}" function`);
	}

	return migrationFunction as (knex: Knex) => Promise<void>;
}

export default async function run(database: Knex, direction: 'up' | 'down' | 'latest', log = true): Promise<void> {
	let migrationFiles = await fse.readdir(__dirname);

	const customMigrationsPath = getCustomMigrationsPath();
	const customMigrationFiles = await listCustomMigrationFiles();

	migrationFiles = migrationFiles.filter((file: string) => /^[0-9]+[A-Z]-[^.]+\.(?:js|ts)$/.test(file));

	const completedMigrations = await database.select<Migration[]>('*').from('directus_migrations').orderBy('version');

	const migrations = [
		...migrationFiles.map((path) => parseFilePath(path)),
		...customMigrationFiles.map((path) => parseFilePath(path, true)),
	].sort((a, b) => (a.version! > b.version! ? 1 : -1));

	const migrationKeys = new Set(migrations.map((m) => m.version));

	if (migrations.length > migrationKeys.size) {
		throw new Error('Migration keys collide! Please ensure that every migration uses a unique key.');
	}

	function parseFilePath(filePath: string, custom = false) {
		const version = filePath.split('-')[0];
		const name = formatTitle(filePath.split('-').slice(1).join('_').split('.')[0]!);
		const completed = !!completedMigrations.find((migration) => migration.version === version);

		return {
			file: custom ? path.join(customMigrationsPath, filePath) : path.join(__dirname, filePath),
			version,
			name,
			completed,
		};
	}

	if (direction === 'up') await up();
	if (direction === 'down') await down();
	if (direction === 'latest') await latest();

	async function up() {
		const currentVersion = completedMigrations[completedMigrations.length - 1];

		let nextVersion: any;

		if (!currentVersion) {
			nextVersion = migrations[0];
		} else {
			nextVersion = migrations.find((migration) => {
				return migration.version! > currentVersion.version && migration.completed === false;
			});
		}

		if (!nextVersion) {
			throw Error('Nothing to upgrade');
		}

		const up = getMigrationFunction(nextVersion.file, await import(`file://${nextVersion.file}`), 'up');

		if (log) {
			logger.info(`Applying ${nextVersion.name}...`);
		}

		await up(database);
		await database.insert({ version: nextVersion.version, name: nextVersion.name }).into('directus_migrations');

		await flushCaches(true);
	}

	async function down() {
		const lastAppliedMigration = orderBy(completedMigrations, ['timestamp', 'version'], ['desc', 'desc'])[0];

		if (!lastAppliedMigration) {
			throw Error('Nothing to downgrade');
		}

		const migration = migrations.find((migration) => migration.version === lastAppliedMigration.version);

		if (!migration) {
			throw new Error("Couldn't find migration");
		}

		const down = getMigrationFunction(migration.file, await import(`file://${migration.file}`), 'down');

		if (log) {
			logger.info(`Undoing ${migration.name}...`);
		}

		await down(database);
		await database('directus_migrations').delete().where({ version: migration.version });

		await flushCaches(true);
	}

	async function latest() {
		let needsCacheFlush = false;

		for (const migration of migrations) {
			if (migration.completed === false) {
				needsCacheFlush = true;
				const up = getMigrationFunction(migration.file, await import(`file://${migration.file}`), 'up');

				if (log) {
					logger.info(`Applying ${migration.name}...`);
				}

				await up(database);
				await database.insert({ version: migration.version, name: migration.name }).into('directus_migrations');
			}
		}

		if (needsCacheFlush) {
			await flushCaches(true);
		}
	}
}
