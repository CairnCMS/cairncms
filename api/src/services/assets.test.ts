import { ForbiddenException, ServiceUnavailableException } from '@cairncms/exceptions';
import type { Driver } from '@cairncms/storage';
import { DriverLocal } from '@cairncms/storage-driver-local';
import { link, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { Accountability, SchemaOverview } from '@cairncms/types';
import type { Knex } from 'knex';
import knex from 'knex';
import { createTracker, MockClient, Tracker } from 'knex-mock-client';
import type { MockedFunction } from 'vitest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import env from '../env.js';
import { IllegalAssetTransformation, RangeNotSatisfiableException } from '../exceptions/index.js';
import { AssetsService } from './assets.js';

const VALID_UUID = '11111111-2222-4333-8444-555555555555';
const INVALID_UUID = 'not-a-uuid';
const FILE_DISK_NAME = '11111111-2222-4333-8444-555555555555.jpg';

const storageRead = vi.fn<Driver['read']>();
const storageStat = vi.fn<Driver['stat']>(async () => ({ size: 1024, modified: new Date('2026-05-13T00:00:00.000Z') }));
const storageExists = vi.fn<Driver['exists']>(async () => true);
const storageWrite = vi.fn<Driver['write']>(async () => undefined);
const storageDelete = vi.fn<Driver['delete']>(async () => undefined);
const storageMove = vi.fn<Driver['move']>(async () => undefined);

// A test can serve every location from a real driver instead of the mocks.
const locationOverride: { driver?: Driver } = {};

vi.mock('../storage/index.js', () => ({
	getStorage: vi.fn(async () => ({
		location: () =>
			locationOverride.driver ?? {
				read: storageRead,
				stat: storageStat,
				exists: storageExists,
				write: storageWrite,
				delete: storageDelete,
				move: storageMove,
			},
	})),
}));

const checkAccessSpy = vi.fn();

vi.mock('./authorization.js', () => ({
	AuthorizationService: vi.fn().mockImplementation(function () {
		return {
			checkAccess: checkAccessSpy,
		};
	}),
}));

vi.mock('../database/index.js', () => ({
	default: vi.fn(),
}));

const { sharpInstance, sharpFactory, loggerErrorSpy, loggerWarnSpy } = vi.hoisted(() => {
	const instance: any = {};
	instance.timeout = vi.fn(() => instance);
	instance.rotate = vi.fn(() => instance);
	instance.resize = vi.fn(() => instance);
	instance.blur = vi.fn(() => instance);
	instance.toFormat = vi.fn(() => instance);
	instance.metadata = vi.fn();
	instance.toBuffer = vi.fn(async () => Buffer.from('transformed'));
	const factory: any = vi.fn(() => instance);
	return { sharpInstance: instance, sharpFactory: factory, loggerErrorSpy: vi.fn(), loggerWarnSpy: vi.fn() };
});

vi.mock('sharp', () => ({ default: sharpFactory }));

vi.mock('../logger.js', () => ({
	default: {
		error: loggerErrorSpy,
		warn: loggerWarnSpy,
		info: vi.fn(),
		debug: vi.fn(),
		trace: vi.fn(),
		fatal: vi.fn(),
	},
}));

function makeFileRow(overrides: Partial<Record<string, any>> = {}) {
	return {
		id: VALID_UUID,
		filename_disk: FILE_DISK_NAME,
		filename_download: 'photo.jpg',
		type: 'image/jpeg',
		filesize: 1024,
		width: 800,
		height: 600,
		modified_on: '2026-05-13T00:00:00.000Z',
		storage: 's3',
		...overrides,
	};
}

function primeKnex(tracker: Tracker, fileRow: Record<string, any> | null = makeFileRow()) {
	tracker.on.select('directus_settings').response({});

	if (fileRow) {
		tracker.on.select('directus_files').response([fileRow]);
	} else {
		tracker.on.select('directus_files').response([]);
	}
}

describe('AssetsService.statAsset (GHSA-rv78-qqrq-73m5)', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;
	const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

	const adminAccountability: Accountability = {
		user: 'admin-uuid',
		role: 'role-uuid',
		admin: true,
		app: true,
		ip: '127.0.0.1',
		permissions: [],
	};

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	beforeEach(() => {
		storageRead.mockReset();
		storageStat.mockReset().mockResolvedValue({ size: 1024, modified: new Date('2026-05-13T00:00:00.000Z') });
		storageExists.mockReset().mockResolvedValue(true);
		storageWrite.mockReset().mockResolvedValue(undefined);
		checkAccessSpy.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		tracker.reset();
	});

	describe('no transformation requested', () => {
		it('returns stat from the source file and never opens a read stream', async () => {
			primeKnex(tracker);
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			const result = await service.statAsset(VALID_UUID, { transformationParams: {} });

			expect(result.file.id).toBe(VALID_UUID);
			expect(result.stat).toEqual({ size: 1024, modified: new Date('2026-05-13T00:00:00.000Z') });
			expect(result.transformed).toBe(false);
			expect(storageStat).toHaveBeenCalledWith(FILE_DISK_NAME);
			expect(storageRead).not.toHaveBeenCalled();
		});
	});

	it.each([
		['a cached transformation', true],
		['an uncached transformation', false],
	])('reports %s as transformed', async (_label, cached) => {
		primeKnex(tracker);
		storageExists.mockImplementation(async (name: string) => cached || name === FILE_DISK_NAME);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.statAsset(VALID_UUID, { transformationParams: { width: 100 } });

		expect(result.transformed).toBe(true);
	});

	describe('transformation requested, cached variant exists', () => {
		it('returns stat from the cached variant filename, not the source filename', async () => {
			primeKnex(tracker);
			storageExists.mockImplementation(async (name: string) => name !== FILE_DISK_NAME || true);

			storageStat.mockImplementation(async (name: string) => ({
				size: name === FILE_DISK_NAME ? 1024 : 256,
				modified: new Date('2026-05-13T00:00:00.000Z'),
			}));

			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });
			const result = await service.statAsset(VALID_UUID, { transformationParams: { width: 100 } });

			expect(result.stat).not.toBeNull();
			expect(result.stat!.size).toBe(256);
			expect(storageRead).not.toHaveBeenCalled();

			const statCalls = storageStat.mock.calls.map((call) => call[0]);

			expect(
				statCalls.some((name) => name !== FILE_DISK_NAME && name.startsWith('11111111-2222-4333-8444-555555555555__'))
			).toBe(true);
		});
	});

	describe('transformation requested, cached variant does NOT exist', () => {
		it('returns { file, stat: null } without triggering sharp or reading the source', async () => {
			primeKnex(tracker);
			storageExists.mockImplementation(async (name: string) => name === FILE_DISK_NAME);

			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });
			const result = await service.statAsset(VALID_UUID, { transformationParams: { width: 313, format: 'avif' } });

			expect(result.stat).toBeNull();
			expect(storageRead).not.toHaveBeenCalled();
			expect(storageWrite).not.toHaveBeenCalled();
		});

		it('sets file.type to the requested format even when stat is null', async () => {
			primeKnex(tracker);
			storageExists.mockImplementation(async (name: string) => name === FILE_DISK_NAME);

			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });
			const result = await service.statAsset(VALID_UUID, { transformationParams: { format: 'webp' } });

			expect(result.file.type).toBe('image/webp');
			expect(result.stat).toBeNull();
		});
	});

	describe('permission and validation gating', () => {
		it('invokes checkAccess for non-admin callers when the file is not a system public key', async () => {
			primeKnex(tracker);

			const nonAdminAccountability: Accountability = {
				user: 'user-uuid',
				role: 'role-uuid',
				admin: false,
				app: true,
				ip: '127.0.0.1',
				permissions: [],
			};

			const service = new AssetsService({ knex: db, accountability: nonAdminAccountability, schema });
			await service.statAsset(VALID_UUID, { transformationParams: {} });

			expect(checkAccessSpy).toHaveBeenCalledWith('read', 'directus_files', VALID_UUID);
		});

		it('throws ForbiddenException for invalid UUIDs', async () => {
			primeKnex(tracker);
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(service.statAsset(INVALID_UUID, { transformationParams: {} })).rejects.toBeInstanceOf(
				ForbiddenException
			);

			expect(storageRead).not.toHaveBeenCalled();
		});

		it('throws ForbiddenException when the file row is missing', async () => {
			primeKnex(tracker, null);
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(service.statAsset(VALID_UUID, { transformationParams: {} })).rejects.toBeInstanceOf(
				ForbiddenException
			);

			expect(storageRead).not.toHaveBeenCalled();
		});

		it('throws ForbiddenException when the source file is missing from storage', async () => {
			primeKnex(tracker);
			storageExists.mockResolvedValue(false);
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(service.statAsset(VALID_UUID, { transformationParams: {} })).rejects.toBeInstanceOf(
				ForbiddenException
			);

			expect(storageRead).not.toHaveBeenCalled();
		});
	});
});

