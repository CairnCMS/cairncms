import { ForbiddenException, InvalidPayloadException } from '@cairncms/exceptions';
import formatTitle from '@cairncms/format-title';
import Busboy from 'busboy';
import type { RequestHandler } from 'express';
import express from 'express';
import Joi from 'joi';
import path from 'path';
import { respond } from '../middleware/respond.js';
import useCollection from '../middleware/use-collection.js';
import { validateBatch } from '../middleware/validate-batch.js';
import { FilesService } from '../services/files.js';
import { MetaService } from '../services/meta.js';
import { defaultStorageLocation } from '../storage/get-storage-locations.js';
import type { PrimaryKey } from '../types/index.js';
import asyncHandler from '../utils/async-handler.js';
import { dataOrNull } from '../utils/data-or-null.js';
import { getMaxUploadSize } from '../utils/get-max-upload-size.js';
import { resolveMimeType } from '../utils/mime-type.js';
import { sanitizeQuery } from '../utils/sanitize-query.js';

const router = express.Router();

router.use(useCollection('directus_files'));

export const multipartHandler: RequestHandler = (req, res, next) => {
	if (req.is('multipart/form-data') === false) return next();

	let headers;

	if (req.headers['content-type']) {
		headers = req.headers;
	} else {
		headers = {
			...req.headers,
			'content-type': 'application/octet-stream',
		};
	}

	const maxUploadSize = getMaxUploadSize();

	// Busboy fires `limit` (and sets stream.truncated) when a file REACHES fileSize, so set it to the cap
	// plus one byte to accept a file exactly at the cap and reject only what exceeds it.
	const busboy = Busboy({
		headers,
		defParamCharset: 'utf8',
		limits: { fileSize: maxUploadSize === undefined ? undefined : maxUploadSize + 1 },
	});

	const savedFiles: PrimaryKey[] = [];
	const service = new FilesService({ accountability: req.accountability, schema: req.schema });

	const existingPrimaryKey = req.params['pk'] || undefined;

	/**
	 * The order of the fields in multipart/form-data is important. We require that all fields
	 * are provided _before_ the files. This allows us to set the storage location, and create
	 * the row in directus_files async during the upload of the actual file.
	 */

	let disk: string | undefined;
	let payload: any = {};
	let fileCount = 0;
	let done = false;

	busboy.on('field', (fieldname, val) => {
		let fieldValue: string | null | boolean = val;

		if (typeof fieldValue === 'string' && fieldValue.trim() === 'null') fieldValue = null;
		if (typeof fieldValue === 'string' && fieldValue.trim() === 'false') fieldValue = false;
		if (typeof fieldValue === 'string' && fieldValue.trim() === 'true') fieldValue = true;

		if (fieldname === 'storage') {
			disk = val;
		}

		payload[fieldname] = fieldValue;
	});

	busboy.on('file', (_fieldname, fileStream, { filename, mimeType }) => {
		(async () => {
			if (done) {
				// A prior failure already resolved the request. Drain the stream so the parser can finish.
				fileStream.resume();
				return;
			}

			if (!filename) {
				fileStream.resume();
				return fail(new InvalidPayloadException(`File is missing filename`));
			}

			const { mimeType: normalizedMimeType, allowed } = resolveMimeType(mimeType);

			if (allowed === false) {
				fileStream.resume();
				return fail(new InvalidPayloadException(`File is of invalid content type`));
			}

			let storage: string;

			try {
				storage = payload.storage || (disk ?? defaultStorageLocation());
			} catch (error: any) {
				fileStream.resume();
				return fail(error);
			}

			fileCount++;

			if (!existingPrimaryKey) {
				if (!payload.title) {
					payload.title = formatTitle(path.parse(filename).name);
				}

				payload.filename_download = filename;
			}

			const payloadWithRequiredFields = {
				...payload,
				type: normalizedMimeType,
				storage,
			};

			// Clear the payload for the next to-be-uploaded file
			payload = {};

			try {
				const primaryKey = await service.uploadOne(fileStream, payloadWithRequiredFields, existingPrimaryKey);
				savedFiles.push(primaryKey);
				tryDone();
			} catch (error: any) {
				fail(error);
			}

			return undefined;
		})().catch(fail);
	});

	busboy.on('error', (error: Error) => {
		fail(error);
	});

	busboy.on('close', () => {
		tryDone();
	});

	req.pipe(busboy);

	function fail(error: Error) {
		if (done) return;
		done = true;
		next(error);
	}

	function tryDone() {
		if (done) return;

		if (savedFiles.length === fileCount) {
			if (fileCount === 0) {
				return fail(new InvalidPayloadException(`No files were included in the body`));
			}

			done = true;
			res.locals['savedFiles'] = savedFiles;
			next();
		}
	}
};

