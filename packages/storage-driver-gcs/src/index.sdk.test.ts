import type { Range } from '@cairncms/storage';
import { CRC32C } from '@google-cloud/storage';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Server as NetServer } from 'node:net';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { inspect } from 'node:util';
import type { MockInstance } from 'vitest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DriverGCSConfig } from './index.js';
import { DriverGCS } from './index.js';

const content = '0123456789';
const sessionToken = 'session-token-for-tests';
const updated = '2026-12-18T12:00:00.000Z';
const listing = [['uploads/a.txt', 'uploads/b.txt'], ['uploads/c.txt']];

const clearedVariables = [
	'HTTPS_PROXY',
	'https_proxy',
	'HTTP_PROXY',
	'http_proxy',
	'NO_PROXY',
	'no_proxy',
	'GOOGLE_APPLICATION_CREDENTIALS',
	'google_application_credentials',
	'GCLOUD_PROJECT',
	'GOOGLE_CLOUD_PROJECT',
	'gcloud_project',
	'google_cloud_project',
	'METADATA_SERVER_DETECTION',
	'GOOGLE_CLOUD_UNIVERSE_DOMAIN',
];

type Exchange = {
	method: string;
	path: string;
	query: URLSearchParams;
	range: string | undefined;
	authorization: string | undefined;
};

let server: Server;
let endpoint: string;
let refusingHost: string;
let configDirectory: string;
let exchanges: Exchange[];
let deleteStatus: number;
let refuseToken: boolean;
let uploadOutcome: 'store' | 'reject' | 'drop';
let uploaded: Buffer;
let uploadStarted: () => void;
let uploadBegan: Promise<void>;

function storagePath(path: string) {
	return path.startsWith('/storage/v1') ? path.slice('/storage/v1'.length) : path;
}

function requestedBytes(header: string | undefined) {
	if (header === undefined) return { start: 0, end: content.length - 1 };

	const [start, end] = header.slice('bytes='.length).split('-');

	return { start: Number(start), end: end ? Number(end) : content.length - 1 };
}