describe('AssetsService.getAsset (regression — must still open a storage read)', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;
	const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

	const adminAccountability: Accountability = {
		user: 'admin-uuid',
		role: 'role-uuid',
		admin: true,
		app: true,
		ip: '127.0.0.1',
		permissions: [],
	};

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	beforeEach(() => {
		storageRead.mockReset().mockResolvedValue(Readable.from([]));

		storageStat.mockReset().mockResolvedValue({ size: 1024, modified: new Date('2026-05-13T00:00:00.000Z') });
		storageExists.mockReset().mockResolvedValue(true);
		storageWrite.mockReset().mockResolvedValue(undefined);
		checkAccessSpy.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		tracker.reset();
	});

	it('opens a storage read on the non-transform path', async () => {
		primeKnex(tracker);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await service.getAsset(VALID_UUID, { transformationParams: {} });

		expect(storageRead).toHaveBeenCalled();
		expect(storageRead.mock.calls[0]![0]).toBe(FILE_DISK_NAME);
	});

	it('opens a storage read on the transform-cached path', async () => {
		primeKnex(tracker);
		storageExists.mockImplementation(async () => true);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await service.getAsset(VALID_UUID, { transformationParams: { width: 100 } });

		expect(storageRead).toHaveBeenCalled();
		const readPaths = storageRead.mock.calls.map((call) => call[0]);
		expect(readPaths.some((name) => name.startsWith('11111111-2222-4333-8444-555555555555__'))).toBe(true);
	});

	it('fetches the source metadata before opening its stream', async () => {
		primeKnex(tracker);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await service.getAsset(VALID_UUID, { transformationParams: {} });

		expect(storageStat).toHaveBeenCalledWith(FILE_DISK_NAME);
		expect(storageStat.mock.invocationCallOrder[0]!).toBeLessThan(storageRead.mock.invocationCallOrder[0]!);
	});

	it('fetches the cached variant metadata before opening its stream', async () => {
		primeKnex(tracker);
		storageExists.mockImplementation(async () => true);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await service.getAsset(VALID_UUID, { transformationParams: { width: 100 } });

		const variant = storageRead.mock.calls[0]![0];
		expect(variant.startsWith('11111111-2222-4333-8444-555555555555__')).toBe(true);
		expect(storageStat).toHaveBeenCalledWith(variant);
		expect(storageStat.mock.invocationCallOrder[0]!).toBeLessThan(storageRead.mock.invocationCallOrder[0]!);
	});

	it('opens no stream when the metadata lookup fails', async () => {
		primeKnex(tracker);
		const statError = new Error('metadata unavailable');
		storageStat.mockRejectedValueOnce(statError);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await expect(service.getAsset(VALID_UUID, { transformationParams: {} })).rejects.toBe(statError);

		expect(storageRead).not.toHaveBeenCalled();
	});

	it('rejects with the read error when the object disappears after its metadata lookup', async () => {
		primeKnex(tracker);
		const readError = new Error('object not found');
		storageRead.mockRejectedValueOnce(readError);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await expect(service.getAsset(VALID_UUID, { transformationParams: {} })).rejects.toBe(readError);

		expect(storageStat).toHaveBeenCalledTimes(1);
	});

	it('returns the metadata observed before the stream was opened', async () => {
		primeKnex(tracker);
		const observed = { size: 2048, modified: new Date('2026-11-10T00:00:00.000Z') };
		storageStat.mockResolvedValueOnce(observed);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.getAsset(VALID_UUID, { transformationParams: {} });

		expect(result.stat).toBe(observed);
	});
});

