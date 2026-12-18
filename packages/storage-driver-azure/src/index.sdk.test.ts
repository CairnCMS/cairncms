import type { Range } from '@cairncms/storage';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { DriverAzure } from './index.js';

const content = Buffer.from('0123456789');

const proxyVariables = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'];

let server: Server;
let ranges: (string | undefined)[];

function requestedBytes(header: string | undefined) {
	if (header === undefined) return { start: 0, end: content.length - 1 };

	const [start, end] = header.slice('bytes='.length).split('-');

	return { start: Number(start), end: end ? Number(end) : content.length - 1 };
}

beforeAll(async () => {
	server = createServer((request, response) => {
		const header = request.headers['x-ms-range'] as string | undefined;
		const { start, end } = requestedBytes(header);
		const body = content.subarray(start, end + 1);

		ranges.push(header);

		response.writeHead(header === undefined ? 200 : 206, {
			'Content-Length': body.length,
			...(header === undefined ? {} : { 'Content-Range': `bytes ${start}-${end}/${content.length}` }),
			'Content-Type': 'application/octet-stream',
			ETag: '"0x1"',
			'Last-Modified': new Date(0).toUTCString(),
			'x-ms-blob-type': 'BlockBlob',
		});

		response.end(body);
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
});

afterAll(async () => {
	await new Promise((resolve) => server.close(resolve));
});

// The SDK routes requests through any proxy named in the environment, so these tests clear every name it reads.
beforeEach(() => {
	ranges = [];

	for (const name of proxyVariables) vi.stubEnv(name, '');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

function createDriver() {
	return new DriverAzure({
		containerName: 'media',
		accountName: 'devstoreaccount1',
		accountKey: Buffer.from('account-key').toString('base64'),
		endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/devstoreaccount1`,
	});
}

describe('byte ranges sent to Azure', () => {
	test.each<[string, Range | undefined, string | undefined, string]>([
		['no range', undefined, undefined, '0123456789'],
		['a bounded range', { start: 1, end: 4 }, 'bytes=1-4', '1234'],
		['the first byte', { start: 0, end: 0 }, 'bytes=0-0', '0'],
		['an open range', { start: 6, end: undefined }, 'bytes=6-', '6789'],
		['a range with only an end', { start: undefined, end: 3 }, 'bytes=0-3', '0123'],
	])('%s', async (_name, range, header, bytes) => {
		const stream = await createDriver().read('a1b2.bin', range);

		expect(await text(stream)).toBe(bytes);
		expect(ranges).toEqual([header]);
	});
});
