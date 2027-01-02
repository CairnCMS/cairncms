import { describe, expect, it } from 'vitest';
import { createCairnCMS, duplicateDashboard, rest } from '../src/index.js';

const SOURCE = '10000000-0000-4000-8000-000000000001';

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function clientAnswering(response: () => Response) {
	const calls: { url: string; init: RequestInit }[] = [];

	const fetch = async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		return response();
	};

	return { calls, client: createCairnCMS('http://localhost:8055', { globals: { fetch } }).with(rest()) };
}

describe('duplicateDashboard', () => {
	it('posts to the duplicate route with the optional name and no query', async () => {
		const { calls, client } = clientAnswering(
			() => new Response(JSON.stringify({ data: { id: 'copy' } }), { headers: { 'Content-Type': 'application/json' } })
		);

		await client.request(duplicateDashboard(SOURCE, { name: 'Sales (copy)' }));

		expect(calls).toHaveLength(1);
		expect(calls[0]!.init.method).toBe('POST');
		expect(new URL(calls[0]!.url).pathname).toBe(`/dashboards/${SOURCE}/duplicate`);
		expect(new URL(calls[0]!.url).search).toBe('');
		expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ name: 'Sales (copy)' });
	});

	it('returns the copy on 200', async () => {
		const { client } = clientAnswering(
			() =>
				new Response(JSON.stringify({ data: { id: 'copy', name: 'Sales (copy)' } }), {
					headers: { 'Content-Type': 'application/json' },
				})
		);

		await expect(client.request(duplicateDashboard(SOURCE))).resolves.toEqual({ id: 'copy', name: 'Sales (copy)' });
	});

	it('returns a copy the caller can read only part of, even without its id', async () => {
		const { client } = clientAnswering(() => json(200, { data: { name: 'Sales (copy)' } }));

		await expect(client.request(duplicateDashboard(SOURCE))).resolves.toEqual({ name: 'Sales (copy)' });
	});

	it('returns null on 204, when the caller cannot read the copy', async () => {
		const { client } = clientAnswering(() => new Response(null, { status: 204 }));

		await expect(client.request(duplicateDashboard(SOURCE))).resolves.toBeNull();
	});

	it.each([
		['a gateway error with no body type', () => new Response(null, { status: 502 }), 502],
		[
			'a server error described as problem JSON',
			() => new Response('{"title":"Down"}', { status: 500, headers: { 'Content-Type': 'application/problem+json' } }),
			500,
		],
		['a refusal', () => json(403, { errors: [{ message: 'Forbidden', extensions: { code: 'FORBIDDEN' } }] }), 403],
	])('rejects %s, keeping its response', async (_name, response, status) => {
		const { client } = clientAnswering(response);

		await expect(client.request(duplicateDashboard(SOURCE))).rejects.toMatchObject({
			errors: expect.anything(),
			response: { status },
		});
	});

	it.each([
		['a login page', () => new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } })],
		['a JSON body without data', () => json(200, { errors: [] })],
		['a JSON body with null data', () => json(200, { data: null })],
		['a JSON body with a list for data', () => json(200, { data: [{ id: 'copy' }] })],
	])('rejects %s answered with 200, rather than report a copy', async (_name, response) => {
		const { client } = clientAnswering(response);

		await expect(client.request(duplicateDashboard(SOURCE))).rejects.toEqual({
			errors: [{ message: 'The server did not answer with the dashboard copy.' }],
		});
	});

	it('rejects an empty key', () => {
		expect(() => duplicateDashboard('')()).toThrow('Key cannot be empty');
	});
});