beforeAll(async () => {
	server = createServer((request, response) => {
		const url = new URL(request.url!, 'http://localhost');

		if (url.pathname.startsWith('/computeMetadata/')) {
			const headers = { 'Metadata-Flavor': 'Google' };

			if (url.pathname === '/computeMetadata/v1/instance/service-accounts/default/token') {
				if (refuseToken) return response.writeHead(500, headers).end();

				response.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
				return response.end(JSON.stringify({ access_token: 'stub-token', expires_in: 3600, token_type: 'Bearer' }));
			}

			if (url.pathname === '/computeMetadata/v1/instance') return response.writeHead(200, headers).end();

			return response.writeHead(404, headers).end();
		}

		const path = storagePath(url.pathname);

		exchanges.push({
			method: request.method!,
			path,
			query: url.searchParams,
			range: request.headers.range,
			authorization: request.headers.authorization,
		});

		if (request.method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
			request.resume();

			return request.on('end', () => {
				response.writeHead(200, {
					Location: `${endpoint}${url.pathname}?uploadType=resumable&upload_id=${sessionToken}`,
				});

				response.end();
			});
		}

		if (request.method === 'PUT' && url.searchParams.get('upload_id') === sessionToken) {
			const chunks: Buffer[] = [];

			request.on('data', (chunk: Buffer) => {
				chunks.push(chunk);
				uploadStarted();
				if (uploadOutcome === 'drop' && Buffer.concat(chunks).length > 64 * 1024) request.socket.destroy();
			});

			return request.on('end', () => {
				uploaded = Buffer.concat(chunks);

				if (uploadOutcome === 'reject') {
					response.writeHead(403, { 'Content-Type': 'application/json' });
					return response.end(JSON.stringify({ error: { code: 403, message: 'Access denied' } }));
				}

				const crc32c = new CRC32C();
				crc32c.update(uploaded);

				response.writeHead(200, { 'Content-Type': 'application/json' });

				return response.end(
					JSON.stringify({
						name: 'uploads/new.bin',
						bucket: 'media',
						size: String(uploaded.length),
						crc32c: crc32c.toString(),
						md5Hash: createHash('md5').update(uploaded).digest('base64'),
					})
				);
			});
		}

		if (request.method === 'DELETE') {
			if (deleteStatus === 204) return response.writeHead(204).end();

			response.writeHead(deleteStatus, { 'Content-Type': 'application/json' });
			return response.end(JSON.stringify({ error: { code: deleteStatus, message: `Failed with ${deleteStatus}` } }));
		}

		if (path === '/b/media/o') {
			const page = url.searchParams.get('pageToken') === 'second' ? 1 : 0;

			response.writeHead(200, { 'Content-Type': 'application/json' });

			return response.end(
				JSON.stringify({
					items: listing[page]!.map((name) => ({ name, bucket: 'media' })),
					...(page === 0 ? { nextPageToken: 'second' } : {}),
				})
			);
		}

		if (url.searchParams.get('alt') === 'media') {
			const { start, end } = requestedBytes(request.headers.range);
			const body = content.slice(start, end + 1);

			response.writeHead(request.headers.range ? 206 : 200, {
				'Content-Type': 'application/octet-stream',
				'Content-Length': body.length,
				...(request.headers.range ? { 'Content-Range': `bytes ${start}-${end}/${content.length}` } : {}),
			});

			return response.end(body);
		}

		response.writeHead(200, { 'Content-Type': 'application/json' });
		return response.end(
			JSON.stringify({ name: 'uploads/a.txt', bucket: 'media', size: String(content.length), updated })
		);
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	const closed = createServer();
	closed.listen(0, '127.0.0.1');
	await once(closed, 'listening');
	refusingHost = `127.0.0.1:${(closed.address() as AddressInfo).port}`;
	closed.close();
	await once(closed, 'close');
});

afterAll(async () => {
	server.close();
	await once(server, 'close');
});

// The SDK and its auth library read these from the environment, which would otherwise reach other hosts or credentials.
beforeEach(() => {
	exchanges = [];
	deleteStatus = 204;
	refuseToken = false;
	uploadOutcome = 'store';
	uploaded = Buffer.alloc(0);
	uploadBegan = new Promise((resolve) => (uploadStarted = resolve));
	configDirectory = mkdtempSync(join(tmpdir(), 'gcs-config-'));

	for (const name of clearedVariables) vi.stubEnv(name, '');

	vi.stubEnv('STORAGE_EMULATOR_HOST', undefined);
	vi.stubEnv('CLOUDSDK_CONFIG', configDirectory);
	vi.stubEnv('GCE_METADATA_HOST', refusingHost);
	vi.stubEnv('GCE_METADATA_IP', refusingHost);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(configDirectory, { recursive: true, force: true });
});

function createDriver(config: Partial<DriverGCSConfig> = {}) {
	return new DriverGCS({ bucket: 'media', apiEndpoint: endpoint, ...config });
}

describe('requests to a custom endpoint', () => {
	test.each<[string, Range | undefined, string | undefined, string]>([
		['no range', undefined, undefined, '0123456789'],
		['a bounded range', { start: 1, end: 4 }, 'bytes=1-4', '1234'],
		['the first byte', { start: 0, end: 0 }, 'bytes=0-0', '0'],
		['an open range', { start: 6, end: undefined }, 'bytes=6-', '6789'],
		['a range with only an end', { start: undefined, end: 3 }, 'bytes=0-3', '0123'],
	])('reads %s', async (_name, range, header, bytes) => {
		const stream = await createDriver().read('uploads/a.txt', range);

		expect(await text(stream)).toBe(bytes);
		expect(exchanges.map((exchange) => exchange.range)).toEqual([header]);
	});

	test('converts the metadata Google returns', async () => {
		expect(await createDriver().stat('uploads/a.txt')).toStrictEqual({
			size: content.length,
			modified: new Date(updated),
		});
	});

	test('sends one DELETE for the object', async () => {
		await createDriver().delete('uploads/a.txt');

		expect(exchanges.map(({ method, path }) => `${method} ${path}`)).toEqual(['DELETE /b/media/o/uploads%2Fa.txt']);
	});

	test('treats a missing object as deleted', async () => {
		deleteStatus = 404;

		await expect(createDriver().delete('uploads/a.txt')).resolves.toBeUndefined();
	});

	test.each([403, 500])('rejects a delete that fails with %i', async (status) => {
		deleteStatus = status;

		await expect(createDriver().delete('uploads/a.txt')).rejects.toMatchObject({ code: status });
	});

	test('lists every page', async () => {
		const names: string[] = [];

		for await (const name of createDriver().list('uploads/')) names.push(name);

		expect(names).toEqual(listing.flat());
		expect(exchanges.map((exchange) => exchange.query.get('pageToken'))).toEqual([null, 'second']);
	});

	test.each([
		['an empty file', Buffer.alloc(0)],
		['a small file', Buffer.from(content)],
		['a larger file', Buffer.alloc(512 * 1024, 'q')],
	])('uploads %s byte for byte', async (_label, bytes) => {
		await createDriver().write('uploads/new.bin', Readable.from([bytes]));

		expect(Buffer.compare(uploaded, bytes)).toBe(0);
	});

	test('sends upload bytes before the source ends', async () => {
		const half = Buffer.alloc(256 * 1024, 'q');
		let sentEarly = false;

		async function* source() {
			yield half;

			sentEarly = await Promise.race([
				uploadBegan.then(() => true),
				new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
			]);

			yield half;
		}

		await createDriver().write('uploads/new.bin', Readable.from(source()));

		expect(sentEarly).toBe(true);
		expect(uploaded).toHaveLength(half.length * 2);
	});

	test.each([
		['a rejected upload', 'reject' as const, {}, ' (HTTP 403)'],
		['a dropped connection', 'drop' as const, { retryOptions: { autoRetry: false } }, ''],
	])('reports %s without the session URI or the file', async (_label, outcome, options, suffix) => {
		uploadOutcome = outcome;

		const failure = await createDriver(options as Partial<DriverGCSConfig>)
			.write('uploads/new.bin', Readable.from([Buffer.alloc(128 * 1024, 'q')]))
			.catch((error: Error) => error);

		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toBe(`Couldn't upload "uploads/new.bin" to Google Cloud Storage${suffix}`);
		expect((failure as Error).cause).toBeUndefined();
		expect(Object.keys(failure as Error)).toEqual([]);
		expect(inspect(failure, { depth: 10 })).not.toContain(sessionToken);
	});

	test('keeps the session URI out of a source that is still open when the connection drops', async () => {
		uploadOutcome = 'drop';

		const source = new PassThrough();
		const sourceErrors: unknown[] = [];

		source.on('error', (error) => sourceErrors.push(error));
		source.write(Buffer.alloc(128 * 1024, 'q'));

		const failure = await createDriver({ retryOptions: { autoRetry: false } } as Partial<DriverGCSConfig>)
			.write('uploads/new.bin', source)
			.catch((error: Error) => error);

		const message = `Couldn't upload "uploads/new.bin" to Google Cloud Storage`;

		expect((failure as Error).message).toBe(message);
		expect(sourceErrors).toHaveLength(1);
		expect((sourceErrors[0] as Error).message).toBe(message);
		expect(Object.keys(sourceErrors[0] as Error)).toEqual([]);
		expect(inspect(source.errored, { depth: 10 })).not.toContain(sessionToken);
	});

	test('sends no credentials and keeps the fallback project ID out of object requests', async () => {
		const driver = createDriver();

		await driver.write('uploads/new.bin', Readable.from([Buffer.from(content)]));
		await driver.stat('uploads/a.txt');
		await text(await driver.read('uploads/a.txt', { start: 1, end: 4 }));
		await driver.delete('uploads/a.txt');
		for await (const _name of driver.list('uploads/'));

		expect(exchanges).toHaveLength(7);

		for (const exchange of exchanges) {
			expect(exchange.authorization).toBeUndefined();
			expect(exchange.query.has('project')).toBe(false);
			expect(exchange.query.toString()).not.toContain('cairncms');
		}
	});

	test('sends no credentials to an emulator host set in the environment', async () => {
		vi.stubEnv('STORAGE_EMULATOR_HOST', endpoint);

		await new DriverGCS({ bucket: 'media' }).stat('uploads/a.txt');

		expect(exchanges).toHaveLength(1);
		expect(exchanges[0]!.authorization).toBeUndefined();
	});
});

describe('requests to a custom endpoint with credentials enabled', () => {
	beforeEach(() => {
		vi.stubEnv('GCE_METADATA_HOST', endpoint.slice('http://'.length));
		vi.stubEnv('GCE_METADATA_IP', endpoint.slice('http://'.length));
	});

	test('send the credentials Application Default Credentials find', async () => {
		await createDriver({ useAuthWithCustomEndpoint: true }).stat('uploads/a.txt');

		expect(exchanges).toHaveLength(1);
		expect(exchanges[0]!.authorization).toBe('Bearer stub-token');
	});

	test('fail when the only credential source refuses', async () => {
		refuseToken = true;

		await expect(createDriver({ useAuthWithCustomEndpoint: true }).stat('uploads/a.txt')).rejects.toThrow();
		expect(exchanges).toEqual([]);
	});
});

describe('requests to Google with a key file', () => {
	let proxy: NetServer;
	let tunnels: string[];
	let keyDirectory: string;
	let privateKey: string;
	let warn: MockInstance<typeof console.warn>;

	beforeAll(async () => {
		({ privateKey } = generateKeyPairSync('rsa', {
			modulusLength: 2048,
			privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
			publicKeyEncoding: { type: 'spki', format: 'pem' },
		}));

		proxy = createNetServer((socket) =>
			socket.once('data', (data: Buffer) => {
				tunnels.push(data.toString().split('\r\n')[0]!);
				socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
			})
		);

		proxy.listen(0, '127.0.0.1');
		await once(proxy, 'listening');
	});

	afterAll(async () => {
		proxy.close();
		await once(proxy, 'close');
	});

	// Token requests go to Google, so a proxy that refuses every tunnel keeps them on this machine.
	beforeEach(() => {
		tunnels = [];
		keyDirectory = mkdtempSync(join(tmpdir(), 'gcs-keys-'));
		warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

		vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
	});

	afterEach(() => {
		warn.mockRestore();
		rmSync(keyDirectory, { recursive: true, force: true });
	});

	function serviceAccount() {
		return {
			type: 'service_account',
			project_id: 'key-project',
			client_email: 'storage@key-project.iam.gserviceaccount.com',
			private_key: privateKey,
		};
	}

	function keyFile(key: Record<string, unknown>) {
		const path = join(keyDirectory, 'key.json');
		writeFileSync(path, JSON.stringify(key));
		return path;
	}

	async function statFailure(keyFilename: string) {
		return new DriverGCS({ bucket: 'media', keyFilename })
			.stat('uploads/a.txt')
			.then(() => undefined)
			.catch((error: Error) => error);
	}

	test('signs in with a service account key without the deprecated option', async () => {
		const failure = await statFailure(keyFile(serviceAccount()));

		expect(tunnels).toEqual(['CONNECT oauth2.googleapis.com:443 HTTP/1.1']);
		expect(failure).toBeInstanceOf(Error);
		expect(failure!.message).not.toContain('Project Id');
		expect(warn).not.toHaveBeenCalled();
	});

	test('reports a source that fails while the client is created, without starting the upload', async () => {
		const source = new PassThrough();

		const writing = new DriverGCS({ bucket: 'media', keyFilename: keyFile(serviceAccount()) }).write(
			'uploads/new.bin',
			source
		);

		source.destroy(new Error('Unexpected end of form'));

		await expect(writing).rejects.toThrow(`Couldn't upload "uploads/new.bin" to Google Cloud Storage`);
		expect(tunnels).toEqual([]);
	});

	test('destroys the source when the key file is rejected', async () => {
		const source = new PassThrough();

		source.write(Buffer.from(content));

		const writing = new DriverGCS({
			bucket: 'media',
			keyFilename: keyFile({ ...serviceAccount(), client_email: undefined }),
		}).write('uploads/new.bin', source);

		await expect(writing).rejects.toThrow('client_email');
		expect(source.destroyed).toBe(true);
		expect(tunnels).toEqual([]);
	});

	test('signs in with an authorized user key under the fallback project ID', async () => {
		const failure = await statFailure(
			keyFile({ type: 'authorized_user', client_id: 'id', client_secret: 'secret', refresh_token: 'refresh' })
		);

		expect(tunnels).toEqual(['CONNECT oauth2.googleapis.com:443 HTTP/1.1']);
		expect(failure).toBeInstanceOf(Error);
		expect(failure!.message).not.toContain('Project Id');
	});
});
