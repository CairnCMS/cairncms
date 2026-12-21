import type { Request, Response, NextFunction } from 'express';
import express from 'express';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import http, { type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough, Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VALID_UUID = '11111111-2222-4333-8444-555555555555';

const { getAssetSpy, statAssetSpy, savedSettings } = vi.hoisted(() => ({
	getAssetSpy: vi.fn(),
	statAssetSpy: vi.fn(),
	savedSettings: { row: undefined as Record<string, unknown> | undefined },
}));

vi.mock('../services/assets.js', () => {
	const AssetsService = vi.fn();
	AssetsService.prototype.getAsset = getAssetSpy;
	AssetsService.prototype.statAsset = statAssetSpy;
	return { AssetsService };
});

vi.mock('../services/payload.js', () => {
	const PayloadService = vi.fn();
	PayloadService.prototype.processValues = vi.fn(async () => undefined);
	return { PayloadService, NO_QUERY_ALIASES: Object.freeze({}) };
});

vi.mock('../database/index.js', () => ({
	default: () => ({
		select: () => ({
			from: () => ({
				first: async () => savedSettings.row,
			}),
		}),
	}),
}));

vi.mock('../env.js', () => {
	const MOCK_ENV = {
		ASSETS_CACHE_TTL: '30d',
		ASSETS_TRANSFORM_MAX_OPERATIONS: 5,
		ASSETS_CONTENT_SECURITY_POLICY: {},
		ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION: 6000,
		ASSETS_TRANSFORM_MAX_CONCURRENT: 25,
		ASSETS_TRANSFORM_TIMEOUT: '7500ms',
		ASSETS_INVALID_IMAGE_SENSITIVITY_LEVEL: 'warning',
		REFRESH_TOKEN_COOKIE_NAME: 'cairncms_refresh_token',
	};

	return { default: MOCK_ENV, getEnv: () => MOCK_ENV };
});

vi.mock('../middleware/extract-cookie-session.js', () => ({
	default: (_req: any, _res: any, next: any) => next(),
}));

import assetsRouter from './assets.js';

const ADMIN_ACCOUNTABILITY = {
	user: 'admin-uuid',
	role: 'role-uuid',
	admin: true,
	app: true,
	ip: '127.0.0.1',
	permissions: [],
};

const EMPTY_SCHEMA = { collections: {}, relations: [] };

function settingsSchema(defaults: Record<string, unknown>) {
	const fields = Object.fromEntries(
		Object.entries(defaults).map(([field, defaultValue]) => [field, { field, defaultValue }])
	);

	return { collections: { directus_settings: { fields } }, relations: [] };
}

function buildApp(
	accountability: Record<string, unknown> = ADMIN_ACCOUNTABILITY,
	schema: Record<string, unknown> = EMPTY_SCHEMA
) {
	const app = express();

	app.use((req: Request, _res: Response, next: NextFunction) => {
		(req as any).accountability = accountability;
		(req as any).schema = schema;
		next();
	});

	app.use('/assets', assetsRouter);

	app.use((err: { status?: number; code?: string }, _req: Request, res: Response, _next: NextFunction) => {
		res.status(err.status ?? 500).json({ code: err.code });
	});

	return app;
}

function fakeFile() {
	return {
		id: VALID_UUID,
		filename_disk: `${VALID_UUID}.jpg`,
		filename_download: 'photo.jpg',
		type: 'image/jpeg',
		filesize: 1024,
		width: 800,
		height: 600,
		modified_on: '2026-05-13T00:00:00.000Z',
		storage: 's3',
	};
}

describe('GET/HEAD /assets/:pk (GHSA-rv78-qqrq-73m5)', () => {
	beforeEach(() => {
		savedSettings.row = { storage_asset_presets: [], storage_asset_transform: 'all' };

		getAssetSpy.mockReset().mockResolvedValue({
			stream: Readable.from(Buffer.from('test-body')),
			file: fakeFile(),
			stat: { size: 9 },
		});

		statAssetSpy.mockReset().mockResolvedValue({
			file: fakeFile(),
			stat: { size: 1024 },
		});
	});

	afterEach(() => {
		savedSettings.row = undefined;
		vi.clearAllMocks();
	});

	describe('HEAD request', () => {
		it('does not invoke AssetsService.getAsset', async () => {
			const app = buildApp();

			const res = await request(app).head(`/assets/${VALID_UUID}`);

			expect(res.status).toBe(200);
			expect(getAssetSpy).not.toHaveBeenCalled();
			expect(statAssetSpy).toHaveBeenCalledWith(VALID_UUID, expect.anything());
		});

		it.each(['bytes=1-4', 'bytes=0-0', 'bytes=9999-'])('ignores Range: %s', async (header) => {
			const res = await request(buildApp()).head(`/assets/${VALID_UUID}`).set('Range', header);

			expect(res.status).toBe(200);
			expect(res.headers['content-length']).toBe('1024');
			expect(res.headers['content-range']).toBeUndefined();
			expect(statAssetSpy.mock.calls[0]).toHaveLength(2);
			expect(getAssetSpy).not.toHaveBeenCalled();
		});

		it('omits Content-Length when statAsset returns stat: null (uncached transform)', async () => {
			statAssetSpy.mockResolvedValue({
				file: { ...fakeFile(), type: 'image/avif' },
				stat: null,
			});

			const app = buildApp();
			const res = await request(app).head(`/assets/${VALID_UUID}?width=313&format=avif`);

			expect(res.status).toBe(200);
			expect(res.headers['content-length']).toBeUndefined();
			expect(res.headers['content-type']).toBe('image/avif');
			expect(getAssetSpy).not.toHaveBeenCalled();
		});
	});

	describe('GET request (regression)', () => {
		it('invokes AssetsService.getAsset', async () => {
			const app = buildApp();

			const res = await request(app).get(`/assets/${VALID_UUID}`);

			expect(res.status).toBe(200);
			expect(getAssetSpy).toHaveBeenCalledWith(VALID_UUID, expect.anything(), undefined);
			expect(statAssetSpy).not.toHaveBeenCalled();
		});
	});

	describe('transformation set threading', () => {
		const expectedSet = {
			transformationParams: { format: 'auto', width: '100' },
			acceptFormat: 'avif',
		};

		it('passes the resolved TransformationSet to statAsset on HEAD', async () => {
			const app = buildApp();

			await request(app).head(`/assets/${VALID_UUID}?format=auto&width=100`).set('Accept', 'image/avif');

			expect(statAssetSpy).toHaveBeenCalledWith(VALID_UUID, expectedSet);
		});

		it('passes the identical TransformationSet to getAsset on GET', async () => {
			const app = buildApp();

			await request(app).get(`/assets/${VALID_UUID}?format=auto&width=100`).set('Accept', 'image/avif');

			expect(getAssetSpy).toHaveBeenCalledWith(VALID_UUID, expectedSet, undefined);
		});

		it('leaves acceptFormat undefined when the client advertises no modern format', async () => {
			const app = buildApp();

			await request(app).get(`/assets/${VALID_UUID}?format=auto`).set('Accept', '*/*');

			expect(getAssetSpy).toHaveBeenCalledWith(
				VALID_UUID,
				{ transformationParams: { format: 'auto' }, acceptFormat: undefined },
				undefined
			);
		});

		it('adds Accept to the Vary header on auto-format requests', async () => {
			const app = buildApp();

			const res = await request(app).get(`/assets/${VALID_UUID}?format=auto`).set('Accept', '*/*');

			expect(res.headers['vary']).toContain('Accept');
		});
	});
});

describe('GET /assets/:pk stream ownership', () => {
	beforeEach(() => {
		savedSettings.row = { storage_asset_presets: [], storage_asset_transform: 'all' };
	});

	afterEach(() => {
		savedSettings.row = undefined;
		vi.clearAllMocks();
	});

	it('destroys the asset stream when the response headers cannot be set', async () => {
		const stream = new PassThrough();

		getAssetSpy.mockReset().mockResolvedValue({
			stream,
			file: { ...fakeFile(), type: 'image/png\u0001' },
			stat: { size: 9 },
		});

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`);

		expect(res.status).toBe(500);
		expect(stream.destroyed).toBe(true);
	});

	it('ends the response when the asset stream fails after data was sent', async () => {
		let reads = 0;

		const stream = new Readable({
			read() {
				reads++;

				if (reads === 1) {
					this.push(Buffer.from('partial'));
				} else {
					setImmediate(() => this.destroy(new Error('storage connection lost')));
				}
			},
		});

		getAssetSpy.mockReset().mockResolvedValue({ stream, file: fakeFile(), stat: { size: 1024 } });

		const outcome = await request(buildApp())
			.get(`/assets/${VALID_UUID}`)
			.timeout(2000)
			.then(
				() => 'completed',
				(error) => {
					if (error.timeout) return 'timed out';
					if (error.code === 'ECONNRESET' && error.message === 'aborted') return 'aborted';
					return `failed: ${error.name}: ${error.message}`;
				}
			);

		expect(outcome).toBe('aborted');
	});

	it('returns the structured error when the asset stream fails before any data', async () => {
		const stream = new Readable({
			read() {
				this.destroy(new Error('storage read failed'));
			},
		});

		getAssetSpy.mockReset().mockResolvedValue({ stream, file: fakeFile(), stat: { size: 9 } });

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`);

		expect(res.status).toBe(500);
		expect(res.body.errors[0].extensions.code).toBe('INTERNAL_SERVER_ERROR');
	});

	it('drops the range and download headers from the error when a ranged stream fails before any data', async () => {
		const stream = new Readable({
			read() {
				this.destroy(new Error('storage read failed'));
			},
		});

		getAssetSpy.mockReset().mockResolvedValue({
			stream,
			file: fakeFile(),
			stat: { size: 1024 },
			range: { start: 0, end: 99 },
		});

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`).set('Range', 'bytes=0-99');

		expect(res.status).toBe(500);
		expect(res.body.errors[0].extensions.code).toBe('INTERNAL_SERVER_ERROR');
		expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
		expect(res.headers['content-length']).toBe(String(Buffer.byteLength(res.text)));
		expect(res.headers).not.toHaveProperty('content-range');
		expect(res.headers).not.toHaveProperty('content-disposition');
		expect(res.headers).not.toHaveProperty('cache-control');
		expect(res.headers['accept-ranges']).toBe('bytes');
	});

	it('serves the asset body on success', async () => {
		getAssetSpy.mockReset().mockResolvedValue({
			stream: Readable.from(Buffer.from('test-body')),
			file: { ...fakeFile(), type: 'text/plain' },
			stat: { size: 9 },
		});

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`);

		expect(res.status).toBe(200);
		expect(res.text).toBe('test-body');
	});

	it('serves a ranged download through the same stream', async () => {
		getAssetSpy.mockReset().mockResolvedValue({
			stream: Readable.from(Buffer.from('BCDE')),
			file: { ...fakeFile(), type: 'text/plain' },
			stat: { size: 9 },
			range: { start: 1, end: 4 },
		});

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`).set('Range', 'bytes=1-4');

		expect(res.status).toBe(206);
		expect(res.headers['content-range']).toBe('bytes 1-4/9');
		expect(res.text).toBe('BCDE');
	});
});

describe('GET /assets/:pk streaming to a client over a real connection', () => {
	const TOTAL = 64 * 1024 * 1024;
	const CHUNK = 64 * 1024;
	const pattern = Buffer.from(Array.from({ length: CHUNK + 251 }, (_, index) => index % 251));

	/** A 64 MiB source of a known byte pattern that counts the bytes it has produced. */
	function countingSource() {
		const state = { produced: 0 };

		const stream = new Readable({
			read() {
				if (state.produced >= TOTAL) {
					this.push(null);
					return;
				}

				const size = Math.min(CHUNK, TOTAL - state.produced);
				const offset = state.produced % 251;
				state.produced += size;
				this.push(pattern.subarray(offset, offset + size));
			},
		});

		return { stream, state };
	}

	function expectedDigest() {
		const hash = createHash('sha256');

		for (let produced = 0; produced < TOTAL; produced += CHUNK) {
			const offset = produced % 251;
			hash.update(pattern.subarray(offset, offset + Math.min(CHUNK, TOTAL - produced)));
		}

		return hash.digest('hex');
	}

	/** Resolves with the value once it has stopped changing for the given time. */
	async function settled(read: () => number, quietMs: number) {
		let last = read();
		let since = Date.now();

		while (Date.now() - since < quietMs) {
			await sleep(25);
			const now = read();

			if (now !== last) {
				last = now;
				since = Date.now();
			}
		}

		return last;
	}

	let server: Server | undefined;

	async function listen() {
		server = buildApp().listen(0, '127.0.0.1');
		await once(server, 'listening');
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}/assets/${VALID_UUID}`;
	}

	function get(url: string) {
		const req = http.get(url);
		req.on('error', () => undefined);
		return { req, response: once(req, 'response').then(([response]) => response as IncomingMessage) };
	}

	beforeEach(() => {
		savedSettings.row = { storage_asset_presets: [], storage_asset_transform: 'all' };
	});

	afterEach(async () => {
		savedSettings.row = undefined;
		vi.clearAllMocks();
		server?.closeAllConnections();
		await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
		server = undefined;
	});

	it('stops reading the source when the client disconnects', async () => {
		const { stream, state } = countingSource();

		getAssetSpy.mockReset().mockResolvedValue({
			stream,
			file: { ...fakeFile(), type: 'application/octet-stream' },
			stat: { size: TOTAL },
		});

		const { req, response } = get(await listen());
		const res = await response;

		await once(res, 'data');
		req.destroy();

		await vi.waitFor(() => expect(stream.destroyed).toBe(true), { timeout: 500 });
		expect(state.produced).toBeLessThan(TOTAL);
	});

	it('reads the source only as fast as the client takes it, then sends every byte', async () => {
		const { stream, state } = countingSource();

		getAssetSpy.mockReset().mockResolvedValue({
			stream,
			file: { ...fakeFile(), type: 'application/octet-stream' },
			stat: { size: TOTAL },
		});

		const { response } = get(await listen());
		const res = await response;

		const pausedAt = await settled(() => state.produced, 250);
		await sleep(500);

		expect(state.produced).toBe(pausedAt);
		expect(pausedAt).toBeLessThan(TOTAL);
		expect(stream.readableFlowing).toBe(false);

		const hash = createHash('sha256');
		res.on('data', (chunk: Buffer) => hash.update(chunk));
		await once(res, 'end');

		expect(state.produced).toBe(TOTAL);
		expect(hash.digest('hex')).toBe(expectedDigest());
	});
});

