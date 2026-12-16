import { v2 } from 'cloudinary';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import type { Response } from 'undici';
import { fetch } from 'undici';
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

vi.mock('undici', async (importOriginal) => ({ ...(await importOriginal<typeof import('undici')>()), fetch: vi.fn() }));

afterAll(() => {
	for (const [name, value] of Object.entries(inheritedEnvironment)) {
		if (value !== undefined) process.env[name] = value;
	}
});

type Exchange = { options: RequestOptions; body: string };

const location = { cloudName: 'location-cloud', apiKey: '111122223333444', apiSecret: 'location-secret-value' };

let exchanges: Exchange[];
let reply: (exchange: Exchange) => { status: number; body: unknown };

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

			const { status, body } = reply(exchange);
			const response = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
			response.statusCode = status;
			response.headers = {};
			callback(response as unknown as IncomingMessage);
			response.end(JSON.stringify(body));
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
