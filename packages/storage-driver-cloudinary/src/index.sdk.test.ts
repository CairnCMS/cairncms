import { v2 } from 'cloudinary';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import https from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { createServer } from 'node:net';
import { PassThrough, Readable } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DriverCloudinaryConfig } from './index.js';
import { DriverCloudinary } from './index.js';

// The SDK reads these when it loads, so the host's own values are set aside first.
const inheritedEnvironment = vi.hoisted(() => {
	const names = ['CLOUDINARY_URL', 'CLOUDINARY_ACCOUNT_URL', 'CLOUDINARY_API_PROXY'];
	const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));

	for (const name of names) delete process.env[name];

	return saved;
});

const fetch = vi.fn<typeof globalThis.fetch>();

vi.stubGlobal('fetch', fetch);

afterAll(() => {
	for (const [name, value] of Object.entries(inheritedEnvironment)) {
		if (value !== undefined) process.env[name] = value;
	}
});

type Exchange = { options: RequestOptions; body: string };

const location = { cloudName: 'location-cloud', apiKey: '111122223333444', apiSecret: 'location-secret-value' };

let exchanges: Exchange[];
type Reply = { status: number; body: unknown };

let reply: (exchange: Exchange) => Reply | Promise<Reply>;

function installTransport() {
	vi.spyOn(https, 'request').mockImplementation(((
		options: RequestOptions,
		callback: (res: IncomingMessage) => void
	) => {
		const request = new PassThrough() as PassThrough & { setTimeout: () => unknown; abort: () => void };
		const chunks: Buffer[] = [];

		request.setTimeout = () => request;
		request.abort = () => undefined;
		request.on('data', (chunk: Buffer) => chunks.push(chunk));

		request.on('finish', () => {
			const exchange = { options, body: Buffer.concat(chunks).toString('latin1') };
			exchanges.push(exchange);

			void Promise.resolve(reply(exchange)).then(
				({ status, body }) => {
					const response = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
					response.statusCode = status;
					response.headers = {};
					callback(response as unknown as IncomingMessage);
					response.end(JSON.stringify(body));
				},
				(error: Error) => request.emit('error', error)
			);
		});

		return request as unknown as ClientRequest;
	}) as typeof https.request);
}

function useEnvironment(url: string | undefined) {
	if (url === undefined) delete process.env['CLOUDINARY_URL'];
	else process.env['CLOUDINARY_URL'] = url;

	v2.config(true);
}

beforeEach(() => {
	exchanges = [];
	reply = () => ({ status: 200, body: { result: 'ok' } });
	vi.mocked(fetch).mockReset();
	installTransport();
});

afterEach(() => {
	vi.restoreAllMocks();
	useEnvironment(undefined);
});

async function formFields(exchange: Exchange) {
	const contentType = (exchange.options.headers as Record<string, string>)['Content-Type']!;

	const form = await new Response(Buffer.from(exchange.body, 'latin1'), {
		headers: { 'Content-Type': contentType },
	}).formData();

	return Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === 'string'));
}

describe('Global SDK settings in CLOUDINARY_URL', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function requests(root: string | undefined) {
		exchanges = [];

		reply = ({ options }) =>
			options.path?.endsWith('/explicit')
				? { status: 200, body: { bytes: 1, created_at: '2026-01-01T00:00:00Z' } }
				: { status: 200, body: {} };

		const driver = new DriverCloudinary({ ...location, ...(root === undefined ? {} : { root }) });

		await driver.write('a.png', Readable.from([Buffer.from('x')]));
		await driver.stat('a.png');

		return Promise.all(
			exchanges.map(async (exchange) => ({ path: exchange.options.path, fields: await formFields(exchange) }))
		);
	}

	test.each([
		['dpr', 'dpr=2.0', undefined],
		['responsive_width', 'responsive_width=true', undefined],
		['signature_version', 'signature_version=1', 'a&b'],
	])('a global %s setting leaves uploads and explicit requests unchanged', async (_setting, query, root) => {
		useEnvironment(undefined);
		const clean = await requests(root);

		useEnvironment(`cloudinary://999988887777666:environment-secret@environment-cloud?${query}`);
		const inherited = await requests(root);

		expect(clean).toHaveLength(2);

		for (const request of clean) {
			expect(request.fields).toHaveProperty('signature');
			expect(request.fields).toHaveProperty('timestamp');
			expect(request.fields).toHaveProperty('public_id', root === undefined ? 'a' : `${root}/a`);
		}

		expect(inherited).toStrictEqual(clean);
		expect(inherited.some((request) => 'transformation' in request.fields)).toBe(false);
	});

	test('rejects an empty global oauth_token setting by name before any request', async () => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud?oauth_token=');

		await expect(new DriverCloudinary({ ...location }).delete('a.txt')).rejects.toThrow('"oauth_token"');

		expect(exchanges).toHaveLength(0);
	});

	test('rejects an empty global secure_distribution setting by name before any read', async () => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud?secure_distribution=');

		await expect(new DriverCloudinary({ ...location }).read('a.png')).rejects.toThrow('"secure_distribution"');

		expect(fetch).not.toHaveBeenCalled();
		expect(exchanges).toHaveLength(0);
	});
});

