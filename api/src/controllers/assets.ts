import { InvalidQueryException } from '@cairncms/exceptions';
import type { Range } from '@cairncms/storage';
import { parseJSON } from '@cairncms/utils';
import contentDisposition from 'content-disposition';
import { Router } from 'express';
import { merge, pick } from 'lodash-es';
import { finished } from 'node:stream';
import { ASSET_TRANSFORM_QUERY_KEYS, SYSTEM_ASSET_ALLOW_LIST } from '../constants.js';
import getDatabase from '../database/index.js';
import env from '../env.js';
import { RangeNotSatisfiableException } from '../exceptions/index.js';
import logger from '../logger.js';
import extractCookieSession from '../middleware/extract-cookie-session.js';
import useCollection from '../middleware/use-collection.js';
import { AssetsService } from '../services/assets.js';
import { NO_QUERY_ALIASES, PayloadService } from '../services/payload.js';
import type { TransformationFormat, TransformationParams } from '../types/assets.js';
import { TransformationMethods } from '../types/assets.js';
import asyncHandler from '../utils/async-handler.js';
import { getCacheControlHeader } from '../utils/get-cache-headers.js';
import { getConfigFromEnv } from '../utils/get-config-from-env.js';
import { getMilliseconds } from '../utils/get-milliseconds.js';

const router = Router();

router.use(useCollection('directus_files'));
router.use(extractCookieSession);

