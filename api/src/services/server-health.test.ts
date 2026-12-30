import type { Accountability, SchemaOverview } from '@cairncms/types';
import type { Knex } from 'knex';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
	env: {} as Record<string, unknown>,
	storage: { write: vi.fn(), read: vi.fn(), delete: vi.fn() },
	messengerStatus: 'available' as string,
	coordinationEnabled: true,
	coordinationStatus: 'ready' as string,
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	mailer: { verify: vi.fn() },
	noTransport: false,
}));

vi.mock('../env.js', () => ({
	default: new Proxy({}, { get: (_target, prop) => hoisted.env[prop as string] }),
	getEnv: () => hoisted.env,
}));

vi.mock('../logger.js', () => ({ default: hoisted.logger }));

const databaseStub = { client: { pool: { numFree: () => 1, numUsed: () => 0 } } };

vi.mock('../database/index.js', () => ({
	default: vi.fn(() => databaseStub),
	getDatabase: vi.fn(() => databaseStub),
	hasDatabaseConnection: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('../mailer.js', () => ({ default: vi.fn(() => (hoisted.noTransport ? undefined : hoisted.mailer)) }));

vi.mock('../cache.js', () => ({ getCache: vi.fn(() => ({ cache: null })) }));

vi.mock('../storage/index.js', () => ({
	getStorage: vi.fn(() => Promise.resolve({ location: () => hoisted.storage })),
}));

vi.mock('../middleware/rate-limiter-global.js', () => ({ rateLimiterGlobal: {} }));
vi.mock('../middleware/rate-limiter-ip.js', () => ({ rateLimiter: {} }));

vi.mock('../server.js', () => ({ SERVER_ONLINE: true }));
vi.mock('../utils/package.js', () => ({ version: '0.0.0-test' }));
vi.mock('nanoid', () => ({ nanoid: () => 'abcde' }));

vi.mock('../messenger.js', () => ({ getMessengerStatus: () => hoisted.messengerStatus }));

vi.mock('../schedule-coordination.js', () => ({
	isCoordinationEnabled: () => hoisted.coordinationEnabled,
	getScheduleCoordinationStatus: () => hoisted.coordinationStatus,
}));

vi.mock('./settings.js', () => ({
	SettingsService: vi.fn().mockImplementation(function () {
		return { readSingleton: vi.fn() };
	}),
}));

import type { StorageManager } from '@cairncms/storage';
import { getStorage } from '../storage/index.js';
import { UnavailableLocation } from '../storage/unavailable-location.js';
import { ServerService } from './server.js';

const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

function healthFor(accountability: Accountability | null) {
	const service = new ServerService({ knex: {} as Knex, schema, accountability });
	return service.health();
}

beforeEach(() => {
	for (const key of Object.keys(hoisted.env)) delete hoisted.env[key];
	hoisted.env['KEY'] = 'test-key';
	hoisted.env['DB_CLIENT'] = 'postgres';
	hoisted.env['CACHE_ENABLED'] = false;
	hoisted.env['RATE_LIMITER_ENABLED'] = false;
	hoisted.env['RATE_LIMITER_GLOBAL_ENABLED'] = false;
	hoisted.env['STORAGE_LOCATIONS'] = 'local';
	hoisted.env['MESSENGER_STORE'] = 'redis';
	hoisted.messengerStatus = 'available';
	hoisted.coordinationEnabled = true;
	hoisted.coordinationStatus = 'ready';
	hoisted.logger.warn.mockClear();
	hoisted.mailer.verify.mockReset().mockResolvedValue(true);
	hoisted.noTransport = false;
	hoisted.storage.write.mockReset().mockResolvedValue(undefined);
	hoisted.storage.read.mockReset().mockImplementation(() => Promise.resolve(Readable.from(['check'])));
	hoisted.storage.delete.mockReset().mockResolvedValue(undefined);
});

const admin = { admin: true } as Accountability;

describe('ServerService.health messenger check', () => {
	it('reports a warn messenger check and a warn rollup when the messenger is unavailable', async () => {
		hoisted.messengerStatus = 'unavailable';

		const data = await healthFor(admin);

		expect(data['checks']['messenger:status'][0]).toMatchObject({ status: 'warn', componentType: 'messenger' });
		expect(data['status']).toBe('warn');
	});

	it('reports an ok messenger check when the messenger is available', async () => {
		const data = await healthFor(admin);

		expect(data['checks']['messenger:status'][0]).toMatchObject({ status: 'ok', componentType: 'messenger' });
		expect(data['status']).toBe('ok');
	});

	it('emits no messenger check when the messenger store is not redis', async () => {
		hoisted.env['MESSENGER_STORE'] = 'local';
		hoisted.coordinationEnabled = false;

		const data = await healthFor(admin);

		expect(data['checks']).not.toHaveProperty('messenger:status');
	});

	it('promotes the rollup to warn without emitting the threshold-worded log line', async () => {
		hoisted.messengerStatus = 'unavailable';

		const data = await healthFor(admin);

		expect(data['status']).toBe('warn');
		expect(hoisted.logger.warn).not.toHaveBeenCalled();
	});

	it('still logs the threshold-worded warning for a real threshold breach', async () => {
		hoisted.env['DB_HEALTHCHECK_THRESHOLD'] = '-1';

		const data = await healthFor(admin);

		expect(data['status']).toBe('warn');
		expect(hoisted.logger.warn).toHaveBeenCalledTimes(1);
		expect(hoisted.logger.warn.mock.calls[0]![0]).toMatch(/in WARN state, the observed value/);
	});
});

describe('ServerService.health schedule-coordination check', () => {
	it('reports a warn coordination check and a warn rollup when coordination is unavailable', async () => {
		hoisted.coordinationStatus = 'unavailable';

		const data = await healthFor(admin);

		expect(data['checks']['scheduleCoordination:status'][0]).toMatchObject({
			status: 'warn',
			componentType: 'coordination',
		});

		expect(data['status']).toBe('warn');
	});

	it('reports an ok coordination check when coordination is ready', async () => {
		const data = await healthFor(admin);

		expect(data['checks']['scheduleCoordination:status'][0]).toMatchObject({
			status: 'ok',
			componentType: 'coordination',
		});

		expect(data['status']).toBe('ok');
	});

	it('emits no coordination check when coordination is inactive', async () => {
		hoisted.coordinationEnabled = false;

		const data = await healthFor(admin);

		expect(data['checks']).not.toHaveProperty('scheduleCoordination:status');
	});
});

describe('ServerService.health email check', () => {
	it('checks the transport again on every health request', async () => {
		const refused = new Error('connect ECONNREFUSED');
		hoisted.mailer.verify.mockRejectedValueOnce(refused).mockResolvedValueOnce(true);

		const down = await healthFor(admin);
		const up = await healthFor(admin);

		expect(hoisted.mailer.verify).toHaveBeenCalledTimes(2);
		expect(down['checks']['email:connection'][0]).toMatchObject({ status: 'error', componentType: 'email' });
		expect(down['checks']['email:connection'][0].output).toBe(refused);
		expect(up['checks']['email:connection'][0]).toEqual({ status: 'ok', componentType: 'email' });
	});

	it('reports an email error when no transport is configured', async () => {
		hoisted.noTransport = true;

		const data = await healthFor(admin);

		expect(data['checks']['email:connection'][0]).toMatchObject({ status: 'error', componentType: 'email' });
		expect(data['checks']['email:connection'][0].output).toBeInstanceOf(TypeError);
	});
});

describe('ServerService.health storage location list', () => {
	it('checks each name of a spaced list by its trimmed name', async () => {
		hoisted.env['STORAGE_LOCATIONS'] = ['local', ' second'];

		const data = await healthFor(admin);

		expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({ status: 'ok' });
		expect(data['checks']['storage:second:responseTime'][0]).toMatchObject({ status: 'ok' });
		expect(data['checks']).not.toHaveProperty('storage: second:responseTime');
		expect(data['status']).toBe('ok');
	});

	it.each([
		['an empty list', ''],
		['a list of empty entries', ['', '', '']],
	])('reports %s as a failed storage check, and still answers', async (_case, locations) => {
		hoisted.env['STORAGE_LOCATIONS'] = locations;

		const data = await healthFor(admin);

		expect(data['checks']['storage:locations']).toStrictEqual([
			{
				status: 'error',
				componentType: 'objectstore',
				output: "STORAGE_LOCATIONS doesn't start with a valid storage location.",
			},
		]);

		expect(data['status']).toBe('error');
	});

	it.each([
		['an empty first entry', ['', 'local']],
		['a null first entry', [null, 'local']],
	])('reports %s as a failed storage check while still checking the valid names', async (_case, locations) => {
		hoisted.env['STORAGE_LOCATIONS'] = locations;

		const data = await healthFor(admin);

		expect(data['checks']['storage:locations'][0]).toMatchObject({ status: 'error' });
		expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({ status: 'ok' });
		expect(data['status']).toBe('error');
	});

	it('ignores a trailing empty entry', async () => {
		hoisted.env['STORAGE_LOCATIONS'] = ['local', ''];

		const data = await healthFor(admin);

		expect(data['checks']).not.toHaveProperty('storage:locations');
		expect(data['status']).toBe('ok');
	});
});

describe('ServerService.health storage check', () => {
	it('reports ok and removes the probe after reading it', async () => {
		const data = await healthFor(admin);

		expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({
			status: 'ok',
			componentType: 'objectstore',
		});

		expect(hoisted.storage.delete).toHaveBeenCalledWith('health-abcde');
	});

	it('removes the probe when its read fails partway', async () => {
		hoisted.storage.read.mockImplementation(() =>
			Promise.resolve(
				Readable.from(
					(async function* () {
						yield 'ch';
						throw new Error('read interrupted');
					})()
				)
			)
		);

		const data = await healthFor(admin);

		expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({ status: 'error' });
		expect(hoisted.storage.delete).toHaveBeenCalledWith('health-abcde');
	});

	it('removes the probe when its read is rejected', async () => {
		hoisted.storage.read.mockRejectedValue(new Error('read refused'));

		const data = await healthFor(admin);

		expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({ status: 'error' });
		expect(hoisted.storage.delete).toHaveBeenCalledWith('health-abcde');
	});

	it('reports the time to write and read the probe, not the time to remove it', async () => {
		let clock = 1_000;
		const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);

		hoisted.storage.write.mockImplementation(async () => {
			clock += 10;
		});

		hoisted.storage.read.mockImplementation(async () => {
			clock += 20;
			return Readable.from(['check']);
		});

		hoisted.storage.delete.mockImplementation(async () => {
			clock += 5_000;
		});

		try {
			const data = await healthFor(admin);

			expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({ status: 'ok', observedValue: 30 });
			expect(hoisted.storage.delete).toHaveBeenCalledWith('health-abcde');
		} finally {
			now.mockRestore();
		}
	});

	it('reports an unavailable location as an error while the others stay ok', async () => {
		const broken = new UnavailableLocation({
			message: `Storage location "broken" is unavailable: its driver "bogus" doesn't exist.`,
		});

		hoisted.env['STORAGE_LOCATIONS'] = 'local,broken';

		vi.mocked(getStorage).mockResolvedValueOnce({
			location: (name: string) => (name === 'broken' ? broken : hoisted.storage),
		} as unknown as StorageManager);

		const data = await healthFor(admin);

		expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({ status: 'ok' });
		expect(data['checks']['storage:broken:responseTime'][0]).toMatchObject({ status: 'error' });
		expect(data['status']).toBe('error');
	});

	it('reports an error without an unhandled rejection when removing the probe fails', async () => {
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		hoisted.storage.delete.mockRejectedValue(new Error('probe removal failed'));

		try {
			const data = await healthFor(admin);
			await new Promise((resolve) => setImmediate(resolve));

			expect(data['checks']['storage:local:responseTime'][0]).toMatchObject({ status: 'error' });
			expect(data['status']).toBe('error');
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off('unhandledRejection', unhandled);
		}
	});
});

describe('ServerService.health visibility', () => {
	it('returns only the status to a non-admin', async () => {
		hoisted.messengerStatus = 'unavailable';

		const data = await healthFor({ admin: false } as Accountability);

		expect(data).toEqual({ status: 'warn' });
	});

	it('returns the full check detail to an admin', async () => {
		const data = await healthFor(admin);

		expect(data['checks']).toHaveProperty('messenger:status');
		expect(data['checks']).toHaveProperty('scheduleCoordination:status');
	});
});
