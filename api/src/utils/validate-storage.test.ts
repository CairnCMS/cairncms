import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import logger from '../logger.js';
import { validateStorage } from './validate-storage.js';

const hoisted = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));

// A factory prevents the real env module from processing the developer's .env during test setup.
vi.mock('../env.js', () => ({ default: hoisted.env, getEnv: () => hoisted.env }));
vi.mock('../logger.js', () => ({ default: { warn: vi.fn() } }));

vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	return { ...actual, access: vi.fn(actual.access) };
});

let writable: string;
let missing: string;
let file: string;

beforeAll(async () => {
	writable = await mkdtemp(join(tmpdir(), 'cairncms-validate-storage-'));
	missing = join(writable, 'missing');
	file = join(writable, 'a-file');
	await writeFile(file, '');
});

afterAll(async () => {
	await rm(writable, { recursive: true, force: true });
});

afterEach(() => {
	vi.resetAllMocks();
});

function configure(storage: Record<string, unknown>) {
	for (const key of Object.keys(hoisted.env)) delete hoisted.env[key];
	Object.assign(hoisted.env, { DB_CLIENT: 'pg', EXTENSIONS_PATH: writable }, storage);
}

function unusable(location: string, directory: string) {
	const shown = resolve(directory);
	return `Upload directory for storage location "${location}" (${shown}) is not a read/writeable directory!`;
}

test('accepts a writable root without a warning', async () => {
	configure({ STORAGE_LOCATIONS: 'local', STORAGE_LOCAL_DRIVER: 'local', STORAGE_LOCAL_ROOT: writable });

	await validateStorage();

	expect(logger.warn).not.toHaveBeenCalled();
});

test('checks the root as the driver resolves it', async () => {
	configure({
		STORAGE_LOCATIONS: 'local',
		STORAGE_LOCAL_DRIVER: 'local',
		STORAGE_LOCAL_ROOT: `${writable}/nonexistent/..`,
	});

	await validateStorage();

	expect(logger.warn).not.toHaveBeenCalled();
});

test('warns when the root is a file, not a directory', async () => {
	configure({ STORAGE_LOCATIONS: 'local', STORAGE_LOCAL_DRIVER: 'local', STORAGE_LOCAL_ROOT: file });

	await validateStorage();

	expect(logger.warn).toHaveBeenCalledExactlyOnceWith(unusable('local', file));
});

test("checks a local location's own root, not STORAGE_LOCAL_ROOT", async () => {
	configure({
		STORAGE_LOCATIONS: 'spare',
		STORAGE_SPARE_DRIVER: 'local',
		STORAGE_SPARE_ROOT: missing,
		STORAGE_LOCAL_ROOT: writable,
	});

	await validateStorage();

	expect(logger.warn).toHaveBeenCalledExactlyOnceWith(unusable('spare', missing));
});

test('ignores STORAGE_LOCAL_ROOT when no listed location uses it', async () => {
	configure({
		STORAGE_LOCATIONS: 'spare',
		STORAGE_SPARE_DRIVER: 'local',
		STORAGE_SPARE_ROOT: writable,
		STORAGE_LOCAL_ROOT: missing,
	});

	await validateStorage();

	expect(logger.warn).not.toHaveBeenCalled();
});

test.each([
	['missing', undefined],
	['empty', ''],
	['a number', 123],
])('warns without throwing when the root is %s', async (_kind, root) => {
	configure({ STORAGE_LOCATIONS: 'spare', STORAGE_SPARE_DRIVER: 'local', STORAGE_SPARE_ROOT: root });

	await expect(validateStorage()).resolves.toBeUndefined();

	expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
		'Storage location "spare" uses the local driver, but STORAGE_SPARE_ROOT isn\'t set to a path.'
	);
});