describe('A conflicting CLOUDINARY_URL', () => {
	test('leaves this location credentials, cloud, and API host in every request', async () => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud?private_cdn=true');

		await new DriverCloudinary({ ...location, accessMode: 'public' }).delete('a.txt');

		expect(exchanges).toHaveLength(1);
		expect(exchanges[0]!.options.hostname).toBe('api.cloudinary.com');
		expect(exchanges[0]!.options.path).toBe('/v1_1/location-cloud/raw/destroy');
		expect(exchanges[0]!.body).toContain(location.apiKey);
		expect(exchanges[0]!.body).not.toContain('999988887777666');
		expect(exchanges[0]!.body).not.toContain('environment-cloud');
	});

	test('searches with this location credentials, cloud, and API host', async () => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud?private_cdn=true');

		reply = () => ({ status: 200, body: { resources: [] } });

		const output: string[] = [];

		for await (const path of new DriverCloudinary({ ...location, accessMode: 'public' }).list('a')) output.push(path);

		expect(output).toStrictEqual([]);
		expect(exchanges).toHaveLength(1);
		expect(exchanges[0]!.options.hostname).toBe('api.cloudinary.com');
		expect(exchanges[0]!.options.path).toBe('/v1_1/location-cloud/resources%2Fsearch');
		expect(exchanges[0]!.options.auth).toBe(`${location.apiKey}:${location.apiSecret}`);
		expect(JSON.stringify(exchanges[0]!.options)).not.toContain('environment-');
	});

	test('keeps two locations credentials apart', async () => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud');

		const other = { cloudName: 'other-cloud', apiKey: '555566667777888', apiSecret: 'other-secret-value' };

		await Promise.all([
			new DriverCloudinary({ ...location, accessMode: 'public' }).delete('a.txt'),
			new DriverCloudinary({ ...other, accessMode: 'public' }).delete('b.txt'),
		]);

		const forLocation = exchanges.find((exchange) => exchange.options.path === '/v1_1/location-cloud/raw/destroy');
		const forOther = exchanges.find((exchange) => exchange.options.path === '/v1_1/other-cloud/raw/destroy');

		expect(forLocation!.body).toContain(location.apiKey);
		expect(forLocation!.body).not.toContain(other.apiKey);
		expect(forOther!.body).toContain(other.apiKey);
		expect(forOther!.body).not.toContain(location.apiKey);
	});

	test('builds delivery URLs for this location despite a private CDN setting', async () => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud?private_cdn=true');

		vi.mocked(fetch).mockResolvedValue({ status: 200, body: new ReadableStream() } as Response);

		await new DriverCloudinary({ ...location, accessMode: 'public' }).read('a.txt');

		expect(vi.mocked(fetch).mock.calls[0]![0]).toMatch(
			/^https:\/\/res\.cloudinary\.com\/location-cloud\/raw\/upload\/s--[\w-]{8}--\/a\.txt$/
		);
	});

	test.each([
		['oauth_token', 'oauth_token=environment-token-value'],
		['api_proxy', 'api_proxy=http%3A%2F%2Fenvironment-proxy-value'],
		['cname', 'cname=environment-cname-value'],
		['secure_distribution', 'secure_distribution=environment-distribution-value'],
		['upload_prefix', 'upload_prefix=https%3A%2F%2Fenvironment-host-value'],
	])('rejects every operation that %s would redirect, naming the setting but not its value', async (setting, query) => {
		useEnvironment(`cloudinary://999988887777666:environment-secret@environment-cloud?${query}`);

		const error = await new DriverCloudinary({ ...location, accessMode: 'public' })
			.delete('a.txt')
			.catch((err: Error) => err);

		expect((error as Error).message).toContain(`"${setting}"`);
		expect((error as Error).message).not.toContain('environment-');
		expect(exchanges).toHaveLength(0);
	});
});