router.get(
	'/:pk/:filename?',
	// Validate query params
	asyncHandler(async (req, res, next) => {
		const payloadService = new PayloadService('directus_settings', { schema: req.schema });

		const settingsFields = req.schema.collections['directus_settings']?.fields;

		const defaults = {
			storage_asset_presets: [],
			storage_asset_transform: settingsFields?.['storage_asset_transform']?.defaultValue ?? 'none',
			storage_asset_public_transforms: settingsFields?.['storage_asset_public_transforms']?.defaultValue ?? false,
		};

		const database = getDatabase();

		const savedAssetSettings = await database
			.select('storage_asset_presets', 'storage_asset_transform', 'storage_asset_public_transforms')
			.from('directus_settings')
			.first();

		if (savedAssetSettings) {
			await payloadService.processValues('read', savedAssetSettings, NO_QUERY_ALIASES);
		}

		const assetSettings = savedAssetSettings || defaults;

		const transformation = pick(req.query, ASSET_TRANSFORM_QUERY_KEYS);

		if ('key' in transformation && Object.keys(transformation).length > 1) {
			throw new InvalidQueryException(`You can't combine the "key" query parameter with any other transformation.`);
		}

		if ('transforms' in transformation) {
			let transforms: unknown;

			try {
				transforms = parseJSON(transformation['transforms'] as string);
			} catch {
				throw new InvalidQueryException(`"transforms" Parameter needs to be a JSON array of allowed transformations.`);
			}

			if (!Array.isArray(transforms)) {
				throw new InvalidQueryException(`"transforms" Parameter needs to be a JSON array of allowed transformations.`);
			}

			if (transforms.length > Number(env['ASSETS_TRANSFORM_MAX_OPERATIONS'])) {
				throw new InvalidQueryException(
					`"transforms" Parameter is only allowed ${env['ASSETS_TRANSFORM_MAX_OPERATIONS']} transformations.`
				);
			}

			transforms.forEach((transform) => {
				const name = transform[0];

				if (!TransformationMethods.includes(name)) {
					throw new InvalidQueryException(`"transforms" Parameter does not allow "${name}" as a transformation.`);
				}
			});

			transformation['transforms'] = transforms;
		}

		const systemKeys = SYSTEM_ASSET_ALLOW_LIST.map((transformation) => transformation['key']!);

		const allKeys: string[] = [
			...systemKeys,
			...(assetSettings.storage_asset_presets || []).map(
				(transformation: TransformationParams) => transformation['key']
			),
		];

		res.locals['shortcuts'] = [...SYSTEM_ASSET_ALLOW_LIST, ...(assetSettings.storage_asset_presets || [])];
		res.locals['transformation'] = transformation;

		const keys = Object.keys(transformation);

		if (keys.length === 0 || (keys.length === 1 && transformation['transforms']?.length === 0)) {
			return next();
		}

		if (assetSettings.storage_asset_transform === 'all') {
			if (transformation['key'] && allKeys.includes(transformation['key'] as string) === false) {
				throw new InvalidQueryException(`Key "${transformation['key']}" isn't configured.`);
			}

			const advanced = Array.isArray(transformation['transforms']) && transformation['transforms'].length > 0;

			if (advanced && !assetSettings.storage_asset_public_transforms && !req.accountability?.user) {
				throw new InvalidQueryException(`Advanced transformations require authentication.`);
			}

			return next();
		} else if (assetSettings.storage_asset_transform === 'presets') {
			if (allKeys.includes(transformation['key'] as string)) return next();
			throw new InvalidQueryException(`Only configured presets can be used in asset generation.`);
		} else {
			if (transformation['key'] && systemKeys.includes(transformation['key'] as string)) return next();
			throw new InvalidQueryException(`Dynamic asset generation has been disabled for this project.`);
		}
	}),

	asyncHandler(async (req, res, next) => {
		const helmet = await import('helmet');

		return helmet.contentSecurityPolicy(
			merge(
				{
					useDefaults: false,
					directives: {
						defaultSrc: ['none'],
					},
				},
				getConfigFromEnv('ASSETS_CONTENT_SECURITY_POLICY')
			)
		)(req, res, next);
	}),

	// Return file
	asyncHandler(async (req, res) => {
		const id = req.params['pk']!.substring(0, 36);

		const service = new AssetsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const vary = ['Origin', 'Cache-Control'];

		const transformationParams: TransformationParams = res.locals['transformation'].key
			? (res.locals['shortcuts'] as TransformationParams[]).find(
					(transformation) => transformation['key'] === res.locals['transformation'].key
			  )
			: res.locals['transformation'];

		let acceptFormat: TransformationFormat | undefined;

		if (transformationParams.format === 'auto') {
			if (req.headers.accept?.includes('image/avif')) {
				acceptFormat = 'avif';
			} else if (req.headers.accept?.includes('image/webp')) {
				acceptFormat = 'webp';
			}

			vary.push('Accept');
		}

		let range: Range | undefined = undefined;

		if (req.headers.range) {
			const rangeParts = /^bytes=([0-9]*)-([0-9]*)/i.exec(req.headers.range);

			if (rangeParts && rangeParts.length > 1) {
				range = {
					start: undefined,
					end: undefined,
				};

				if (rangeParts[1]) {
					range.start = Number(rangeParts[1]);
					if (Number.isNaN(range.start)) throw new RangeNotSatisfiableException(range);
				}

				if (rangeParts[2]) {
					range.end = Number(rangeParts[2]);
					if (Number.isNaN(range.end)) throw new RangeNotSatisfiableException(range);
				}
			}
		}

		if (req.method.toLowerCase() === 'head') {
			const { file, stat, transformed } = await service.statAsset(id, { transformationParams, acceptFormat });

			const filename = req.params['filename'] ?? file.filename_download;
			res.attachment(filename);
			res.setHeader('Content-Type', file.type);
			res.setHeader('Accept-Ranges', transformed ? 'none' : 'bytes');

			res.setHeader('Cache-Control', getCacheControlHeader(req, getMilliseconds(env['ASSETS_CACHE_TTL']), false, true));

			res.setHeader('Vary', vary.join(', '));

			const unixTime = Date.parse(file.modified_on);

			if (!Number.isNaN(unixTime)) {
				res.setHeader('Last-Modified', new Date(unixTime).toUTCString());
			}

			if ('download' in req.query === false) {
				res.setHeader('Content-Disposition', contentDisposition(filename, { type: 'inline' }));
			}

			if (stat) {
				res.setHeader('Content-Length', stat.size);
			}

			res.status(200);
			return res.end();
		}

		const {
			stream,
			file,
			stat,
			range: applied,
			transformed,
		} = await service.getAsset(id, { transformationParams, acceptFormat }, range);

		try {
			const filename = req.params['filename'] ?? file.filename_download;
			res.attachment(filename);
			res.setHeader('Content-Type', file.type);
			res.setHeader('Accept-Ranges', transformed ? 'none' : 'bytes');
			res.setHeader('Cache-Control', getCacheControlHeader(req, getMilliseconds(env['ASSETS_CACHE_TTL']), false, true));
			res.setHeader('Vary', vary.join(', '));

			const unixTime = Date.parse(file.modified_on);

			if (!Number.isNaN(unixTime)) {
				const lastModifiedDate = new Date(unixTime);
				res.setHeader('Last-Modified', lastModifiedDate.toUTCString());
			}

			if (applied) {
				res.setHeader('Content-Range', `bytes ${applied.start}-${applied.end}/${stat.size}`);
				res.status(206);
				res.setHeader('Content-Length', applied.end - applied.start + 1);
			} else {
				res.setHeader('Content-Length', stat.size);
			}

			if ('download' in req.query === false) {
				res.setHeader('Content-Disposition', contentDisposition(filename, { type: 'inline' }));
			}
		} catch (error) {
			stream.destroy();
			throw error;
		}

		// Reading must stop whenever the response ends, including when the client disconnects. Otherwise
		// a source that pipe() has paused keeps its storage connection open.
		finished(res, () => stream.destroy());

		stream.on('error', (e) => {
			logger.error(e, `Couldn't stream file ${file.id} to the client`);

			if (!res.headersSent) {
				res.removeHeader('Content-Type');
				res.removeHeader('Content-Disposition');
				res.removeHeader('Cache-Control');
				res.removeHeader('Content-Range');

				res.status(500).json({
					errors: [
						{
							message: 'An unexpected error occurred.',
							extensions: {
								code: 'INTERNAL_SERVER_ERROR',
							},
						},
					],
				});
			} else {
				res.destroy();
			}
		});

		stream.pipe(res);

		return undefined;
	})
);

export default router;
