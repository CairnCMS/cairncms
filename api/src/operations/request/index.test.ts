import { afterEach, expect, test, vi } from 'vitest';

const axiosDefault = vi.fn();

vi.mock('../../request/index.js', () => ({
	getAxios: () =>
		axiosDefault.mockResolvedValue({
			status: 200,
			statusText: 'OK',
			headers: {},
			data: {},
		}),
}));

const url = '/';
const method = 'POST';

import config from './index.js';

afterEach(() => {
	vi.clearAllMocks();
});

test('no headers configured', async () => {
	const body = 'body';
	await config.handler({ url, method, body }, {} as any);

	expect(axiosDefault).toHaveBeenCalledWith(
		expect.objectContaining({
			url,
			method,
			data: body,
			headers: {},
		})
	);
});

test('headers array is converted to object', async () => {
	const body = 'body';

	const headers = [
		{ header: 'header1', value: 'value1' },
		{ header: 'header2', value: 'value2' },
	];

	await config.handler({ url, method, body, headers }, {} as any);

	expect(axiosDefault).toHaveBeenCalledWith(
		expect.objectContaining({
			url,
			method,
			data: body,
			headers: expect.objectContaining({
				header1: 'value1',
				header2: 'value2',
			}),
		})
	);
});

test('should not automatically set Content-Type header when it is already defined', async () => {
	const body = 'body';
	const headers = [{ header: 'Content-Type', value: 'application/octet-stream' }];
	await config.handler({ url, method, body, headers }, {} as any);

	expect(axiosDefault).toHaveBeenCalledWith(
		expect.objectContaining({
			url,
			method,
			data: body,
			headers: expect.objectContaining({
				'Content-Type': expect.not.stringContaining('application/json'),
			}),
		})
	);
});

test('should not automatically set Content-Type header to "application/json" when the body is not a valid JSON string', async () => {
	const body = '"a": "b"';
	const headers = [{ header: 'header1', value: 'value1' }];
	await config.handler({ url, method, body, headers }, {} as any);

	expect(axiosDefault).toHaveBeenCalledWith(
		expect.objectContaining({
			url,
			method,
			data: body,
			headers: expect.not.objectContaining({
				'Content-Type': 'application/json',
			}),
		})
	);
});

test('should automatically set Content-Type header to "application/json" when the body is a valid JSON string', async () => {
	const body = '{ "a": "b" }';
	const headers = [{ header: 'header1', value: 'value1' }];
	await config.handler({ url, method, body, headers }, {} as any);

	expect(axiosDefault).toHaveBeenCalledWith(
		expect.objectContaining({
			url,
			method,
			data: body,
			headers: expect.objectContaining({
				header1: 'value1',
				'Content-Type': 'application/json',
			}),
		})
	);
});

test.each([
	['https://api.example.com/orders', 'https://api.example.com/orders?api_key=a%20b%26c&page=2'],
	['https://api.example.com/orders?status=open', 'https://api.example.com/orders?status=open&api_key=a%20b%26c&page=2'],
	['https://api.example.com/orders?', 'https://api.example.com/orders?api_key=a%20b%26c&page=2'],
	[
		'https://api.example.com/orders?status=open&',
		'https://api.example.com/orders?status=open&api_key=a%20b%26c&page=2',
	],
	['https://api.example.com/orders#top', 'https://api.example.com/orders?api_key=a%20b%26c&page=2#top'],
	[
		'https://api.example.com/search?q=In stock?',
		'https://api.example.com/search?q=In%20stock?&api_key=a%20b%26c&page=2',
	],
])('appends encoded query parameters to %s, after any already in the URL', async (written, sent) => {
	const query = [
		{ name: 'api_key', value: 'a b&c' },
		{ name: 'page', value: 2 },
	];

	await config.handler({ url: written, method: 'GET', body: null, query }, {} as any);

	expect(axiosDefault).toHaveBeenCalledWith(expect.objectContaining({ url: sent }));
});

test('encodes a query parameter name and keeps a comma-separated value intact once decoded', async () => {
	await config.handler(
		{ url: 'https://api.example.com/search', method: 'GET', body: null, query: [{ name: 'tags[]', value: 'a,b' }] },
		{} as any
	);

	const sent = new URL(axiosDefault.mock.calls[0]![0].url);

	expect(sent.search).toBe('?tags%5B%5D=a%2Cb');
	expect(sent.searchParams.get('tags[]')).toBe('a,b');
});

test.each([undefined, null, []])('keeps the URL handling unchanged with no query parameters (%j)', async (query) => {
	await config.handler(
		{ url: 'https://api.example.com/a b?x=1', method: 'GET', body: null, ...(query !== undefined && { query }) },
		{} as any
	);

	expect(axiosDefault).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://api.example.com/a%20b?x=1' }));
});