describe('AssetsService.getAsset byte ranges', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;
	const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

	const adminAccountability: Accountability = {
		user: 'admin-uuid',
		role: 'role-uuid',
		admin: true,
		app: true,
		ip: '127.0.0.1',
		permissions: [],
	};

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	beforeEach(() => {
		storageRead.mockReset().mockResolvedValue(Readable.from([]));
		storageStat.mockReset().mockResolvedValue({ size: 1024, modified: new Date('2026-05-13T00:00:00.000Z') });
		storageExists.mockReset().mockResolvedValue(true);
		checkAccessSpy.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		tracker.reset();
	});

	it.each([
		['a bounded range', { start: 1, end: 4 }, { start: 1, end: 4 }],
		['an open range', { start: 1000, end: undefined }, { start: 1000, end: 1023 }],
		['a suffix', { start: undefined, end: 6 }, { start: 1018, end: 1023 }],
		['a suffix longer than the file', { start: undefined, end: 5000 }, { start: 0, end: 1023 }],
		['the first byte', { start: 0, end: 0 }, { start: 0, end: 0 }],
		['a middle byte', { start: 5, end: 5 }, { start: 5, end: 5 }],
		['the last byte', { start: 1023, end: 1023 }, { start: 1023, end: 1023 }],
		['an end past the file', { start: 1000, end: 9999 }, { start: 1000, end: 1023 }],
		['a negative start', { start: -1, end: 4 }, { start: 0, end: 4 }],
	])('reads %s within the stored size', async (_label, requested, applied) => {
		primeKnex(tracker, makeFileRow({ type: 'text/plain', filesize: null }));
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.getAsset(VALID_UUID, { transformationParams: {} }, Object.freeze({ ...requested }));

		expect(result.range).toEqual(applied);
		expect(result.transformed).toBe(false);
		expect(storageRead).toHaveBeenCalledWith(FILE_DISK_NAME, applied);
	});

	it('serves a cached derivative whole whatever the range', async () => {
		primeKnex(tracker);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.getAsset(
			VALID_UUID,
			{ transformationParams: { width: 100 } },
			{ start: 99999, end: undefined }
		);

		expect(result.range).toBeUndefined();
		expect(result.transformed).toBe(true);
		expect(storageRead).toHaveBeenCalledTimes(1);
		expect(storageRead.mock.calls[0]![0]).not.toBe(FILE_DISK_NAME);
		expect(storageRead.mock.calls[0]).toHaveLength(1);
	});

	it.each([
		['a start at the end of the file', { start: 1024, end: undefined }],
		['an empty suffix', { start: undefined, end: 0 }],
		['a negative suffix', { start: undefined, end: -1 }],
		['a negative end', { start: -5, end: -1 }],
		['no bounds', { start: undefined, end: undefined }],
		['an end before its start', { start: 5, end: 4 }],
	])('refuses %s with the stored size and opens nothing', async (_label, requested) => {
		primeKnex(tracker, makeFileRow({ type: 'text/plain' }));
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const failure = await service
			.getAsset(VALID_UUID, { transformationParams: {} }, requested)
			.catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(RangeNotSatisfiableException);
		expect((failure as RangeNotSatisfiableException).extensions).toEqual({ size: 1024 });
		expect(storageRead).not.toHaveBeenCalled();
	});

	it('serves an empty file whole', async () => {
		primeKnex(tracker, makeFileRow({ type: 'text/plain', filesize: 0 }));
		storageStat.mockResolvedValue({ size: 0, modified: new Date('2026-05-13T00:00:00.000Z') });
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.getAsset(VALID_UUID, { transformationParams: {} }, { start: undefined, end: 1 });

		expect(result.range).toBeUndefined();
		expect(storageRead).toHaveBeenCalledWith(FILE_DISK_NAME, undefined);
	});
});

