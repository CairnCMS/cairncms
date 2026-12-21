import type { BlockBlobStageBlockResponse } from '@azure/storage-blob';
import { BlockBlobClient } from '@azure/storage-blob';
import type { Range } from '@cairncms/storage';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough, Readable, Transform } from 'node:stream';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { DriverAzure } from './index.js';

const content = Buffer.from('0123456789');
const MiB = 1024 * 1024;

const proxyVariables = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'];

type BlockRequest = {
	id: string;
	received: boolean;
	answer: (status: 201 | 403 | 500) => void;
	closedEarly: Promise<void>;
};

let server: Server;
let ranges: (string | undefined)[];
let blockRequests: BlockRequest[];
let attempts: Map<string, number>;
let stored: Map<string, Buffer>;
let commits: { ids: string[]; contentType: string | undefined }[];
let answerBlock: (block: BlockRequest) => void;

function requestedBytes(header: string | undefined) {
	if (header === undefined) return { start: 0, end: content.length - 1 };

	const [start, end] = header.slice('bytes='.length).split('-');

	return { start: Number(start), end: end ? Number(end) : content.length - 1 };
}

function serveRange(request: IncomingMessage, response: ServerResponse) {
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
}

function answer(response: ServerResponse, status: 201 | 403 | 500) {
	if (response.destroyed || response.writableEnded) return;

	if (status === 201) {
		response.writeHead(201);
		response.end();
		return;
	}

	const code = status === 403 ? 'AuthorizationFailure' : 'InternalError';

	response.writeHead(status, { 'Content-Type': 'application/xml', 'x-ms-error-code': code });
	response.end(`<?xml version="1.0" encoding="utf-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
}

/**
 * The request body, or `undefined` when the client resets the connection before sending all of it, as a cancelled
 * block upload does.
 */
function body(request: IncomingMessage) {
	const chunks: Buffer[] = [];

	request.on('data', (chunk: Buffer) => chunks.push(chunk));

	return once(request, 'end').then(
		() => Buffer.concat(chunks),
		(error: NodeJS.ErrnoException) => {
			if (error.code === 'ECONNRESET') return undefined;
			throw error;
		}
	);
}

function serveBlock(url: URL, request: IncomingMessage, response: ServerResponse) {
	const id = url.searchParams.get('blockid')!;

	const block: BlockRequest = {
		id,
		received: false,
		answer: (status) => answer(response, status),
		closedEarly: new Promise((resolve) => response.on('close', () => !response.writableFinished && resolve())),
	};

	attempts.set(id, (attempts.get(id) ?? 0) + 1);
	blockRequests.push(block);

	return body(request).then((bytes) => {
		if (bytes === undefined) return;

		stored.set(id, bytes);
		block.received = true;
		answerBlock(block);
	});
}

function serveCommit(request: IncomingMessage, response: ServerResponse) {
	return body(request).then((bytes) => {
		if (bytes === undefined) return;

		commits.push({
			ids: [...bytes.toString().matchAll(/<Latest>([^<]+)<\/Latest>/g)].map((match) => match[1]!),
			contentType: request.headers['x-ms-blob-content-type'] as string | undefined,
		});

		response.writeHead(201, { ETag: '"0x2"', 'Last-Modified': new Date(0).toUTCString() });
		response.end();
	});
}

beforeAll(async () => {
	server = createServer((request, response) => {
		const url = new URL(request.url!, 'http://localhost');
		const comp = url.searchParams.get('comp');

		if (request.method === 'PUT' && comp === 'block') {
			void serveBlock(url, request, response);
		} else if (request.method === 'PUT' && comp === 'blocklist') {
			void serveCommit(request, response);
		} else {
			serveRange(request, response);
		}
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
});

// The SDK routes requests through any proxy named in the environment, so these tests clear every name it reads.
beforeEach(() => {
	ranges = [];
	blockRequests = [];
	attempts = new Map();
	stored = new Map();
	commits = [];
	answerBlock = (block) => block.answer(201);

	for (const name of proxyVariables) vi.stubEnv(name, '');
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

function createDriver() {
	return new DriverAzure({
		containerName: 'media',
		accountName: 'devstoreaccount1',
		accountKey: Buffer.from('account-key').toString('base64'),
		endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/devstoreaccount1`,
	});
}

