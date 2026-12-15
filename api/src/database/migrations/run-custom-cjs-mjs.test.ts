import type { Knex } from 'knex';
import knex from 'knex';
import { createTracker, MockClient, type Tracker } from 'knex-mock-client';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MockedFunction } from 'vitest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { WIRED_TMP, CUSTOM_DIR } = vi.hoisted(() => {
	const wt = `${process.cwd()}/.vitest-tmp/cairncms-cjs-mjs-wired-${process.pid}-${Date.now()}`;
	return { WIRED_TMP: wt, CUSTOM_DIR: `${wt}/migrations` };
});

vi.mock('../../env.js', () => {
	const env = { EXTENSIONS_PATH: WIRED_TMP };
	return { default: env, getEnv: () => env, refreshEnv: () => undefined };
});

vi.mock('../../cache.js', () => ({ flushCaches: vi.fn().mockResolvedValue(undefined) }));

import getModuleDefault from '../../utils/get-module-default.js';
import run from './run.js';

const VITEST_TMP = path.join(process.cwd(), '.vitest-tmp');

describe('getModuleDefault normalises CJS and ESM custom-migration module shapes', () => {
	let tmp: string;

	beforeEach(() => {
		mkdirSync(VITEST_TMP, { recursive: true });
		tmp = mkdtempSync(path.join(VITEST_TMP, 'cairncms-mod-shape-'));
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	it('extracts up and down from a CJS (.cjs) module', async () => {
		const file = path.join(tmp, `cjs-${Date.now()}.cjs`);

		writeFileSync(file, "module.exports = { up: async () => 'up-cjs', down: async () => 'down-cjs' };\n");

		const mod: any = getModuleDefault(await import(`file://${file}`));

		expect(await mod.up()).toBe('up-cjs');
		expect(await mod.down()).toBe('down-cjs');
	});

	it('extracts up and down from an ESM (.mjs) module', async () => {
		const file = path.join(tmp, `mjs-${Date.now()}.mjs`);

		writeFileSync(
			file,
			"export async function up() { return 'up-mjs'; }\nexport async function down() { return 'down-mjs'; }\n"
		);

		const mod: any = getModuleDefault(await import(`file://${file}`));

		expect(await mod.up()).toBe('up-mjs');
		expect(await mod.down()).toBe('down-mjs');
	});
});

describe('run() applies a .cjs custom migration via the up and down direction paths', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;

	beforeAll(() => {
		mkdirSync(CUSTOM_DIR, { recursive: true });

		writeFileSync(
			path.join(CUSTOM_DIR, '00000001A-cjs-wired.cjs'),
			'function build() { return { up: async () => {}, down: async () => {} }; }\nmodule.exports = build();\n'
		);
	});

	afterAll(() => {
		rmSync(WIRED_TMP, { recursive: true, force: true });
	});

	beforeEach(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	afterEach(() => {
		tracker.reset();
	});

	it('applies the .cjs migration via run("up") in the test environment', async () => {
		tracker.on.select('directus_migrations').response([]);
		tracker.on.insert('directus_migrations').response(['ok']);

		await expect(run(db, 'up', false)).resolves.toBeUndefined();

		const inserts = tracker.history.insert;
		expect(inserts.length).toBeGreaterThan(0);
		expect(inserts[0]!.bindings).toEqual(expect.arrayContaining(['00000001A']));
	});

	it('rolls back the .cjs migration via run("down") in the test environment', async () => {
		tracker.on
			.select('directus_migrations')
			.response([{ version: '00000001A', name: 'Cjs Wired', timestamp: '2026-01-01 00:00:00' }]);

		tracker.on.delete('directus_migrations').response(['ok']);

		await expect(run(db, 'down', false)).resolves.toBeUndefined();
	});
});

describe('run() with custom migration files', () => {
	const MIGRATION = 'export async function up() {}\nexport async function down() {}\n';

	const BUILT_IN = readdirSync(path.dirname(fileURLToPath(import.meta.url)))
		.filter((file) => /^[0-9]+[A-Z]-[^.]+\.(?:js|ts)$/.test(file))
		.map((file) => file.split('-')[0]!);

	let db: MockedFunction<Knex>;
	let tracker: Tracker;

	function record(versions: string[], latest?: string) {
		const rows = versions.map((version) => ({ version, name: version, timestamp: '2026-01-01 00:00:00' }));
		if (latest) rows.push({ version: latest, name: latest, timestamp: '2026-02-01 00:00:00' });
		tracker.on.select('directus_migrations').response(rows);
	}

	beforeEach(() => {
		rmSync(CUSTOM_DIR, { recursive: true, force: true });
		mkdirSync(CUSTOM_DIR, { recursive: true });
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
		tracker.on.insert('directus_migrations').response(['ok']);
		tracker.on.delete('directus_migrations').response(['ok']);
	});

	afterEach(() => {
		tracker.reset();
	});

	afterAll(() => {
		rmSync(WIRED_TMP, { recursive: true, force: true });
	});

	function migrationFile(name: string, source: string) {
		writeFileSync(path.join(CUSTOM_DIR, name), source);
	}

	describe('names the file and function a migration is missing', () => {
		it.each(['up', 'latest'] as const)('refuses a migration without up through %s', async (direction) => {
			migrationFile('00000001A-no-up.mjs', 'export async function down() {}\n');
			record(direction === 'latest' ? BUILT_IN : []);

			await expect(run(db, direction, false)).rejects.toThrow('Migration "00000001A-no-up.mjs" has no "up" function');
			expect(tracker.history.insert).toEqual([]);
		});

		it('refuses to roll back a migration without down and keeps its record', async () => {
			migrationFile('00000001A-no-down.mjs', 'export async function up() {}\n');
			record(BUILT_IN, '00000001A');

			await expect(run(db, 'down', false)).rejects.toThrow('Migration "00000001A-no-down.mjs" has no "down" function');
			expect(tracker.history.delete).toEqual([]);
		});

		it('refuses an up export that is not a function', async () => {
			migrationFile('00000001A-text-up.mjs', "export const up = 'not a function';\n");
			record([]);

			await expect(run(db, 'up', false)).rejects.toThrow('Migration "00000001A-text-up.mjs" has no "up" function');
		});

		it.each([
			['00000001A-null-default.mjs', 'export default null;\n'],
			['00000001A-undefined-default.mjs', 'export default undefined;\n'],
			['00000001A-null-exports.cjs', 'module.exports = null;\n'],
		])('refuses %s with the named error', async (file, source) => {
			migrationFile(file, source);
			record([]);

			await expect(run(db, 'up', false)).rejects.toThrow(`Migration "${file}" has no "up" function`);
			expect(tracker.history.insert).toEqual([]);
		});

		it('refuses to roll back a migration whose default export is null and keeps its record', async () => {
			migrationFile('00000001A-null-default.mjs', 'export default null;\n');
			record(BUILT_IN, '00000001A');

			await expect(run(db, 'down', false)).rejects.toThrow(
				'Migration "00000001A-null-default.mjs" has no "down" function'
			);

			expect(tracker.history.delete).toEqual([]);
		});

		it.each(['up', 'latest'] as const)('applies a migration with only up through %s', async (direction) => {
			migrationFile(
				'00000001A-up-only.mjs',
				"export async function up(knex) { await knex('apply_marker').insert({ id: 1 }); }\n"
			);

			tracker.on.insert('apply_marker').response([1]);
			record(direction === 'latest' ? BUILT_IN : []);

			await expect(run(db, direction, false)).resolves.toBeUndefined();

			expect(tracker.history.insert.map((query) => [query.sql, query.bindings])).toEqual([
				['insert into "apply_marker" ("id") values (?)', [1]],
				['insert into "directus_migrations" ("name", "version") values (?, ?)', ['Up Only', '00000001A']],
			]);
		});

		it.each(['up', 'latest'] as const)('runs an up function that has a then property through %s', async (direction) => {
			migrationFile(
				'00000001A-then-property.mjs',
				"export async function up(knex) { await knex('apply_marker').insert({ id: 1 }); }\nup.then = (resolve) => resolve(undefined);\n"
			);

			tracker.on.insert('apply_marker').response([1]);
			record(direction === 'latest' ? BUILT_IN : []);

			await expect(run(db, direction, false)).resolves.toBeUndefined();

			expect(tracker.history.insert.map((query) => query.bindings)).toEqual([[1], ['Then Property', '00000001A']]);
		});
	});

	it('rolls back a recorded migration whose file name has no dash', async () => {
		writeFileSync(
			path.join(CUSTOM_DIR, '00000002A_underscored.mjs'),
			"export async function up() {}\nexport async function down(knex) { await knex('rollback_marker').where({ id: 2 }).delete(); }\n"
		);

		tracker.on.delete('rollback_marker').response(1);
		record(BUILT_IN, '00000002A_underscored.mjs');

		await expect(run(db, 'down', false)).resolves.toBeUndefined();

		expect(tracker.history.delete.map((query) => [query.sql, query.bindings])).toEqual([
			['delete from "rollback_marker" where "id" = ?', [2]],
			['delete from "directus_migrations" where "version" = ?', ['00000002A_underscored.mjs']],
		]);
	});

	it('ignores a helper module in a subfolder of the migrations folder', async () => {
		writeFileSync(path.join(CUSTOM_DIR, '00000001A-real.mjs'), MIGRATION);
		mkdirSync(path.join(CUSTOM_DIR, 'lib'));
		writeFileSync(path.join(CUSTOM_DIR, 'lib', 'shared.mjs'), 'export function helper() {}\n');
		record(BUILT_IN);

		await expect(run(db, 'latest', false)).resolves.toBeUndefined();
		expect(tracker.history.insert.map((query) => query.bindings)).toEqual([['Real', '00000001A']]);
	});
});
