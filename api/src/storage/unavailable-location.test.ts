import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { UnavailableLocation } from './unavailable-location.js';

const message = 'Storage location "broken" is unavailable: its driver "bogus" doesn\'t exist.';
const location = new UnavailableLocation({ message });

let directory: string;

beforeAll(async () => {
	directory = await mkdtemp(join(tmpdir(), 'cairncms-unavailable-location-'));
});

afterAll(async () => {
	await rm(directory, { recursive: true, force: true });
});

test.each([
	['read', () => location.read()],
	['write', () => location.write('file.txt', Readable.from(['bytes']))],
	['delete', () => location.delete()],
	['stat', () => location.stat()],
	['exists', () => location.exists()],
	['move', () => location.move()],
	['copy', () => location.copy()],
])('rejects %s with its reason', async (_operation, operation) => {
	await expect(operation()).rejects.toThrow(message);
});

test('rejects iterating list() with its reason', async () => {
	const iterate = async () => {
		for await (const filepath of location.list()) return filepath;

		return undefined;
	};

	await expect(iterate()).rejects.toThrow(message);
});

test('destroys the source of a write before rejecting', async () => {
	const source = Readable.from(['bytes']);

	await expect(location.write('file.txt', source)).rejects.toThrow(message);
	expect(source.destroyed).toBe(true);
});

test('closes a file the write was reading from', async () => {
	const path = join(directory, 'source.txt');
	await writeFile(path, 'bytes');

	const source = createReadStream(path);
	await once(source, 'open');
	const closed = once(source, 'close');

	await expect(location.write('file.txt', source)).rejects.toThrow(message);
	await closed;

	expect(source.destroyed).toBe(true);
	expect(source.closed).toBe(true);
});