/**
 * A source of `size` bytes in 1 MiB chunks, each filled with its own index, so stored blocks show their order.
 */
function chunks(size: number) {
	let produced = 0;

	return new Readable({
		read() {
			if (produced >= size) {
				this.push(null);
				return;
			}

			const length = Math.min(MiB, size - produced);

			this.push(Buffer.alloc(length, (produced / MiB) % 251));
			produced += length;
		},
	});
}

function expectedBytes(size: number) {
	return Buffer.concat(
		Array.from({ length: Math.ceil(size / MiB) }, (_, index) =>
			Buffer.alloc(Math.min(MiB, size - index * MiB), index % 251)
		)
	);
}

function settledError(promise: Promise<void>) {
	return promise.then(
		() => undefined,
		(error: unknown) => error
	);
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

describe('uploads to Azure', () => {
	test('stores every block in order and commits them once', async () => {
		const size = 2 * 8 * MiB + 12345;

		await createDriver().write('a.png', chunks(size), 'image/png');

		expect(commits).toHaveLength(1);
		expect(commits[0]!.contentType).toBe('image/png');
		expect(commits[0]!.ids).toHaveLength(3);
		expect(Buffer.concat(commits[0]!.ids.map((id) => stored.get(id)!)).equals(expectedBytes(size))).toBe(true);
	});

	test('commits an empty block list for an empty file', async () => {
		const source = new PassThrough();

		source.end();

		await createDriver().write('empty.bin', source);

		expect(blockRequests).toEqual([]);
		expect(commits).toEqual([{ ids: [], contentType: 'application/octet-stream' }]);
	});

	test('stores a stream whose readable side ends while its writable side stays open', async () => {
		const source = chunks(40 * MiB);
		const cap = 10 * MiB;
		let total = 0;
		let truncated = false;

		const limited = new Transform({
			transform(chunk: Buffer, _encoding, callback) {
				if (truncated) return callback();

				if (total + chunk.length <= cap) {
					total += chunk.length;
					return callback(null, chunk);
				}

				truncated = true;
				this.push(null);
				source.destroy();
				callback();
			},
		});

		source.on('error', (error) => limited.destroy(error));
		source.pipe(limited);

		await createDriver().write('limited.bin', limited);

		expect(commits).toHaveLength(1);
		expect(Buffer.concat(commits[0]!.ids.map((id) => stored.get(id)!)).equals(expectedBytes(cap))).toBe(true);
	});
});

describe('failed uploads to Azure', () => {
	beforeEach(() => {
		answerBlock = vi.fn();
	});

	async function fourBlocksStarted() {
		await vi.waitFor(() => expect(blockRequests).toHaveLength(4), { timeout: 5000 });
	}

	test('cancels the other block uploads when one fails', async () => {
		const source = chunks(80 * MiB);
		const writing = settledError(createDriver().write('a.bin', source));

		await fourBlocksStarted();
		await vi.waitFor(() => expect(blockRequests.some((block) => block.received)).toBe(true), { timeout: 5000 });

		const failing = blockRequests.find((block) => block.received)!;

		failing.answer(403);

		expect(await writing).toMatchObject({ statusCode: 403, code: 'AuthorizationFailure' });

		await Promise.all(blockRequests.filter((block) => block !== failing).map((block) => block.closedEarly));

		expect(blockRequests).toHaveLength(4);
		expect(commits).toEqual([]);
		expect(source.destroyed).toBe(true);
	});

	test('cancels the block uploads when the source fails', async () => {
		const source = chunks(80 * MiB);
		const writing = settledError(createDriver().write('a.bin', source));
		const failure = new Error('Unexpected end of form');

		await fourBlocksStarted();
		source.destroy(failure);

		expect(await writing).toBe(failure);

		await Promise.all(blockRequests.map((block) => block.closedEarly));

		expect(blockRequests).toHaveLength(4);
		expect(commits).toEqual([]);
		expect(source.destroyed).toBe(true);
	});

	test('cancels the block uploads when the source closes without an error', async () => {
		const source = chunks(80 * MiB);
		const writing = settledError(createDriver().write('a.bin', source));

		await fourBlocksStarted();
		source.destroy();

		expect(await writing).toMatchObject({ code: 'ERR_STREAM_PREMATURE_CLOSE' });

		await Promise.all(blockRequests.map((block) => block.closedEarly));

		expect(blockRequests).toHaveLength(4);
		expect(commits).toEqual([]);
	});

	test('cancels a block upload waiting between retries', async () => {
		let retrying: string | undefined;
		let retryAnswers = 0;

		answerBlock = (block) => {
			retrying ??= block.id;
			if (block.id !== retrying) return;

			retryAnswers++;
			block.answer(500);
		};

		const writing = settledError(createDriver().write('a.bin', chunks(80 * MiB)));

		// The SDK retries a server error at once, then waits four seconds before the next attempt.
		await vi.waitFor(() => expect(retryAnswers).toBe(2), { timeout: 5000 });

		await vi.waitFor(() => expect(blockRequests.some((block) => block.received && block.id !== retrying)).toBe(true), {
			timeout: 5000,
		});

		const answered = performance.now();

		blockRequests.find((block) => block.received && block.id !== retrying)!.answer(403);

		expect(await writing).toMatchObject({ statusCode: 403 });
		expect(performance.now() - answered).toBeLessThan(3000);
		expect(attempts.get(retrying!)).toBe(2);
	});
});

describe('settling failed uploads', () => {
	type Submission = { signal: { aborted: boolean } | undefined; release: () => void; fail: (error: unknown) => void };

	let submissions: Submission[];

	beforeEach(() => {
		submissions = [];

		vi.spyOn(BlockBlobClient.prototype, 'stageBlock').mockImplementation(
			(_id, _body, _length, options) =>
				new Promise<BlockBlobStageBlockResponse>((_resolve, reject) => {
					submissions.push({
						signal: options?.abortSignal,
						release: () => reject(new Error('The operation was aborted.')),
						fail: reject,
					});
				})
		);
	});

	async function settlesAfterEveryBlock(writing: Promise<unknown>) {
		let settled = false;

		void writing.finally(() => (settled = true));

		await vi.waitFor(() => expect(submissions.every((submission) => submission.signal?.aborted)).toBe(true));
		await sleep(50);

		expect(settled).toBe(false);
		expect(submissions).toHaveLength(4);

		for (const submission of submissions.slice(0, -1)) submission.release();

		await sleep(50);

		expect(settled).toBe(false);

		submissions.at(-1)!.release();

		return writing;
	}

	test('waits for the started block uploads after one fails', async () => {
		const writing = settledError(createDriver().write('a.bin', chunks(80 * MiB)));
		const failure = Object.assign(new Error('Block failed'), { statusCode: 500 });

		await vi.waitFor(() => expect(submissions).toHaveLength(4));
		submissions[1]!.fail(failure);

		expect(await settlesAfterEveryBlock(writing)).toBe(failure);
	});

	test('waits for the started block uploads after the source fails', async () => {
		const source = chunks(80 * MiB);
		const writing = settledError(createDriver().write('a.bin', source));
		const failure = new Error('Unexpected end of form');

		await vi.waitFor(() => expect(submissions).toHaveLength(4));
		source.destroy(failure);

		expect(await settlesAfterEveryBlock(writing)).toBe(failure);
	});

	function deadSource(failure?: Error) {
		const source = new PassThrough();

		source.on('error', vi.fn());
		source.destroy(failure);

		return source;
	}

	test('refuses a source that has already failed', async () => {
		const uploadStream = vi.spyOn(BlockBlobClient.prototype, 'uploadStream');
		const failure = new Error('Download failed');

		expect(await settledError(createDriver().write('a.bin', deadSource(failure)))).toBe(failure);
		expect(uploadStream).not.toHaveBeenCalled();
		expect(BlockBlobClient.prototype.stageBlock).not.toHaveBeenCalled();
	});

	test('refuses a source that has already closed without an error', async () => {
		const uploadStream = vi.spyOn(BlockBlobClient.prototype, 'uploadStream');

		expect(await settledError(createDriver().write('a.bin', deadSource()))).toMatchObject({
			code: 'ERR_STREAM_PREMATURE_CLOSE',
		});

		expect(uploadStream).not.toHaveBeenCalled();
		expect(BlockBlobClient.prototype.stageBlock).not.toHaveBeenCalled();
	});
});
