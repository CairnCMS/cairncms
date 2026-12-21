import { parse as parseBytesConfiguration } from 'bytes';
import type { RequestHandler } from 'express';
import { getCache, setCacheValue } from '../cache.js';
import env from '../env.js';
import logger from '../logger.js';
import { ExportService } from '../services/import-export.js';
import asyncHandler from '../utils/async-handler.js';
import { getCacheControlHeader } from '../utils/get-cache-headers.js';
import { getCacheKey } from '../utils/get-cache-key.js';
import { getDateFormatted } from '../utils/get-date-formatted.js';
import { isWebhookTriggerRoute } from '../utils/is-webhook-trigger-route.js';
import { getMilliseconds } from '../utils/get-milliseconds.js';
import { stringByteSize } from '../utils/get-string-byte-size.js';

export const respond: RequestHandler = asyncHandler(async (req, res) => {
	const { cache } = getCache();

	let exceedsMaxSize = false;

	if (env['CACHE_VALUE_MAX_SIZE'] !== false) {
		const valueSize = res.locals['payload'] ? stringByteSize(JSON.stringify(res.locals['payload'])) : 0;
		const maxSize = parseBytesConfiguration(env['CACHE_VALUE_MAX_SIZE']);
		exceedsMaxSize = valueSize > maxSize;
	}

	const isAuthRoute = req.originalUrl.startsWith('/auth');

	const isCacheableRequest =
		(req.method.toLowerCase() === 'get' || req.originalUrl.startsWith('/graphql')) && !isAuthRoute;

	const uncacheableControl = isWebhookTriggerRoute(req) ? 'no-store' : 'no-cache';

	if (
		isCacheableRequest &&
		env['CACHE_ENABLED'] === true &&
		cache &&
		!req.sanitizedQuery.export &&
		res.locals['cache'] !== false &&
		exceedsMaxSize === false
	) {
		let key: string | undefined = res.locals['cacheKey'];

		if (key === undefined) {
			try {
				key = getCacheKey(req);
			} catch (err: any) {
				logger.warn(err, `[cache] Couldn't compute cache key. ${err}`);
				res.locals['cache'] = false;
			}
		}

		if (key !== undefined) {
			try {
				await setCacheValue(cache, key, res.locals['payload'], getMilliseconds(env['CACHE_TTL']));
				await setCacheValue(cache, `${key}__expires_at`, { exp: Date.now() + getMilliseconds(env['CACHE_TTL'], 0) });
			} catch (err: any) {
				logger.warn(err, `[cache] Couldn't set key ${key}. ${err}`);
			}

			res.setHeader('Cache-Control', getCacheControlHeader(req, getMilliseconds(env['CACHE_TTL']), true, true));
			res.setHeader('Vary', 'Origin, Cache-Control');
		} else {
			res.setHeader('Cache-Control', uncacheableControl);
			res.setHeader('Vary', 'Origin, Cache-Control');
		}
	} else {
		// Don't cache anything by default
		res.setHeader('Cache-Control', uncacheableControl);
		res.setHeader('Vary', 'Origin, Cache-Control');
	}

	if (req.sanitizedQuery.export) {
		const exportService = new ExportService({ accountability: req.accountability ?? null, schema: req.schema });

		let filename = '';

		if (req.collection) {
			filename += req.collection;
		} else {
			filename += 'Export';
		}

		filename += ' ' + getDateFormatted();

		if (req.sanitizedQuery.export === 'json') {
			res.attachment(`${filename}.json`);
			res.set('Content-Type', 'application/json');
			return res.status(200).send(exportService.transform(res.locals['payload']?.data, 'json'));
		}

		if (req.sanitizedQuery.export === 'xml') {
			res.attachment(`${filename}.xml`);
			res.set('Content-Type', 'text/xml');
			return res.status(200).send(exportService.transform(res.locals['payload']?.data, 'xml'));
		}

		// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The export format can also be yaml, which the published Query type leaves out.
		if (req.sanitizedQuery.export === 'csv') {
			res.attachment(`${filename}.csv`);
			res.set('Content-Type', 'text/csv');
			return res.status(200).send(exportService.transform(res.locals['payload']?.data, 'csv'));
		}

		if (req.sanitizedQuery.export === 'yaml') {
			res.attachment(`${filename}.yaml`);
			res.set('Content-Type', 'text/yaml');
			return res.status(200).send(exportService.transform(res.locals['payload']?.data, 'yaml'));
		}
	}

	if (Buffer.isBuffer(res.locals['payload'])) {
		return res.end(res.locals['payload']);
	} else if (res.locals['payload']) {
		return res.json(res.locals['payload']);
	} else {
		return res.status(204).end();
	}
});