test('checks every listed location, including a read-only root after others', async () => {
	const readOnly = join(writable, 'read-only');
	const { access: actualAccess } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

	vi.mocked(access).mockImplementation(async (target, mode) => {
		if (target === readOnly && mode !== undefined && (mode & constants.W_OK) !== 0) {
			throw Object.assign(new Error(`EACCES: permission denied, access '${readOnly}'`), { code: 'EACCES' });
		}

		return actualAccess(target, mode);
	});

	await mkdir(readOnly, { recursive: true });

	configure({
		STORAGE_LOCATIONS: 'first,cloud,last',
		STORAGE_FIRST_DRIVER: 'local',
		STORAGE_FIRST_ROOT: 123,
		STORAGE_CLOUD_DRIVER: 's3',
		STORAGE_LAST_DRIVER: 'local',
		STORAGE_LAST_ROOT: readOnly,
	});

	await validateStorage();

	expect(vi.mocked(logger.warn).mock.calls).toStrictEqual([
		['Storage location "first" uses the local driver, but STORAGE_FIRST_ROOT isn\'t set to a path.'],
		[unusable('last', readOnly)],
	]);
});

test('keeps each warning to one bounded line', async () => {
	const name = 'a'.repeat(100);
	const root = `${missing}\n${'x'.repeat(2000)}`;

	configure({
		STORAGE_LOCATIONS: `${name},spare`,
		[`STORAGE_${name.toUpperCase()}_DRIVER`]: 'local',
		STORAGE_SPARE_DRIVER: 'local',
		STORAGE_SPARE_ROOT: root,
	});

	await validateStorage();

	const messages = vi.mocked(logger.warn).mock.calls.map(([message]) => String(message));

	expect(messages).toHaveLength(2);

	for (const message of messages) {
		expect(message).not.toMatch(/[\n\r]/);
		expect(message.length).toBeLessThan(1200);
	}

	expect(messages[0]).not.toContain(name);
});

test('keeps the SQLite and extensions warnings to one bounded line each', async () => {
	const longMissing = `${missing}\n${'x'.repeat(2000)}`;

	configure({ STORAGE_LOCATIONS: 's3', STORAGE_S3_DRIVER: 's3' });

	Object.assign(hoisted.env, {
		DB_CLIENT: 'sqlite3',
		DB_FILENAME: `${longMissing}/data.db`,
		EXTENSIONS_PATH: longMissing,
	});

	await validateStorage();

	const messages = vi.mocked(logger.warn).mock.calls.map(([message]) => String(message));

	expect(messages).toHaveLength(2);
	expect(messages[0]).toMatch(/^Directory for SQLite database file \(/);
	expect(messages[1]).toMatch(/^Extensions directory \(/);

	for (const message of messages) {
		expect(message).not.toMatch(/[\n\r]/);
		expect(message.length).toBeLessThan(1200);
	}
});

test.each([
	[
		'an invalid first entry',
		[{ secret: 'canary-entry-value' }, 'local'],
		[
			"STORAGE_LOCATIONS entry 1 isn't a location name.",
			"STORAGE_LOCATIONS doesn't start with a valid storage location.",
		],
	],
	[
		'an empty first entry',
		['', 'local'],
		[
			"STORAGE_LOCATIONS entry 1 isn't a location name.",
			"STORAGE_LOCATIONS doesn't start with a valid storage location.",
		],
	],
	['a trailing empty entry', ['local', ''], ["STORAGE_LOCATIONS entry 2 isn't a location name."]],
	[
		'an empty list',
		'',
		[
			"STORAGE_LOCATIONS entry 1 isn't a location name.",
			"STORAGE_LOCATIONS doesn't start with a valid storage location.",
		],
	],
])('warns about %s by position, never by value', async (_case, locations, warnings) => {
	configure({ STORAGE_LOCATIONS: locations, STORAGE_LOCAL_DRIVER: 'local', STORAGE_LOCAL_ROOT: writable });

	await validateStorage();

	expect(vi.mocked(logger.warn).mock.calls).toStrictEqual(warnings.map((warning) => [warning]));
	expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('canary-entry-value');
});

test('starts with a spaced location name and a numeric STORAGE_LOCAL_ROOT', async () => {
	configure({
		STORAGE_LOCATIONS: ' spare ',
		STORAGE_SPARE_DRIVER: 'local',
		STORAGE_SPARE_ROOT: writable,
		STORAGE_LOCAL_ROOT: 123,
	});

	await expect(validateStorage()).resolves.toBeUndefined();
});

test('leaves locations on other drivers unchecked', async () => {
	configure({ STORAGE_LOCATIONS: 's3', STORAGE_S3_DRIVER: 's3', STORAGE_S3_ROOT: missing });

	await validateStorage();

	expect(logger.warn).not.toHaveBeenCalled();
});