describe('AssetsService without a transformation', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;
	const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

	const adminAccountability: Accountability = {
		user: 'admin-uuid',
		role: 'role-uuid',
		admin: true,
		app: true,
		ip: '127.0.0.1',
		permissions: [],
	};

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	beforeEach(() => {
		storageRead.mockReset().mockResolvedValue(Readable.from([]));
		storageStat.mockReset().mockResolvedValue({ size: 1024, modified: new Date('2026-05-13T00:00:00.000Z') });
		storageExists.mockReset().mockResolvedValue(true);
		checkAccessSpy.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		tracker.reset();
	});

	it('reads the original of an image', async () => {
		primeKnex(tracker);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.getAsset(VALID_UUID);

		expect(result.transformed).toBe(false);
		expect(storageRead.mock.calls).toEqual([[FILE_DISK_NAME, undefined]]);
	});

	it('stats the original of an image', async () => {
		primeKnex(tracker);
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.statAsset(VALID_UUID);

		expect(result.transformed).toBe(false);
		expect(storageStat).toHaveBeenCalledWith(FILE_DISK_NAME);
	});

	it.each(['getAsset', 'statAsset'] as const)(
		'refuses %s for a caller without read access before touching storage',
		async (method) => {
			primeKnex(tracker);
			checkAccessSpy.mockRejectedValue(new ForbiddenException());

			const service = new AssetsService({
				knex: db,
				accountability: { ...adminAccountability, user: 'user-uuid', admin: false },
				schema,
			});

			await expect(service[method](VALID_UUID)).rejects.toBeInstanceOf(ForbiddenException);

			expect(checkAccessSpy).toHaveBeenCalledWith('read', 'directus_files', VALID_UUID);
			expect(storageExists).not.toHaveBeenCalled();
			expect(storageStat).not.toHaveBeenCalled();
			expect(storageRead).not.toHaveBeenCalled();
		}
	);
});