describe('GET /assets/:pk allowed transformations with an empty transforms list', () => {
	const thumbPreset = { key: 'thumb', width: 100, height: 100, fit: 'cover' };

	beforeEach(() => {
		getAssetSpy.mockReset().mockResolvedValue({
			stream: Readable.from(Buffer.from('test-body')),
			file: fakeFile(),
			stat: { size: 9 },
		});
	});

	afterEach(() => {
		savedSettings.row = undefined;
		vi.clearAllMocks();
	});

	function useTransformMode(mode: string) {
		savedSettings.row = { storage_asset_presets: [thumbPreset], storage_asset_transform: mode };
	}

	it.each(['presets', 'none'])('rejects width with an empty transforms list under %s', async (mode) => {
		useTransformMode(mode);

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?width=100&transforms=[]`);

		expect(res.status).toBe(400);
		expect(res.body).toEqual({ code: 'INVALID_QUERY' });
		expect(getAssetSpy).not.toHaveBeenCalled();
	});

	it.each(['presets', 'none'])('serves the original for a bare empty transforms list under %s', async (mode) => {
		useTransformMode(mode);

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?transforms=[]`);

		expect(res.status).toBe(200);
		expect(getAssetSpy).toHaveBeenCalledTimes(1);

		const { transformationParams } = getAssetSpy.mock.calls[0]![1];
		expect(transformationParams.width).toBeUndefined();
		expect(transformationParams.height).toBeUndefined();
		expect(transformationParams.transforms ?? []).toEqual([]);
	});

	it('rejects width without a transforms list under presets', async () => {
		useTransformMode('presets');

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?width=100`);

		expect(res.status).toBe(400);
		expect(res.body).toEqual({ code: 'INVALID_QUERY' });
		expect(getAssetSpy).not.toHaveBeenCalled();
	});

	it('serves a configured preset key under presets', async () => {
		useTransformMode('presets');

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?key=thumb`);

		expect(res.status).toBe(200);

		expect(getAssetSpy).toHaveBeenCalledWith(
			VALID_UUID,
			expect.objectContaining({ transformationParams: thumbPreset }),
			undefined
		);
	});

	it('still passes width with an empty transforms list under all', async () => {
		useTransformMode('all');

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?width=100&transforms=[]`);

		expect(res.status).toBe(200);
		expect(getAssetSpy).toHaveBeenCalledTimes(1);
		expect(getAssetSpy.mock.calls[0]![1].transformationParams.width).toBe('100');
	});
});

describe('GET /assets/:pk advanced transformations', () => {
	const thumbPreset = { key: 'thumb', width: 100, height: 100, fit: 'cover' };
	const blur = `transforms=${encodeURIComponent(JSON.stringify([['blur', 1]]))}`;

	const ANONYMOUS = { user: null, role: null, admin: false, app: false, ip: '127.0.0.1' };
	const SHARE = { ...ANONYMOUS, role: 'share-role-uuid', share: 'share-uuid', share_scope: {} };
	const API_USER = { user: 'user-uuid', role: 'api-role-uuid', admin: false, app: false, ip: '127.0.0.1' };

	beforeEach(() => {
		getAssetSpy.mockReset().mockResolvedValue({
			stream: Readable.from(Buffer.from('test-body')),
			file: fakeFile(),
			stat: { size: 9 },
		});
	});

	afterEach(() => {
		savedSettings.row = undefined;
		vi.clearAllMocks();
	});

	function useSettings(mode: string, publicTransforms: unknown) {
		savedSettings.row = {
			storage_asset_presets: [thumbPreset],
			storage_asset_transform: mode,
			storage_asset_public_transforms: publicTransforms,
		};
	}

	it.each([
		['an anonymous caller', ANONYMOUS],
		['a share link', SHARE],
	])('rejects them for %s when public advanced transformations are off', async (_label, accountability) => {
		useSettings('all', false);

		const res = await request(buildApp(accountability)).get(`/assets/${VALID_UUID}?${blur}`);

		expect(res.status).toBe(400);
		expect(res.body).toEqual({ code: 'INVALID_QUERY' });
		expect(getAssetSpy).not.toHaveBeenCalled();
	});

	it('rejects them for an anonymous caller when no settings row exists and the schema allows all', async () => {
		const schema = settingsSchema({ storage_asset_transform: 'all' });

		const res = await request(buildApp(ANONYMOUS, schema)).get(`/assets/${VALID_UUID}?${blur}`);

		expect(res.status).toBe(400);
		expect(res.body).toEqual({ code: 'INVALID_QUERY' });
		expect(getAssetSpy).not.toHaveBeenCalled();
	});

	it('follows the schema default for public advanced transformations when no settings row exists', async () => {
		const schema = settingsSchema({ storage_asset_transform: 'all', storage_asset_public_transforms: true });

		const res = await request(buildApp(ANONYMOUS, schema)).get(`/assets/${VALID_UUID}?${blur}`);

		expect(res.status).toBe(200);
		expect(getAssetSpy).toHaveBeenCalledTimes(1);
	});

	it.each([
		['resize parameters', 'width=100'],
		['a configured preset', 'key=thumb'],
		['an empty transforms list', 'transforms=[]'],
	])('lets an anonymous caller use %s when public advanced transformations are off', async (_label, query) => {
		useSettings('all', false);

		const res = await request(buildApp(ANONYMOUS)).get(`/assets/${VALID_UUID}?${query}`);

		expect(res.status).toBe(200);
		expect(getAssetSpy).toHaveBeenCalledTimes(1);
	});

	it('allows them for a user without app access', async () => {
		useSettings('all', false);

		const res = await request(buildApp(API_USER)).get(`/assets/${VALID_UUID}?${blur}`);

		expect(res.status).toBe(200);
		expect(getAssetSpy.mock.calls[0]![1].transformationParams.transforms).toEqual([['blur', 1]]);
	});

	it('allows them for an anonymous caller when public advanced transformations are on', async () => {
		useSettings('all', true);

		const res = await request(buildApp(ANONYMOUS)).get(`/assets/${VALID_UUID}?${blur}`);

		expect(res.status).toBe(200);
		expect(getAssetSpy).toHaveBeenCalledTimes(1);
	});

	it.each(['presets', 'none'])('rejects them for an admin under %s whatever the switch value', async (mode) => {
		useSettings(mode, true);

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?${blur}`);

		expect(res.status).toBe(400);
		expect(res.body).toEqual({ code: 'INVALID_QUERY' });
		expect(getAssetSpy).not.toHaveBeenCalled();
	});
});

