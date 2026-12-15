import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { EXTENSIONS_PATH } = vi.hoisted(() => ({
	EXTENSIONS_PATH: `${process.cwd()}/.vitest-tmp/cairncms-custom-migrations-${process.pid}-${Date.now()}`,
}));

vi.mock('../env.js', () => {
	const env = { EXTENSIONS_PATH };
	return { default: env, getEnv: () => env, refreshEnv: () => undefined };
});

import { CUSTOM_MIGRATION_FILE_PATTERN, listCustomMigrationFiles } from './custom-migrations.js';
import { validateMigrations } from './index.js';

const MIGRATIONS = path.join(EXTENSIONS_PATH, 'migrations');

const BUILT_IN_VERSIONS = readdirSync(fileURLToPath(new URL('./migrations', import.meta.url)))
	.filter((file) => /^[0-9]+[A-Z]-[^.]+\.(?:js|ts)$/.test(file))
	.map((file) => file.split('-')[0]!);

function database(recorded: string[]) {
	const db = knex.default({ client: MockClient });

	createTracker(db)
		.on.select('directus_migrations')
		.response(recorded.map((version) => ({ version })));

	return db;
}

beforeEach(() => {
	rmSync(EXTENSIONS_PATH, { recursive: true, force: true });
});

afterEach(() => {
	rmSync(EXTENSIONS_PATH, { recursive: true, force: true });
});

describe('CUSTOM_MIGRATION_FILE_PATTERN', () => {
	it.each(['custom.js', '20260524A-test.cjs', '20260524B-test.mjs', 'a.cjs', 'b.mjs'])('accepts %s', (name) => {
		expect(CUSTOM_MIGRATION_FILE_PATTERN.test(name)).toBe(true);
	});

	it.each(['custom.json', '20260524A-test.ts', '20260524A-test.txt', '20260524A-test.js.bak', 'README.md'])(
		'rejects %s',
		(name) => {
			expect(CUSTOM_MIGRATION_FILE_PATTERN.test(name)).toBe(false);
		}
	);
});

describe('listCustomMigrationFiles', () => {
	it('returns no files when the migrations folder is missing', async () => {
		expect(await listCustomMigrationFiles()).toEqual([]);
	});

	it('lists the JavaScript files at the root of the migrations folder', async () => {
		mkdirSync(path.join(MIGRATIONS, 'lib'), { recursive: true });

		for (const file of ['00000001A-first.js', 'second.cjs', '00000003A-third.mjs', 'notes.md', '00000004A-typed.ts']) {
			writeFileSync(path.join(MIGRATIONS, file), '');
		}

		writeFileSync(path.join(MIGRATIONS, 'lib', 'shared.mjs'), '');

		expect((await listCustomMigrationFiles()).sort()).toEqual([
			'00000001A-first.js',
			'00000003A-third.mjs',
			'second.cjs',
		]);
	});
});

describe('validateMigrations', () => {
	it.each(['.js', '.cjs', '.mjs'])('reports a pending custom migration with the %s extension', async (extension) => {
		mkdirSync(MIGRATIONS, { recursive: true });
		writeFileSync(path.join(MIGRATIONS, `00000001A-pending${extension}`), '');

		expect(await validateMigrations(database(BUILT_IN_VERSIONS))).toBe(false);
		expect(await validateMigrations(database([...BUILT_IN_VERSIONS, '00000001A']))).toBe(true);
	});

	it('passes when no custom migrations exist and every built-in one is recorded', async () => {
		expect(await validateMigrations(database(BUILT_IN_VERSIONS))).toBe(true);
	});
});
