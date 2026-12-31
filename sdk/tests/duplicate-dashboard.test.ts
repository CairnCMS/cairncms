import { describe, expect, it } from 'vitest';
import { createCairnCMS, duplicateDashboard, rest } from '../src/index.js';

const SOURCE = '10000000-0000-4000-8000-000000000001';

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

	it('returns null on 204, when the caller cannot read the copy', async () => {
		const { client } = clientAnswering(() => new Response(null, { status: 204 }));

		await expect(client.request(duplicateDashboard(SOURCE))).resolves.toBeNull();
	});

	it('rejects an empty key', () => {
		expect(() => duplicateDashboard('')()).toThrow('Key cannot be empty');
	});
});
