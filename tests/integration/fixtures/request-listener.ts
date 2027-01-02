import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createEnvironmentTest, apiFixtures, type EnvironmentOptions } from './environment';
import { capturePrerequisite, requirePrerequisite, type Prerequisite } from './prerequisite';

export type ReceivedRequest = {
	method: string;
	path: string;
	query: URLSearchParams;
	headers: http.IncomingHttpHeaders;
	body: string;
};

export type RequestListener = {
	origin: string;
	/** Requests received since the case began. */
	readonly received: readonly ReceivedRequest[];
};

type OwnedListener = { origin: string; received: ReceivedRequest[] };

async function withRequestListener(ready: (listener: OwnedListener) => Promise<void>): Promise<void> {
	const received: ReceivedRequest[] = [];

	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk));

		req.on('end', () => {
			const target = new URL(req.url ?? '/', 'http://listener');

			received.push({
				method: req.method ?? '',
				path: target.pathname,
				query: target.searchParams,
				headers: req.headers,
				body: Buffer.concat(chunks).toString('utf8'),
			});

			// Echoing the target lets a case find its own error in the API's log.
			const echo = { received: req.headers['x-api-key'] ?? null, target: req.url ?? null };

			if (target.pathname === '/echo' || target.pathname === '/reject') {
				res.writeHead(target.pathname === '/echo' ? 200 : 400, { 'content-type': 'application/json' });
				res.end(JSON.stringify(echo));
				return;
			}

			// Like Express's default 404, this names the path without its query.
			if (target.pathname.startsWith('/hooks/')) {
				res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
				res.end(`<pre>Cannot ${req.method} ${target.pathname}</pre>`);
				return;
			}

			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ ok: true }));
		});
	});

	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);

			server.listen(0, '127.0.0.1', () => {
				server.removeListener('error', reject);
				resolve();
			});
		});

		await ready({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received });
	} finally {
		if (server.listening) {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
		}
	}
}

/** Starts one listener for the file before the API, so its origin can appear in the API's configuration. */
export function createRequestListenerTest(configure: (origin: string) => EnvironmentOptions) {
	return createEnvironmentTest()
		.extend<{
			listenerState: Prerequisite<OwnedListener>;
			listener: RequestListener;
			configurationState: Prerequisite<EnvironmentOptions>;
		}>({
			listenerState: [
				async ({ teardownFailures }, use) => {
					await capturePrerequisite(withRequestListener, use, teardownFailures);
				},
				{ scope: 'file' },
			],
			configurationState: [
				async ({ listenerState }, use) => {
					if (!listenerState.ok) return use(listenerState);
					await use({ ok: true, value: configure(listenerState.value.origin) });
				},
				{ scope: 'file' },
			],
			listener: async ({ listenerState, task, skip }, use) => {
				const listener = requirePrerequisite(listenerState, 'request listener', { task, skip });
				listener.received.length = 0;
				await use(listener);
			},
		})
		.extend(apiFixtures);
}