describe('A location missing a credential, beside a valid CLOUDINARY_URL', () => {
	test.each([
		['empty', { ...location, apiKey: '', accessMode: 'public' }],
		['omitted', { cloudName: location.cloudName, apiSecret: location.apiSecret, accessMode: 'public' }],
	])('sends nothing with the other account when the key is %s', async (_case, config) => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud');

		const incomplete = new DriverCloudinary(config as DriverCloudinaryConfig);

		await expect(incomplete.delete('a.txt')).rejects.toThrow('Cloudinary storage is missing its API key.');
		await expect(incomplete.read('a.txt')).rejects.toThrow('Cloudinary storage is missing its API key.');

		expect(exchanges).toHaveLength(0);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe('Global delivery settings in CLOUDINARY_URL', () => {
	async function readUrl() {
		vi.mocked(fetch).mockResolvedValue({ status: 200, body: new ReadableStream() } as Response);

		await new DriverCloudinary({ ...location, accessMode: 'public' }).read('photo.png');

		return vi.mocked(fetch).mock.calls.at(-1)![0];
	}

	test.each([
		['dpr', 'dpr=2.0'],
		['responsive_width', 'responsive_width=true'],
		['long_url_signature', 'long_url_signature=true'],
		['auth_token', 'auth_token[key]=00112233445566778899aabbccddeeff'],
	])('leave the signed URL unchanged when %s is set', async (_setting, query) => {
		useEnvironment(undefined);
		const baseline = await readUrl();

		useEnvironment(`cloudinary://999988887777666:environment-secret@environment-cloud?${query}`);

		expect(await readUrl()).toBe(baseline);
		expect(baseline).toMatch(/^https:\/\/res\.cloudinary\.com\/location-cloud\/image\/upload\/s--[\w-]{8}--\/photo$/);
	});
});

describe('Uploads through the real SDK', () => {
	const megabytes = (count: number) => Array.from({ length: count }, () => Buffer.alloc(1_000_000, 0x61));

	test('send each part with one upload ID, its byte range, a filename, and a content type', async () => {
		await new DriverCloudinary({ ...location, accessMode: 'public' }).write('a.txt', Readable.from(megabytes(11)));

		expect(exchanges).toHaveLength(2);

		const headers = exchanges.map((exchange) => exchange.options.headers as Record<string, string>);

		expect(headers[0]!['X-Unique-Upload-Id']).toMatch(/^[0-9a-f-]{36}$/);
		expect(headers[1]!['X-Unique-Upload-Id']).toBe(headers[0]!['X-Unique-Upload-Id']);

		expect(headers.map((header) => header['Content-Range'])).toStrictEqual([
			'bytes 0-5499999/-1',
			'bytes 5500000-10999999/11000000',
		]);

		for (const exchange of exchanges) {
			expect(exchange.options.path).toBe('/v1_1/location-cloud/raw/upload');
			expect(exchange.body).toContain('filename="file"');
			expect(exchange.body).toContain('Content-Type: application/octet-stream');
			expect(exchange.body).not.toContain('undefined');
			expect(Object.values(exchange.options.headers as Record<string, unknown>)).not.toContain('undefined');
		}
	});

	test('send access_mode only when it is configured', async () => {
		await new DriverCloudinary({ ...location }).write('a.txt', Readable.from(['small']));
		await new DriverCloudinary({ ...location, accessMode: 'authenticated' }).write('b.txt', Readable.from(['small']));

		expect(exchanges[0]!.body).not.toContain('name="access_mode"');
		expect(exchanges[1]!.body).toMatch(/name="access_mode"\r\n\r\nauthenticated/);
	});

	test('send no further part of one large chunk after the source is destroyed', async () => {
		let release!: () => void;

		reply = () =>
			new Promise((resolve) => {
				release = () => resolve({ status: 200, body: { done: false } });
			});

		const content = new PassThrough();

		const writing = new DriverCloudinary({ ...location, accessMode: 'public' })
			.write('a.txt', content)
			.catch((err: Error) => err);

		content.write(Buffer.alloc(12_600_000, 0x61));

		await vi.waitFor(() => expect(exchanges).toHaveLength(1));

		content.destroy();
		release();

		expect(await writing).toBeInstanceOf(Error);
		expect(exchanges).toHaveLength(1);
	});

	test('send nothing more after the source is destroyed with a part pending', async () => {
		let release!: () => void;

		reply = () =>
			new Promise((resolve) => {
				release = () => resolve({ status: 200, body: { done: false } });
			});

		const content = Readable.from(megabytes(20), { highWaterMark: 1 });

		const writing = new DriverCloudinary({ ...location, accessMode: 'public' })
			.write('a.txt', content)
			.catch((err: Error) => err);

		await vi.waitFor(() => expect(exchanges).toHaveLength(1));

		content.destroy();
		release();

		expect(await writing).toBeInstanceOf(Error);
		expect(exchanges).toHaveLength(1);
	});
});

describe('Files stored as raw under an uppercase extension, through the real SDK', () => {
	const driver = () => new DriverCloudinary({ ...location, accessMode: 'public' });
	const missing = { status: 404, body: { error: { message: 'Resource not found - A' } } };

	function field(exchange: Exchange, name: string) {
		return exchange.body.match(new RegExp(`name="${name}"\r\n\r\n([^\r]*)`))?.[1];
	}

	test('stat falls back to raw after a 404 as a video', async () => {
		reply = ({ options }) =>
			options.path === '/v1_1/location-cloud/video/explicit'
				? missing
				: { status: 200, body: { bytes: 5, created_at: '2026-01-01T00:00:00Z' } };

		await expect(driver().stat('A.MOV')).resolves.toStrictEqual({
			size: 5,
			modified: new Date('2026-01-01T00:00:00Z'),
		});

		expect(exchanges.map((exchange) => [exchange.options.path, field(exchange, 'public_id')])).toStrictEqual([
			['/v1_1/location-cloud/video/explicit', 'A'],
			['/v1_1/location-cloud/raw/explicit', 'A.MOV'],
		]);
	});

	test('move falls back to raw after a 404 as an image', async () => {
		reply = ({ options }) =>
			options.path === '/v1_1/location-cloud/image/rename' ? missing : { status: 200, body: {} };

		await driver().move('A.JPG', 'B.JPG');

		expect(
			exchanges.map((exchange) => [
				exchange.options.path,
				field(exchange, 'from_public_id'),
				field(exchange, 'to_public_id'),
			])
		).toStrictEqual([
			['/v1_1/location-cloud/image/rename', 'A', 'B'],
			['/v1_1/location-cloud/raw/rename', 'A.JPG', 'B.JPG'],
		]);
	});

	test('delete falls back to raw when the image destroy finds nothing', async () => {
		reply = ({ options }) => ({
			status: 200,
			body: { result: options.path === '/v1_1/location-cloud/image/destroy' ? 'not found' : 'ok' },
		});

		await driver().delete('A.JPG');

		expect(exchanges.map((exchange) => [exchange.options.path, field(exchange, 'public_id')])).toStrictEqual([
			['/v1_1/location-cloud/image/destroy', 'A'],
			['/v1_1/location-cloud/raw/destroy', 'A.JPG'],
		]);
	});

	test.each([
		['a 401', () => ({ status: 401, body: { error: { message: 'Invalid Signature' } } })],
		['a 500', () => ({ status: 500, body: { error: { message: 'General Error' } } })],
		['a network error', () => Promise.reject(new Error('socket hang up'))],
	])('stat and move send one request on %s', async (_label, failure) => {
		reply = failure;

		await expect(driver().stat('A.MOV')).rejects.toThrow(`Can't stat "A.MOV" in Cloudinary`);
		await expect(driver().move('A.JPG', 'B.JPG')).rejects.toThrow(`Can't move "A.JPG" in Cloudinary`);

		expect(exchanges.map((exchange) => exchange.options.path)).toStrictEqual([
			'/v1_1/location-cloud/video/explicit',
			'/v1_1/location-cloud/image/rename',
		]);
	});
});

describe('Listing through the real SDK', () => {
	test('lists every asset without an expression when there is no root or prefix', async () => {
		const pages = [
			{ resources: [{ public_id: 'a.txt', resource_type: 'raw', format: 'txt' }], next_cursor: 'second-page' },
			{ resources: [{ public_id: 'b', resource_type: 'image', format: 'png' }] },
		];

		reply = () => ({ status: 200, body: pages.shift() });

		const output: string[] = [];

		for await (const path of new DriverCloudinary({ ...location }).list()) output.push(path);

		expect(output).toStrictEqual(['a.txt', 'b.png']);

		expect(exchanges.map((exchange) => JSON.parse(exchange.body))).toStrictEqual([
			{ fields: ['format'], max_results: 500 },
			{ fields: ['format'], max_results: 500, next_cursor: 'second-page' },
		]);
	});

	test('sends one search per page and yields paths relative to the root', async () => {
		const pages = [
			{
				resources: [
					{ public_id: 'my root/abc', resource_type: 'image', format: 'png', type: 'upload' },
					{ public_id: 'my root/abc.txt', resource_type: 'raw', format: 'txt', type: 'upload' },
				],
				next_cursor: 'second-page',
			},
			{ resources: [{ public_id: 'my root/abc-1', resource_type: 'video', format: 'mov', type: 'upload' }] },
		];

		reply = () => ({ status: 200, body: pages.shift() });

		const output: string[] = [];

		for await (const path of new DriverCloudinary({ ...location, root: 'my root' }).list('abc')) output.push(path);

		expect(output).toStrictEqual(['abc.png', 'abc.txt', 'abc-1.mov']);

		expect(exchanges.map((exchange) => [exchange.options.method, JSON.parse(exchange.body)])).toStrictEqual([
			['POST', { expression: 'public_id:my\\ root/abc*', fields: ['format'], max_results: 500 }],
			[
				'POST',
				{ expression: 'public_id:my\\ root/abc*', fields: ['format'], max_results: 500, next_cursor: 'second-page' },
			],
		]);
	});
});

describe('A search Cloudinary never answers', () => {
	const realRequest = https.request;

	test('rejects and closes its connection once the timeout passes', async () => {
		useEnvironment('cloudinary://999988887777666:environment-secret@environment-cloud?timeout=0');

		const connections: Socket[] = [];
		const timeouts: number[] = [];
		let closed!: () => void;
		const connectionClosed = new Promise<void>((resolve) => (closed = resolve));

		const server = createServer((socket) => {
			connections.push(socket);
			socket.resume();
			socket.on('close', closed);
		});

		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

		const { port } = server.address() as AddressInfo;

		vi.mocked(https.request).mockImplementation(((
			options: RequestOptions,
			callback: (res: IncomingMessage) => void
		) => {
			const request = realRequest({ ...options, hostname: '127.0.0.1', port }, callback);
			const setTimeout = request.setTimeout.bind(request);

			request.setTimeout = ((msecs: number, listener?: () => void) => {
				timeouts.push(msecs);
				return setTimeout(50, listener);
			}) as typeof request.setTimeout;

			return request;
		}) as typeof https.request);

		try {
			const listing = new DriverCloudinary({ ...location, root: 'uploads' }).list('abc');
			const error = await listing.next().catch((err: Error) => err);

			expect((error as Error).message).toBe(`Can't list "abc" in Cloudinary: Cloudinary did not answer in time.`);
			expect(timeouts).toStrictEqual([60_000]);

			await connectionClosed;
		} finally {
			for (const connection of connections) connection.destroy();
			server.close();
		}
	}, 5_000);

	test('rejects and closes its socket when connecting outlasts the connection limit', async () => {
		const sockets: Socket[] = [];
		const requests: ClientRequest[] = [];
		let agent: (https.Agent & { options: { timeout?: number } }) | undefined;
		let connectLimit: number | undefined;
		let lookups = 0;
		let closed!: () => void;
		const requestClosed = new Promise<void>((resolve) => (closed = resolve));

		vi.mocked(https.request).mockImplementation(((
			options: RequestOptions,
			callback: (res: IncomingMessage) => void
		) => {
			agent = options.agent as https.Agent & { options: { timeout?: number } };
			connectLimit = agent.options.timeout;
			agent.options.timeout = 50;

			const request = realRequest({ ...options, lookup: () => void lookups++ }, callback);

			request.on('socket', (socket) => sockets.push(socket as Socket));
			request.on('close', closed);
			requests.push(request);
			return request;
		}) as typeof https.request);

		try {
			const error = await new DriverCloudinary({ ...location })
				.list('abc')
				.next()
				.catch((err: Error) => err);

			await requestClosed;

			expect(connectLimit).toBe(10_000);
			expect(lookups).toBe(1);
			expect((error as Error).message).toBe(`Can't list "abc" in Cloudinary: Cloudinary did not answer in time.`);
			expect(sockets).toHaveLength(1);
			expect(sockets[0]!.destroyed).toBe(true);
			expect(Object.keys(agent!.sockets)).toHaveLength(0);
			expect(Object.keys(agent!.requests)).toHaveLength(0);
		} finally {
			if (agent && connectLimit !== undefined) agent.options.timeout = connectLimit;
			for (const request of requests) request.destroy();
		}
	}, 5_000);
});

describe('A rejected request through the real SDK', () => {
	test('reaches the caller without the credentials, even when Cloudinary echoes the key', async () => {
		reply = () => ({ status: 401, body: { error: { message: `Unknown api_key ${location.apiKey}` } } });

		const error = await new DriverCloudinary({ ...location, accessMode: 'public' })
			.delete('a.txt')
			.catch((err: Error) => err);

		expect((error as Error).message).toBe(`Can't delete "a.txt" in Cloudinary (HTTP 401): Unknown api_key --redact--`);
		expect((error as Error).cause).toBeUndefined();
		expect(JSON.stringify(Object.entries(error as Error))).not.toContain(location.apiSecret);
	});
});
