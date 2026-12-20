import type { Accountability, SchemaOverview } from '@cairncms/types';
import type { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { file as createTmpFile } from 'tmp-promise';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ExportService } from './import-export.js';

const hoisted = vi.hoisted(() => ({
	env: {} as Record<string, unknown>,
	uploadOne: vi.fn(),
	notify: vi.fn(),
}));

// A factory prevents the real env module from processing the developer's .env during test setup.
vi.mock('../env.js', () => ({ default: hoisted.env, getEnv: () => hoisted.env }));
vi.mock('../logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn() } }));

vi.mock('../database/index.js', () => ({
	default: vi.fn(() => ({ transaction: async (run: (trx: unknown) => Promise<void>) => run({}) })),
}));

vi.mock('./items.js', () => ({
	ItemsService: vi.fn(function () {
		return {
			readByQuery: vi.fn(async (query: { aggregate?: unknown }) => (query.aggregate ? [{ count: 1 }] : [{ id: 1 }])),
		};
	}),
}));

vi.mock('./files.js', () => ({
	FilesService: vi.fn(function () {
		return { uploadOne: hoisted.uploadOne };
	}),
}));

vi.mock('./notifications.js', () => ({
	NotificationsService: vi.fn(function () {
		return { createOne: hoisted.notify };
	}),
}));

vi.mock('tmp-promise', async (importOriginal) => {
	const actual = await importOriginal<typeof import('tmp-promise')>();
	return { ...actual, file: vi.fn(actual.file) };
});

const accountability = { user: 'u1', role: 'r1', admin: true, permissions: [] } as unknown as Accountability;
const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

function service() {
	return new ExportService({ schema, accountability });
}

beforeEach(() => {
	for (const key of Object.keys(hoisted.env)) delete hoisted.env[key];
	Object.assign(hoisted.env, { EXPORT_BATCH_SIZE: 1000 });

	hoisted.uploadOne.mockImplementation(async (stream: Readable) => {
		await text(stream);
		return 'export-file';
	});
});

afterEach(() => {
	vi.clearAllMocks();
});

test('fails an export that names no location through its failure notification, without a file or upload', async () => {
	hoisted.env['STORAGE_LOCATIONS'] = ['', 'local'];

	await service().exportToFile('articles', {}, 'json');

	expect(createTmpFile).not.toHaveBeenCalled();
	expect(hoisted.uploadOne).not.toHaveBeenCalled();

	expect(hoisted.notify).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ recipient: 'u1', subject: 'Your export of articles failed' })
	);
});

test('exports to the location the request names', async () => {
	hoisted.env['STORAGE_LOCATIONS'] = ['', 'local'];

	await service().exportToFile('articles', {}, 'json', { file: { storage: 'local' } });

	expect(hoisted.uploadOne).toHaveBeenCalledExactlyOnceWith(
		expect.anything(),
		expect.objectContaining({ storage: 'local' })
	);

	expect(hoisted.notify).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Your export of articles is ready' }));
});

test('exports to the trimmed default location when the request names none', async () => {
	hoisted.env['STORAGE_LOCATIONS'] = [' s3 ', 'local'];

	await service().exportToFile('articles', {}, 'json');

	expect(hoisted.uploadOne).toHaveBeenCalledExactlyOnceWith(
		expect.anything(),
		expect.objectContaining({ storage: 's3' })
	);
});