describe('GET /assets/:pk without a settings row', () => {
	beforeEach(() => {
		savedSettings.row = undefined;

		getAssetSpy.mockReset().mockResolvedValue({
			stream: Readable.from(Buffer.from('test-body')),
			file: fakeFile(),
			stat: { size: 9 },
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('allows transformations when the schema default is all', async () => {
		const schema = settingsSchema({ storage_asset_transform: 'all' });

		const res = await request(buildApp(ADMIN_ACCOUNTABILITY, schema)).get(`/assets/${VALID_UUID}?width=100`);

		expect(res.status).toBe(200);
		expect(getAssetSpy.mock.calls[0]![1].transformationParams.width).toBe('100');
	});

	it.each([
		['the schema default is none', settingsSchema({ storage_asset_transform: 'none' })],
		['the schema reports no default', settingsSchema({ storage_asset_transform: null })],
		['the schema has no settings collection', EMPTY_SCHEMA],
	])('disables transformations when %s', async (_label, schema) => {
		const res = await request(buildApp(ADMIN_ACCOUNTABILITY, schema)).get(`/assets/${VALID_UUID}?width=100`);

		expect(res.status).toBe(400);
		expect(res.body).toEqual({ code: 'INVALID_QUERY' });
		expect(getAssetSpy).not.toHaveBeenCalled();
	});

	it('still serves system keys when the schema reports no default', async () => {
		const schema = settingsSchema({ storage_asset_transform: null });

		const res = await request(buildApp(ADMIN_ACCOUNTABILITY, schema)).get(
			`/assets/${VALID_UUID}?key=system-small-cover`
		);

		expect(res.status).toBe(200);
		expect(getAssetSpy).toHaveBeenCalledTimes(1);
	});
});

describe('GET /assets/:pk Kanban card size', () => {
	beforeEach(() => {
		getAssetSpy.mockReset().mockResolvedValue({
			stream: Readable.from(Buffer.from('test-body')),
			file: fakeFile(),
			stat: { size: 9 },
		});
	});

	afterEach(() => {
		savedSettings.row = undefined;
		vi.clearAllMocks();
	});

	it.each(['all', 'presets', 'none'])('resolves the built-in 250x150 cover under %s', async (mode) => {
		savedSettings.row = { storage_asset_presets: [], storage_asset_transform: mode };

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?key=system-kanban-cover`);

		expect(res.status).toBe(200);

		expect(getAssetSpy.mock.calls[0]![1].transformationParams).toEqual({
			key: 'system-kanban-cover',
			format: 'auto',
			transforms: [['resize', { width: 250, height: 150, fit: 'cover' }]],
		});
	});
});

describe('GET /assets/:pk byte ranges', () => {
	beforeEach(() => {
		savedSettings.row = { storage_asset_presets: [], storage_asset_transform: 'all' };
		getAssetSpy.mockReset();
	});

	afterEach(() => {
		savedSettings.row = undefined;
		vi.clearAllMocks();
	});

	it('reports a range that ends at the first byte', async () => {
		getAssetSpy.mockResolvedValue({
			stream: Readable.from(Buffer.from('0')),
			file: fakeFile(),
			stat: { size: 10 },
			range: { start: 0, end: 0 },
		});

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`).set('Range', 'bytes=0-0');

		expect(res.status).toBe(206);
		expect(res.headers['content-range']).toBe('bytes 0-0/10');
		expect(res.headers['content-length']).toBe('1');
	});

	it('serves the whole file when the service applies no range', async () => {
		getAssetSpy.mockResolvedValue({ stream: Readable.from(Buffer.alloc(0)), file: fakeFile(), stat: { size: 0 } });

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`).set('Range', 'bytes=-1');

		expect(res.status).toBe(200);
		expect(res.headers['content-range']).toBeUndefined();
		expect(res.headers['content-length']).toBe('0');
	});

	it.each([
		['an unknown unit that ends in bytes', 'kilobytes=0-0', undefined],
		['the bytes unit in any letter case', 'ByTeS=0-0', { start: 0, end: 0 }],
	])('parses %s', async (_label, header, range) => {
		getAssetSpy.mockResolvedValue({ stream: Readable.from(Buffer.from('0')), file: fakeFile(), stat: { size: 1 } });

		await request(buildApp()).get(`/assets/${VALID_UUID}`).set('Range', header);

		expect(getAssetSpy).toHaveBeenCalledWith(VALID_UUID, expect.anything(), range);
	});

	it.each([
		['with a range', { Range: 'bytes=0-3' }],
		['without a range', {}],
	])('serves a transformation whole and says it takes no ranges, %s', async (_label, headers) => {
		getAssetSpy.mockResolvedValue({
			stream: Readable.from(Buffer.from('transformed')),
			file: fakeFile(),
			stat: { size: 11 },
			range: undefined,
			transformed: true,
		});

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}?width=20`).set(headers);

		expect(res.status).toBe(200);
		expect(res.headers['accept-ranges']).toBe('none');
		expect(res.headers['content-range']).toBeUndefined();
		expect(res.headers['content-length']).toBe('11');
	});

	it('says an original takes byte ranges', async () => {
		getAssetSpy.mockResolvedValue({
			stream: Readable.from(Buffer.from('original')),
			file: fakeFile(),
			stat: { size: 8 },
			range: undefined,
			transformed: false,
		});

		const res = await request(buildApp()).get(`/assets/${VALID_UUID}`);

		expect(res.headers['accept-ranges']).toBe('bytes');
	});

	it.each([
		['a transformation', 'none', true, 'image/jpeg'],
		['a file the transformation leaves unchanged', 'bytes', false, 'text/plain'],
	])('answers HEAD for %s with Accept-Ranges: %s', async (_label, acceptRanges, transformed, type) => {
		statAssetSpy.mockReset().mockResolvedValue({ file: { ...fakeFile(), type }, stat: { size: 255 }, transformed });

		const res = await request(buildApp()).head(`/assets/${VALID_UUID}?width=20`);

		expect(res.status).toBe(200);
		expect(res.headers['accept-ranges']).toBe(acceptRanges);
	});
});
