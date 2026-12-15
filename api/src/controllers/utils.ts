import {
	ForbiddenException,
	InvalidPayloadException,
	InvalidQueryException,
	UnsupportedMediaTypeException,
} from '@cairncms/exceptions';
import Busboy from 'busboy';
import { Router } from 'express';
import Joi from 'joi';
import { flushCaches } from '../cache.js';
import logger from '../logger.js';
import collectionExists from '../middleware/collection-exists.js';
import { respond } from '../middleware/respond.js';
import { ExportService, ImportService } from '../services/import-export.js';
import { RevisionsService } from '../services/revisions.js';
import { UtilsService } from '../services/utils.js';
import asyncHandler from '../utils/async-handler.js';
import { generateHash } from '../utils/generate-hash.js';
import { safeLogFragment } from '../utils/safe-log-fragment.js';
import { sanitizeQuery } from '../utils/sanitize-query.js';
import { baseLimitSchema, validateDeepQueryLimits } from '../utils/validate-query.js';
import { verifyHash } from '../utils/verify-hash.js';

const router = Router();

router.get(
	'/random/string',
	asyncHandler(async (req, res) => {
		const { nanoid } = await import('nanoid');

		const rawLength = req.query?.['length'];
		const length = rawLength === undefined ? 32 : Number(rawLength);

		if (!Number.isInteger(length) || length < 1 || length > 500) {
			throw new InvalidQueryException(`"length" must be a positive integer no greater than 500`);
		}

		const string = nanoid(length);

		return res.json({ data: string });
	})
);

router.post(
	'/hash/generate',
	asyncHandler(async (req, res) => {
		if (req.accountability?.admin !== true) {
			throw new ForbiddenException();
		}

		if (!req.body?.string) {
			throw new InvalidPayloadException(`"string" is required`);
		}

		const hash = await generateHash(req.body.string);

		return res.json({ data: hash });
	})
);

router.post(
	'/hash/verify',
	asyncHandler(async (req, res) => {
		if (req.accountability?.admin !== true) {
			throw new ForbiddenException();
		}

		if (!req.body?.string) {
			throw new InvalidPayloadException(`"string" is required`);
		}

		if (!req.body?.hash) {
			throw new InvalidPayloadException(`"hash" is required`);
		}

		const result = await verifyHash(req.body.hash, req.body.string);

		return res.json({ data: result });
	})
);

const SortSchema = Joi.object({
	item: Joi.alternatives(Joi.string(), Joi.number()).required(),
	to: Joi.alternatives(Joi.string(), Joi.number()).required(),
});

router.post(
	'/sort/:collection',
	collectionExists,
	asyncHandler(async (req, res) => {
		const { error } = SortSchema.validate(req.body);
		if (error) throw new InvalidPayloadException(error.message);

		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.sort(req.collection, req.body);

		return res.status(200).end();
	})
);

router.post(
	'/revert/:revision',
	asyncHandler(async (req, _res, next) => {
		const service = new RevisionsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.revert(req.params['revision']!);
		next();
	}),
	respond
);

router.post(
	'/import/:collection',
	collectionExists,
	asyncHandler(async (req, res, next) => {
		if (req.is('multipart/form-data') === false)
			throw new UnsupportedMediaTypeException(`Unsupported Content-Type header`);

		const service = new ImportService({
			accountability: req.accountability,
			schema: req.schema,
		});

		let headers;

		if (req.headers['content-type']) {
			headers = req.headers;
		} else {
			headers = {
				...req.headers,
				'content-type': 'application/octet-stream',
			};
		}

		const busboy = Busboy({ headers });

		busboy.on('file', (_fieldname, fileStream, { mimeType }) => {
			(async () => {
				try {
					await service.import(req.params['collection']!, mimeType, fileStream);
				} catch (err: any) {
					return next(err);
				}

				return res.status(200).end();
			})().catch(next);
		});

		busboy.on('error', (err: Error) => next(err));

		req.pipe(busboy);
	})
);

router.post(
	'/export/:collection',
	collectionExists,
	asyncHandler(async (req, _res, next) => {
		if (!req.body.query) {
			throw new InvalidPayloadException(`"query" is required.`);
		}

		if (!req.body.format) {
			throw new InvalidPayloadException(`"format" is required.`);
		}

		const service = new ExportService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const rawLimit = req.body.query.limit;
		let requestedUnlimited = false;

		if (rawLimit !== undefined && rawLimit !== null) {
			const { error: limitError, value: limitValue } = baseLimitSchema.validate(rawLimit);
			if (limitError) throw new InvalidQueryException(limitError.message);
			requestedUnlimited = limitValue === -1;
		}

		const sanitizedQuery = sanitizeQuery(req.body.query, req.accountability ?? null, { applyDefaultLimit: false });

		if (sanitizedQuery.deep) {
			validateDeepQueryLimits(sanitizedQuery.deep);
		}

		// File-backed batched exports keep the unlimited request meaning, so the sanitized
		// response-cardinality maximum must not replace an explicit -1.
		if (requestedUnlimited) {
			sanitizedQuery.limit = -1;
		}

		// We're not awaiting this, as it's supposed to run async in the background
		service
			.exportToFile(req.params['collection']!, sanitizedQuery, req.body.format, {
				file: req.body.file,
			})
			.catch(() => {
				logger.error(`The export of "${safeLogFragment(req.params['collection'])}" failed`);
			});

		return next();
	}),
	respond
);

router.post(
	'/cache/clear',
	asyncHandler(async (req, res) => {
		if (req.accountability?.admin !== true) {
			throw new ForbiddenException();
		}

		await flushCaches(true);

		res.status(200).end();
	})
);

export default router;