router.post(
	'/',
	asyncHandler(multipartHandler),
	asyncHandler(async (req, res, next) => {
		const service = new FilesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		let keys: PrimaryKey | PrimaryKey[];

		if (req.is('multipart/form-data')) {
			keys = res.locals['savedFiles'];
		} else {
			keys = await service.createOne(req.body);
		}

		try {
			if (Array.isArray(keys) && keys.length > 1) {
				const records = await service.readMany(keys, req.sanitizedQuery);

				res.locals['payload'] = {
					data: records,
				};
			} else {
				const key = Array.isArray(keys) ? keys[0]! : keys;
				const record = await service.readOne(key, req.sanitizedQuery);

				res.locals['payload'] = {
					data: record,
				};
			}
		} catch (error: any) {
			if (error instanceof ForbiddenException) {
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond
);

const importSchema = Joi.object({
	url: Joi.string().required(),
	data: Joi.object(),
});

router.post(
	'/import',
	asyncHandler(async (req, res, next) => {
		const { error } = importSchema.validate(req.body);

		if (error) {
			throw new InvalidPayloadException(error.message);
		}

		const service = new FilesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const primaryKey = await service.importOne(req.body.url, req.body.data);

		try {
			const record = await service.readOne(primaryKey, req.sanitizedQuery);
			res.locals['payload'] = { data: dataOrNull(record) };
		} catch (error: any) {
			if (error instanceof ForbiddenException) {
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond
);

const readHandler = asyncHandler(async (req, res, next) => {
	const service = new FilesService({
		accountability: req.accountability,
		schema: req.schema,
	});

	const metaService = new MetaService({
		accountability: req.accountability,
		schema: req.schema,
	});

	let result;

	if (req.singleton) {
		result = await service.readSingleton(req.sanitizedQuery);
	} else if (req.body.keys) {
		result = await service.readMany(req.body.keys, req.sanitizedQuery);
	} else {
		result = await service.readByQuery(req.sanitizedQuery);
	}

	const meta = await metaService.getMetaForQuery('directus_files', req.sanitizedQuery);

	res.locals['payload'] = { data: result, meta };
	return next();
});

router.get('/', validateBatch('read'), readHandler, respond);
router.search('/', validateBatch('read'), readHandler, respond);

router.get(
	'/:pk',
	asyncHandler(async (req, res, next) => {
		const service = new FilesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const record = await service.readOne(req.params['pk']!, req.sanitizedQuery);
		res.locals['payload'] = { data: dataOrNull(record) };
		return next();
	}),
	respond
);

router.patch(
	'/',
	validateBatch('update'),
	asyncHandler(async (req, res, next) => {
		const service = new FilesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		let keys: PrimaryKey[];

		if (Array.isArray(req.body)) {
			keys = await service.updateBatch(req.body);
		} else if (req.body.keys) {
			keys = await service.updateMany(req.body.keys, req.body.data);
		} else {
			const sanitizedQuery = sanitizeQuery(req.body.query, req.accountability);
			keys = await service.updateByQuery(sanitizedQuery, req.body.data);
		}

		try {
			const result = await service.readMany(keys, req.sanitizedQuery);
			res.locals['payload'] = { data: dataOrNull(result) };
		} catch (error: any) {
			if (error instanceof ForbiddenException) {
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond
);

router.patch(
	'/:pk',
	asyncHandler(multipartHandler),
	asyncHandler(async (req, res, next) => {
		const service = new FilesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.updateOne(req.params['pk']!, req.body);

		try {
			const record = await service.readOne(req.params['pk']!, req.sanitizedQuery);
			res.locals['payload'] = { data: dataOrNull(record) };
		} catch (error: any) {
			if (error instanceof ForbiddenException) {
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond
);

router.delete(
	'/',
	validateBatch('delete'),
	asyncHandler(async (req, _res, next) => {
		const service = new FilesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		if (Array.isArray(req.body)) {
			await service.deleteMany(req.body);
		} else if (req.body.keys) {
			await service.deleteMany(req.body.keys);
		} else {
			const sanitizedQuery = sanitizeQuery(req.body.query, req.accountability);
			await service.deleteByQuery(sanitizedQuery);
		}

		return next();
	}),
	respond
);

router.delete(
	'/:pk',
	asyncHandler(async (req, _res, next) => {
		const service = new FilesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.deleteOne(req.params['pk']!);

		return next();
	}),
	respond
);

export default router;
