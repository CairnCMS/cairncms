import { copyFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { createApiTest, type Api } from '../../fixtures/environment';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

const test = createApiTest({ env: { LOG_STYLE: 'raw', LOG_LEVEL: 'info' } });

initializeFixtures();

const FIXTURES = fileURLToPath(new URL('../../fixtures/migrations/', import.meta.url));
const PENDING_WARNING = 'Database migrations have not all been run';

function migrationsFolder(api: Api) {
	return join(api.directory, 'extensions', 'migrations');
}

async function stage(api: Api, files: string[]) {
	await mkdir(migrationsFolder(api), { recursive: true });

	for (const file of files) {
		await copyFile(join(FIXTURES, file), join(migrationsFolder(api), file));
	}
}

async function unstage(api: Api, files: string[]) {
	for (const file of files) {
		await rm(join(migrationsFolder(api), file), { force: true });
	}
}

async function startupLog(api: Api) {
	const offset = (await api.readLogs()).length;
	const started = await api.start();

	try {
		return await vi.waitFor(
			async () => {
				const log = (await api.readLogs()).slice(offset);
				if (log.includes('Server started at') === false) throw new Error('API startup not logged yet');
				return log;
			},
			{ timeout: 10_000, interval: 100 }
		);
	} finally {
		await api.stop(started.child);
	}
}

function logEntries(output: string): { level?: number; msg?: string; err?: { message?: string } }[] {
	return output.split('\n').flatMap((line) => {
		try {
			const entry = JSON.parse(line);
			return entry && typeof entry === 'object' ? [entry] : [];
		} catch {
			return [];
		}
	});
}

function loggedErrors(output: string): string[] {
	return logEntries(output).flatMap((entry) => (typeof entry.err?.message === 'string' ? [entry.err.message] : []));
}

function pendingWarnings(log: string) {
	return logEntries(log)
		.filter((entry) => entry.msg === PENDING_WARNING)
		.map((entry) => ({ level: entry.level, msg: entry.msg }));
}

function recorded(api: Api, version: string) {
	return api.database('directus_migrations').where({ version }).select('version');
}

test('warns at startup about a pending custom migration until it is applied', async ({ api }) => {
	await stage(api, ['29990201A-startup-pending.mjs']);

	try {
		expect(pendingWarnings(await startupLog(api))).toEqual([{ level: 40, msg: PENDING_WARNING }]);

		const applied = await api.cli(['database', 'migrate:latest']);

		expect(applied.status, applied.stdout + applied.stderr).toBe(0);
		expect(await api.database('integration_pending_migration').select('id')).toEqual([{ id: 1 }]);
		expect(await recorded(api, '29990201A')).toEqual([{ version: '29990201A' }]);

		expect(pendingWarnings(await startupLog(api))).toEqual([]);
	} finally {
		await unstage(api, ['29990201A-startup-pending.mjs']);
		await api.database.schema.dropTableIfExists('integration_pending_migration');
		await api.database('directus_migrations').where({ version: '29990201A' }).delete();
	}
});

test('refuses a migration without up in migrate:latest and records nothing for it', async ({ api }) => {
	await stage(api, ['shared-helpers.mjs']);

	try {
		const result = await api.cli(['database', 'migrate:latest']);

		expect(result.status, result.stdout + result.stderr).toBe(1);
		expect(await recorded(api, 'shared')).toEqual([]);

		expect(loggedErrors(result.stdout + result.stderr)).toContain(
			'Migration "shared-helpers.mjs" has no "up" function'
		);
	} finally {
		await unstage(api, ['shared-helpers.mjs']);
		await api.database('directus_migrations').where({ version: 'shared' }).delete();
	}
});

test('refuses a migration without up in bootstrap and records nothing for it', async ({ api }) => {
	await stage(api, ['shared-helpers.mjs']);

	try {
		const result = await api.cli(['bootstrap']);

		expect(result.status, result.stdout + result.stderr).toBe(1);
		expect(await recorded(api, 'shared')).toEqual([]);
		expect(result.stderr).toContain('Migration "shared-helpers.mjs" has no "up" function');
	} finally {
		await unstage(api, ['shared-helpers.mjs']);
		await api.database('directus_migrations').where({ version: 'shared' }).delete();
	}
});

test('refuses to roll back a migration without down and keeps its record', async ({ api }) => {
	await stage(api, ['29990202A-up-only.mjs']);

	try {
		const applied = await api.cli(['database', 'migrate:latest']);

		expect(applied.status, applied.stdout + applied.stderr).toBe(0);
		expect(await recorded(api, '29990202A')).toEqual([{ version: '29990202A' }]);

		const result = await api.cli(['database', 'migrate:down']);

		expect(result.status, result.stdout + result.stderr).toBe(1);
		expect(await recorded(api, '29990202A')).toEqual([{ version: '29990202A' }]);

		expect(loggedErrors(result.stdout + result.stderr)).toContain(
			'Migration "29990202A-up-only.mjs" has no "down" function'
		);
	} finally {
		await unstage(api, ['29990202A-up-only.mjs']);
		await api.database.schema.dropTableIfExists('integration_up_only_migration');
		await api.database('directus_migrations').where({ version: '29990202A' }).delete();
	}
});