describe('AssetsService.getAsset uncached-transform pipeline (GHSA-j8xj-7jff-46mx)', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;
	const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

	const adminAccountability: Accountability = {
		user: 'admin-uuid',
		role: 'role-uuid',
		admin: true,
		app: true,
		ip: '127.0.0.1',
		permissions: [],
	};

	function sourceStream(content = 'source'): Readable {
		return Readable.from([Buffer.from(content)], { objectMode: false });
	}

	function failingStream(error: Error): Readable {
		return new Readable({
			read() {
				this.destroy(error);
			},
		});
	}

	/** A source that sends one chunk, then fails. */
	function partlyFailingStream(error: Error): Readable {
		let sent = false;

		return new Readable({
			read() {
				if (sent) {
					this.destroy(error);
					return;
				}

				sent = true;
				this.push(Buffer.from('partial source'));
			},
		});
	}

	function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
		let resolve!: (value: T) => void;
		const promise = new Promise<T>((done) => (resolve = done));
		return { promise, resolve };
	}

	function requestTransform(service: AssetsService) {
		return service.getAsset(VALID_UUID, { transformationParams: { width: 100 } });
	}

	function sourceHeader(width: number, height: number) {
		return { width, height, autoOrient: { width, height } };
	}

	const maxDimension = () => Number(env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION']);

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	beforeEach(() => {
		storageRead.mockReset().mockImplementation(async () => sourceStream());
		storageStat.mockReset().mockResolvedValue({ size: 1024, modified: new Date('2026-05-13T00:00:00.000Z') });
		storageWrite.mockReset().mockResolvedValue(undefined);
		checkAccessSpy.mockReset().mockResolvedValue(undefined);
		storageExists.mockReset().mockImplementation(async (name: string) => name === FILE_DISK_NAME);
		sharpFactory.mockClear();
		sharpInstance.timeout.mockClear();
		sharpInstance.rotate.mockClear();
		sharpInstance.resize.mockClear();
		sharpInstance.toFormat.mockClear();
		sharpInstance.blur.mockClear();
		sharpInstance.metadata.mockReset().mockResolvedValue(sourceHeader(800, 600));
		sharpInstance.toBuffer.mockReset().mockResolvedValue(Buffer.from('transformed'));
		storageMove.mockReset().mockResolvedValue(undefined);
		storageDelete.mockReset().mockResolvedValue(undefined);
		loggerErrorSpy.mockReset();
		loggerWarnSpy.mockReset();
		primeKnex(tracker);

		// The default file row is stored in "s3", so these tests write it once, whatever the environment sets.
		configureDriver('s3', 's3');
	});

	afterEach(() => {
		tracker.reset();

		for (const [key, value] of configuredDrivers) {
			if (value === undefined) delete env[key];
			else env[key] = value;
		}

		configuredDrivers.clear();
	});

	const configuredDrivers = new Map<string, unknown>();

	/** Sets a storage location's configured driver until the end of the test. */
	function configureDriver(location: string, driver: string) {
		const key = `STORAGE_${location.toUpperCase()}_DRIVER`;
		if (!configuredDrivers.has(key)) configuredDrivers.set(key, env[key]);
		env[key] = driver;
	}

	/** Serves the file from the given storage location. */
	function storeIn(location: string) {
		tracker.reset();
		primeKnex(tracker, makeFileRow({ storage: location }));
	}

	/** Checks that a name is the file id, a UUID and the temporary suffix. */
	function expectTemporaryName(name: string) {
		const unique = name.slice(`${VALID_UUID}.`.length, -'.partial'.length);
		expect(name).toBe(`${VALID_UUID}.${unique}.partial`);
		expect(unique).toHaveLength(36);
	}

	it('does not open the source read stream when a transform method throws on apply', async () => {
		sharpInstance.resize.mockImplementationOnce(() => {
			throw new Error('sharp: bad resize args');
		});

		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await expect(requestTransform(service)).rejects.toThrow(/bad resize args/);

		expect(storageRead).not.toHaveBeenCalled();
	});

	it('reads the source and the new derivative whole when a range is requested', async () => {
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		const result = await service.getAsset(
			VALID_UUID,
			{ transformationParams: { width: 100 } },
			{ start: 99999, end: undefined }
		);

		expect(storageRead.mock.calls).toEqual([[FILE_DISK_NAME], [storageWrite.mock.calls[0]![0]]]);
		expect(storageWrite.mock.calls[0]![0]).not.toBe(FILE_DISK_NAME);
		expect(result.range).toBeUndefined();
		expect(result.transformed).toBe(true);
	});

	it('transforms the whole source and writes the result (regression)', async () => {
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await requestTransform(service);

		expect(storageRead.mock.calls[0]![0]).toBe(FILE_DISK_NAME);

		expect(sharpFactory).toHaveBeenLastCalledWith(
			Buffer.from('source'),
			expect.objectContaining({ sequentialRead: true })
		);

		expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(1);
		expect(storageWrite).toHaveBeenCalledTimes(1);
		expect(await buffer(storageWrite.mock.calls[0]![1])).toEqual(Buffer.from('transformed'));
	});

	it('fetches the generated variant metadata before opening its stream', async () => {
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await requestTransform(service);

		const variant = storageWrite.mock.calls[0]![0];
		const variantRead = storageRead.mock.calls.findIndex((call) => call[0] === variant);
		expect(variantRead).toBeGreaterThan(0);
		expect(storageStat).toHaveBeenCalledWith(variant);
		expect(storageStat.mock.invocationCallOrder[0]!).toBeLessThan(storageRead.mock.invocationCallOrder[variantRead]!);
	});

	it('logs a source stream error, rejects with it, and writes nothing', async () => {
		const readErr = new Error('s3 stream dropped');
		storageRead.mockReset().mockResolvedValueOnce(failingStream(readErr));
		const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

		await expect(requestTransform(service)).rejects.toThrow(/s3 stream dropped/);

		expect(loggerErrorSpy).toHaveBeenCalledWith(readErr, expect.stringContaining(VALID_UUID));
		expect(sharpInstance.toBuffer).not.toHaveBeenCalled();
		expect(storageWrite).not.toHaveBeenCalled();
	});

	describe('size limit', () => {
		it('rejects a source whose header exceeds the limit when the stored row understates it', async () => {
			tracker.reset();
			primeKnex(tracker, makeFileRow({ width: 10, height: 10 }));
			sharpInstance.metadata.mockResolvedValue(sourceHeader(maxDimension() + 1, 10));
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(requestTransform(service)).rejects.toBeInstanceOf(IllegalAssetTransformation);

			expect(sharpInstance.toBuffer).not.toHaveBeenCalled();
			expect(storageWrite).not.toHaveBeenCalled();
		});

		it('computes the output from the header rather than the stored row', async () => {
			tracker.reset();
			primeKnex(tracker, makeFileRow({ width: 10, height: 10 }));
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(
				service.getAsset(VALID_UUID, { transformationParams: { height: maxDimension() } })
			).rejects.toBeInstanceOf(IllegalAssetTransformation);

			expect(sharpInstance.toBuffer).not.toHaveBeenCalled();
		});

		it('rejects a resize whose output would exceed the limit', async () => {
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(
				service.getAsset(VALID_UUID, { transformationParams: { width: maxDimension() + 1 } })
			).rejects.toBeInstanceOf(IllegalAssetTransformation);

			expect(sharpInstance.toBuffer).not.toHaveBeenCalled();
			expect(storageWrite).not.toHaveBeenCalled();
		});

		it('transforms a resize at exactly the limit', async () => {
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await service.getAsset(VALID_UUID, { transformationParams: { width: maxDimension() } });

			expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(1);
			expect(storageWrite).toHaveBeenCalledTimes(1);
		});

		it('transforms an inside resize at exactly the limit when the scale is inexact', async () => {
			const configured = env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION'];
			env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION'] = 1000;
			sharpInstance.metadata.mockResolvedValue(sourceHeader(15, 14));

			try {
				tracker.reset();
				primeKnex(tracker, makeFileRow({ width: 15, height: 14 }));
				const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

				await service.getAsset(VALID_UUID, { transformationParams: { width: 1000, height: 1000, fit: 'inside' } });

				expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(1);
			} finally {
				env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION'] = configured;
			}
		});

		it('reads the header without the pixel limit and transforms with it', async () => {
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await requestTransform(service);

			expect(sharpFactory).toHaveBeenCalledWith(
				Buffer.from('source'),
				expect.objectContaining({ limitInputPixels: false })
			);

			expect(sharpFactory).toHaveBeenLastCalledWith(
				Buffer.from('source'),
				expect.objectContaining({ limitInputPixels: Math.pow(maxDimension(), 2) })
			);
		});

		it('checks only the source for advanced transformations', async () => {
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await service.getAsset(VALID_UUID, {
				transformationParams: { width: maxDimension() + 1, transforms: [['blur', 1]] },
			});

			expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(1);
		});

		it('serves a cached derivative without reading the header', async () => {
			storageExists.mockImplementation(async () => true);
			sharpInstance.metadata.mockResolvedValue(sourceHeader(maxDimension() + 1, 10));
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(requestTransform(service)).resolves.toBeDefined();

			expect(sharpFactory).not.toHaveBeenCalled();
		});
	});

	describe('admission', () => {
		let configuredLimit: unknown;

		beforeEach(() => {
			configuredLimit = env['ASSETS_TRANSFORM_MAX_CONCURRENT'];
			env['ASSETS_TRANSFORM_MAX_CONCURRENT'] = 2;
		});

		afterEach(() => {
			env['ASSETS_TRANSFORM_MAX_CONCURRENT'] = configuredLimit;
		});

		it('admits no more transforms than the setting until one finishes', async () => {
			const first = deferred<Buffer>();
			const second = deferred<Buffer>();
			sharpInstance.toBuffer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			const running = [requestTransform(service), requestTransform(service)];
			await vi.waitFor(() => expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(2));

			await expect(requestTransform(service)).rejects.toBeInstanceOf(ServiceUnavailableException);

			first.resolve(Buffer.from('a'));
			await running[0];

			await expect(requestTransform(service)).resolves.toBeDefined();

			second.resolve(Buffer.from('b'));
			await running[1];
		});

		it.each<[string, () => void, RegExp]>([
			[
				'a transform argument error',
				() =>
					sharpInstance.resize.mockImplementationOnce(() => {
						throw new Error('bad resize args');
					}),
				/bad resize args/,
			],
			['a source read failure', () => storageRead.mockRejectedValueOnce(new Error('source missing')), /source missing/],
			[
				'an oversized source header',
				() => sharpInstance.metadata.mockResolvedValueOnce(sourceHeader(maxDimension() + 1, 10)),
				/too large/,
			],
			[
				'a source stream error',
				() => storageRead.mockResolvedValueOnce(failingStream(new Error('stream dropped'))),
				/stream dropped/,
			],
			[
				'a transform failure or timeout',
				() => sharpInstance.toBuffer.mockRejectedValueOnce(new Error('sharp: timeout')),
				/sharp: timeout/,
			],
			['a storage write failure', () => storageWrite.mockRejectedValueOnce(new Error('write failed')), /write failed/],
		])('releases the slot after %s', async (_label, fail, message) => {
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			for (let attempt = 0; attempt < 3; attempt++) {
				fail();
				await expect(requestTransform(service)).rejects.toThrow(message);
			}

			await expect(requestTransform(service)).resolves.toBeDefined();
		});
	});

	describe('publishing a generated preview', () => {
		it('writes a preview on local storage under a temporary name, then moves it into place', async () => {
			configureDriver('local', 'local');
			storeIn('local');
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await requestTransform(service);

			const temporary = storageWrite.mock.calls[0]![0];
			expectTemporaryName(temporary);
			expect(await buffer(storageWrite.mock.calls[0]![1])).toEqual(Buffer.from('transformed'));

			const [moved, preview] = storageMove.mock.calls[0]!;
			expect(moved).toBe(temporary);
			expect(preview.startsWith(`${VALID_UUID}__`)).toBe(true);

			const previewStat = storageStat.mock.calls.findIndex((call) => call[0] === preview);
			expect(storageMove.mock.invocationCallOrder[0]!).toBeLessThan(storageStat.mock.invocationCallOrder[previewStat]!);
			expect(storageRead).toHaveBeenLastCalledWith(preview);
			expect(storageDelete).not.toHaveBeenCalled();
		});

		it('uses a different temporary name for each request', async () => {
			configureDriver('local', 'local');
			storeIn('local');
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await requestTransform(service);
			await requestTransform(service);

			expect(storageWrite.mock.calls[0]![0]).not.toBe(storageWrite.mock.calls[1]![0]);
		});

		it('writes a preview on other storage once, under its own name', async () => {
			configureDriver('s3', 's3');
			storeIn('s3');
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await requestTransform(service);

			expect(storageWrite).toHaveBeenCalledTimes(1);
			expect(storageWrite.mock.calls[0]![0].startsWith(`${VALID_UUID}__`)).toBe(true);
			expect(storageMove).not.toHaveBeenCalled();
		});

		it.each([
			['MeDia', 'local', 1],
			['local', 's3', 0],
		])(
			'follows the configured driver, not the name, for a location named %s using %s',
			async (location, driver, moves) => {
				configureDriver(location, driver);
				storeIn(location);
				const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

				await requestTransform(service);

				expect(storageMove).toHaveBeenCalledTimes(moves);
			}
		);
	});

	describe('a failed preview with a limit of one', () => {
		let configuredLimit: unknown;

		beforeEach(() => {
			configuredLimit = env['ASSETS_TRANSFORM_MAX_CONCURRENT'];
			env['ASSETS_TRANSFORM_MAX_CONCURRENT'] = 1;
		});

		afterEach(() => {
			env['ASSETS_TRANSFORM_MAX_CONCURRENT'] = configuredLimit;
		});

		/** Returns whether the source stream of the first transformation was released. */
		async function firstSourceReleased() {
			return (await storageRead.mock.results[0]!.value).destroyed;
		}

		it('reports a timed-out transformation as unavailable, caches nothing, and admits the next transformation', async () => {
			sharpInstance.toBuffer.mockRejectedValueOnce(
				new Error('timeout: 25% complete\nVipsImage: killed for image "temp-1"')
			);

			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			const failure = await requestTransform(service).catch((error: unknown) => error);

			expect(failure).toBeInstanceOf(ServiceUnavailableException);

			expect(failure).toMatchObject({
				message: 'The image transformation took too long.',
				status: 503,
				extensions: { service: 'files' },
			});

			expect(storageWrite).not.toHaveBeenCalled();
			expect(await firstSourceReleased()).toBe(true);
			await expect(requestTransform(service)).resolves.toBeDefined();
		});

		it.each<[string, () => Error]>([
			[
				'an image that sharp cannot read',
				() => {
					const error = new Error('Input buffer contains unsupported image format');
					sharpInstance.toBuffer.mockRejectedValueOnce(error);
					return error;
				},
			],
			[
				'a source read that fails partway',
				() => {
					const error = new Error('source read failed');
					storageRead.mockResolvedValueOnce(partlyFailingStream(error));
					return error;
				},
			],
		])('passes %s through unchanged, caches nothing, and admits the next transformation', async (_kind, fail) => {
			const failure = fail();
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(requestTransform(service)).rejects.toBe(failure);

			expect(storageWrite).not.toHaveBeenCalled();
			expect(await firstSourceReleased()).toBe(true);
			await expect(requestTransform(service)).resolves.toBeDefined();
		});

		it.each([
			['writing', (error: Error) => storageWrite.mockRejectedValueOnce(error)],
			['moving', (error: Error) => storageMove.mockRejectedValueOnce(error)],
		])(
			'deletes only the temporary preview on local storage when %s fails, and admits the next transformation',
			async (_step, fail) => {
				configureDriver('local', 'local');
				storeIn('local');
				const failure = new Error('storage failed');
				const cleanupFailure = new Error('delete failed');
				fail(failure);
				storageDelete.mockRejectedValueOnce(cleanupFailure);
				const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

				await expect(requestTransform(service)).rejects.toBe(failure);

				const temporary = storageWrite.mock.calls[0]![0];
				expectTemporaryName(temporary);
				expect(storageDelete.mock.calls).toEqual([[temporary]]);
				expect(loggerWarnSpy).toHaveBeenCalledWith(cleanupFailure, expect.stringContaining(temporary));
				expect(storageStat).not.toHaveBeenCalledWith(expect.stringContaining('__'));
				expect(await firstSourceReleased()).toBe(true);

				await expect(requestTransform(service)).resolves.toBeDefined();
				expect(storageDelete).toHaveBeenCalledTimes(1);
			}
		);

		it('deletes nothing when a preview write to other storage fails, and admits the next transformation', async () => {
			configureDriver('s3', 's3');
			storeIn('s3');
			const failure = new Error('write failed');
			storageWrite.mockRejectedValueOnce(failure);
			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });

			await expect(requestTransform(service)).rejects.toBe(failure);

			expect(storageDelete).not.toHaveBeenCalled();
			expect(await firstSourceReleased()).toBe(true);
			await expect(requestTransform(service)).resolves.toBeDefined();
		});
	});

	describe('concurrent previews on real local storage', () => {
		let root: string;
		let driver: DriverLocal;
		let configuredLimit: unknown;

		beforeEach(async () => {
			configuredLimit = env['ASSETS_TRANSFORM_MAX_CONCURRENT'];
			env['ASSETS_TRANSFORM_MAX_CONCURRENT'] = 2;
			root = await mkdtemp(join(tmpdir(), 'cairncms-assets-'));
			driver = new DriverLocal({ root });
			locationOverride.driver = driver;
			await writeFile(join(root, FILE_DISK_NAME), 'source');
			configureDriver('local', 'local');
			storeIn('local');
		});

		afterEach(async () => {
			env['ASSETS_TRANSFORM_MAX_CONCURRENT'] = configuredLimit;
			delete locationOverride.driver;
			await rm(root, { recursive: true, force: true });
		});

		it('keeps the complete preview readable while a second request fails to write the same one', async () => {
			const first = deferred<Buffer>();
			const second = deferred<Buffer>();
			sharpInstance.toBuffer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

			const complete = Buffer.alloc(237, 0x41);
			const failure = new Error('disk failed');
			const halfway = deferred<void>();
			const release = deferred<void>();
			const realWrite = driver.write.bind(driver);
			let writes = 0;

			vi.spyOn(driver, 'write').mockImplementation(async (filepath, content) => {
				writes++;
				if (writes === 1) return realWrite(filepath, content);

				// The second write stores 32 bytes, holds until released, then fails.
				const partial = new PassThrough();
				const writing = realWrite(filepath, partial);
				partial.write((await buffer(content)).subarray(0, 32));
				await vi.waitFor(async () => expect((await stat(join(root, filepath))).size).toBe(32));
				halfway.resolve();
				await release.promise;
				partial.destroy(failure);
				return writing;
			});

			const service = new AssetsService({ knex: db, accountability: adminAccountability, schema });
			const started: ReturnType<typeof requestTransform>[] = [];

			try {
				// A takes the first transformation, and B starts only after it, so both find the preview missing.
				const requestA = requestTransform(service);
				started.push(requestA);
				await vi.waitFor(() => expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(1));
				const requestB = requestTransform(service);
				started.push(requestB);
				await vi.waitFor(() => expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(2));

				first.resolve(complete);
				expect(await buffer((await requestA).stream)).toEqual(complete);

				const preview = (await readdir(root)).find((name) => name.startsWith(`${VALID_UUID}__`))!;
				await link(join(root, preview), join(root, 'backup'));

				second.resolve(Buffer.alloc(237, 0x42));
				await halfway.promise;

				expect(await buffer((await requestTransform(service)).stream)).toEqual(complete);

				release.resolve();
				await expect(requestB).rejects.toBe(failure);

				expect(await buffer((await requestTransform(service)).stream)).toEqual(complete);
				expect(await readFile(join(root, 'backup'))).toEqual(complete);
				expect((await readdir(root)).filter((name) => name.endsWith('.partial'))).toEqual([]);
				expect(sharpInstance.toBuffer).toHaveBeenCalledTimes(2);
			} finally {
				first.resolve(complete);
				second.resolve(Buffer.alloc(237, 0x42));
				release.resolve();

				for (const result of await Promise.allSettled(started)) {
					if (result.status === 'fulfilled') result.value.stream.destroy();
				}
			}
		});
	});
});
