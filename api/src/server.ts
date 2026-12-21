import type { TerminusOptions } from '@godaddy/terminus';
import { createTerminus } from '@godaddy/terminus';
import type { Request } from 'express';
import { createServer as createHttpServer } from 'http';
import type { IncomingMessage, Server, ServerResponse } from 'http';
import { Server as HttpsServer } from 'https';
import { once } from 'lodash-es';
import qs from 'qs';
import createApp from './app.js';
import getDatabase from './database/index.js';
import emitter from './emitter.js';
import env from './env.js';
import logger from './logger.js';
import { getMessenger } from './messenger.js';
import { getConfigFromEnv } from './utils/get-config-from-env.js';
import { getSchema } from './utils/get-schema.js';
import { parseRequestTarget } from './utils/parse-request-target.js';
import { activateRealtime } from './websocket/controllers/index.js';

export let SERVER_ONLINE = true;

const REALTIME_SHUTDOWN_FAILED = 'WebSocket realtime shutdown did not complete in the grace period, forcing exit';

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;

	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error('shutdown timeout')), ms);
	});

	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function createServer(): Promise<Server> {
	const app = await createApp();
	const server = createHttpServer(app);

	Object.assign(server, getConfigFromEnv('SERVER_'));

	const shutdownTimeout =
		env['SERVER_SHUTDOWN_TIMEOUT'] >= 0 && env['SERVER_SHUTDOWN_TIMEOUT'] < Infinity
			? env['SERVER_SHUTDOWN_TIMEOUT']
			: 1000;

	const realtime = await activateRealtime({
		app,
		database: getDatabase(),
		messenger: getMessenger(),
		getSchema,
	});

	if (realtime) server.on('upgrade', realtime.handleUpgrade);

	server.on('request', function (req: IncomingMessage & Request, res: ServerResponse) {
		const startTime = process.hrtime();

		const complete = once(function (finished: boolean) {
			const elapsedTime = process.hrtime(startTime);
			const elapsedNanoseconds = elapsedTime[0] * 1e9 + elapsedTime[1];
			const elapsedMilliseconds = elapsedNanoseconds / 1e6;

			const previousIn = (req.socket as any)._metrics?.in || 0;
			const previousOut = (req.socket as any)._metrics?.out || 0;

			const metrics = {
				in: req.socket.bytesRead - previousIn,
				out: req.socket.bytesWritten - previousOut,
			};

			(req.socket as any)._metrics = {
				in: req.socket.bytesRead,
				out: req.socket.bytesWritten,
			};

			// Compatibility when supporting serving with certificates
			const protocol = server instanceof HttpsServer ? 'https' : 'http';

			const rawTarget = req.originalUrl || req.url;
			const urlInfo = parseRequestTarget(req);

			const info = {
				finished,
				request: {
					aborted: req.aborted,
					completed: req.complete,
					method: req.method,
					url: urlInfo ? urlInfo.href : rawTarget,
					path: urlInfo ? urlInfo.pathname : null,
					protocol,
					host: req.headers.host,
					size: metrics.in,
					query:
						typeof urlInfo?.query === 'string'
							? qs.parse(urlInfo.query, {
									depth: Number(env['QUERYSTRING_PARSE_DEPTH']),
									arrayLimit: Number(env['QUERYSTRING_ARRAY_LIMIT']),
							  })
							: {},
					headers: req.headers,
				},
				response: {
					status: res.statusCode,
					size: metrics.out,
					headers: res.getHeaders(),
				},
				// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A missing socket would throw in this response handler and stop the process.
				ip: req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
				duration: elapsedMilliseconds.toFixed(),
			};

			emitter.emitAction('response', info, {
				database: getDatabase(),
				schema: req.schema,
				accountability: req.accountability ?? null,
			});
		});

		res.once('finish', complete.bind(null, true));
		res.once('close', complete.bind(null, false));
	});

	const terminusOptions: TerminusOptions = {
		timeout: shutdownTimeout,
		signals: ['SIGINT', 'SIGTERM', 'SIGHUP'],
		beforeShutdown,
		onSignal,
		onShutdown,
	};

	createTerminus(server, terminusOptions);

	return server;

	async function beforeShutdown() {
		if (env['NODE_ENV'] !== 'development') {
			logger.info('Shutting down...');
		}

		SERVER_ONLINE = false;
	}

	async function onSignal() {
		if (realtime) {
			server.off('upgrade', realtime.handleUpgrade);

			try {
				await withTimeout(realtime.stop(), shutdownTimeout);
			} catch {
				logger.error(REALTIME_SHUTDOWN_FAILED);
				throw new Error('realtime shutdown failed');
			}
		}

		const database = getDatabase();
		await database.destroy();

		logger.info('Database connections destroyed');
	}

	async function onShutdown() {
		emitter.emitAction(
			'server.stop',
			{ server },
			{
				database: getDatabase(),
				schema: null,
				accountability: null,
			}
		);

		if (env['NODE_ENV'] !== 'development') {
			logger.info('CairnCMS shut down OK. Bye bye!');
		}
	}
}

export async function startServer(): Promise<void> {
	const server = await createServer();

	const host = env['HOST'];
	const port = env['PORT'];

	server
		.listen(port, host, () => {
			logger.info(`Server started at http://${host}:${port}`);

			emitter.emitAction(
				'server.start',
				{ server },
				{
					database: getDatabase(),
					schema: null,
					accountability: null,
				}
			);
		})
		.once('error', (err: any) => {
			if (err?.code === 'EADDRINUSE') {
				logger.error(`Port ${port} is already in use`);
				process.exit(1);
			} else {
				throw err;
			}
		});
}
