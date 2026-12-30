import { ForbiddenException, ServiceUnavailableException } from '@cairncms/exceptions';
import type { Range, Stat } from '@cairncms/storage';
import type { Accountability } from '@cairncms/types';
import type { Knex } from 'knex';
import { clamp } from 'lodash-es';
import { contentType } from 'mime-types';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import hash from 'object-hash';
import path from 'path';
import sharp, { type Sharp, type SharpOptions } from 'sharp';
import validateUUID from 'uuid-validate';
import { SUPPORTED_IMAGE_TRANSFORM_FORMATS } from '../constants.js';
import getDatabase from '../database/index.js';
import env from '../env.js';
import { IllegalAssetTransformation } from '../exceptions/illegal-asset-transformation.js';
import { RangeNotSatisfiableException } from '../exceptions/range-not-satisfiable.js';
import logger from '../logger.js';
import { getStorage } from '../storage/index.js';
import type { AbstractServiceOptions, File, Transformation, TransformationSet } from '../types/index.js';
import { getConfigFromEnv } from '../utils/get-config-from-env.js';
import { getMilliseconds } from '../utils/get-milliseconds.js';
import * as TransformationUtils from '../utils/transformations.js';
import { AuthorizationService } from './authorization.js';

type StorageLocation = Awaited<ReturnType<typeof getStorage>>['location'] extends (name: string) => infer L ? L : never;

type ResolvedAsset = {
	file: File;
	storageLocation: StorageLocation;
	sourceFilename: string;
	transforms: Transformation[];
	transformedFilename: string | null;
	transformedExists: boolean;
};

type ByteRange = { start: number; end: number };

/**
 * The inclusive byte range a request asks for, within a stored file of `size` bytes. An empty file gets no range,
 * because no `Content-Range` can describe zero bytes.
 */
function rangeWithin(range: Range, size: number): ByteRange | undefined {
	if (size === 0) return undefined;

	const { start, end } = range;
	const lastByte = size - 1;

	if (end !== undefined && end < 0) throw new RangeNotSatisfiableException(range, size);

	if (start === undefined) {
		if (end === undefined || end === 0) throw new RangeNotSatisfiableException(range, size);
		return { start: Math.max(size - end, 0), end: lastByte };
	}

	const first = Math.max(start, 0);

	if (first > lastByte || (end !== undefined && end < first)) throw new RangeNotSatisfiableException(range, size);

	return { start: first, end: Math.min(end ?? lastByte, lastByte) };
}

let activeTransforms = 0;

export class AssetsService {
	knex: Knex;
	accountability: Accountability | null;
	authorizationService: AuthorizationService;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.authorizationService = new AuthorizationService(options);
	}

	async statAsset(
		id: string,
		transformation: TransformationSet = { transformationParams: {} }
	): Promise<{ file: any; stat: Stat | null; transformed: boolean }> {
		const { file, storageLocation, sourceFilename, transformedFilename, transformedExists } = await this._resolveAsset(
			id,
			transformation
		);

		if (transformedFilename) {
			if (transformedExists) {
				return { file, stat: await storageLocation.stat(transformedFilename), transformed: true };
			}

			return { file, stat: null, transformed: true };
		}

		return { file, stat: await storageLocation.stat(sourceFilename), transformed: false };
	}

	async getAsset(
		id: string,
		transformation: TransformationSet = { transformationParams: {} },
		range?: Range
	): Promise<{ stream: Readable; file: any; stat: Stat; range: ByteRange | undefined; transformed: boolean }> {
		const { file, storageLocation, sourceFilename, transforms, transformedFilename, transformedExists } =
			await this._resolveAsset(id, transformation);

		if (!transformedFilename) {
			const stat = await storageLocation.stat(sourceFilename);
			const applied = range ? rangeWithin(range, stat.size) : undefined;

			return {
				stream: await storageLocation.read(sourceFilename, applied),
				file,
				stat,
				range: applied,
				transformed: false,
			};
		}

		if (transformedExists) {
			const stat = await storageLocation.stat(transformedFilename);

			return {
				stream: await storageLocation.read(transformedFilename),
				file,
				stat,
				range: undefined,
				transformed: true,
			};
		}

		// Dimension precheck must precede the read stream; sharp's own limitInputPixels fires too late.
		const { width, height } = file;

		if (
			!width ||
			!height ||
			width > env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION'] ||
			height > env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION']
		) {
			throw new IllegalAssetTransformation(
				`Image is too large to be transformed, or image size couldn't be determined.`
			);
		}

		if (activeTransforms >= env['ASSETS_TRANSFORM_MAX_CONCURRENT']) {
			throw new ServiceUnavailableException('Server too busy', {
				service: 'files',
			});
		}

		activeTransforms++;

		try {
			const options: SharpOptions = {
				limitInputPixels: Math.pow(env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION'], 2),
				sequentialRead: true,
				failOn: env['ASSETS_INVALID_IMAGE_SENSITIVITY_LEVEL'],
			};

			const configure = (transformer: Sharp): Sharp => {
				transformer.timeout({
					seconds: clamp(Math.round(getMilliseconds(env['ASSETS_TRANSFORM_TIMEOUT'], 0) / 1000), 1, 3600),
				});

				if (transforms.find((transform) => transform[0] === 'rotate') === undefined) transformer.rotate();

				transforms.forEach(([method, ...args]) => (transformer[method] as any).apply(transformer, args));
				return transformer;
			};

			// Transformation arguments are validated before the source is opened.
			configure(sharp(options));

			const readStream = await storageLocation.read(sourceFilename);

			readStream.on('error', (e: Error) => {
				logger.error(e, `Couldn't transform file ${file.id}`);
			});

			const chunks: Uint8Array[] = [];

			for await (const chunk of readStream) chunks.push(chunk);

			const source = Buffer.concat(chunks);
			const maxDimension = Number(env['ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION']);

			// Reading metadata decodes no pixels. With the pixel limit, an oversized source fails before the size check.
			const { autoOrient } = await sharp(source, { ...options, limitInputPixels: false }).metadata();

			if (
				!autoOrient.width ||
				!autoOrient.height ||
				autoOrient.width > maxDimension ||
				autoOrient.height > maxDimension
			) {
				throw new IllegalAssetTransformation(
					`Image is too large to be transformed, or image size couldn't be determined.`
				);
			}

			const outputSize = TransformationUtils.getOutputSizeBound(transforms, autoOrient);

			if (outputSize && (outputSize.width > maxDimension || outputSize.height > maxDimension)) {
				throw new IllegalAssetTransformation(`Transformed image would exceed the maximum dimension.`);
			}

			let output: Buffer;

			try {
				output = await configure(sharp(source, options)).toBuffer();
			} catch (error) {
				// libvips reports its timeout as "timeout: <percent> complete", and sharp gives it no error code.
				if (error instanceof Error && error.message.startsWith('timeout: ')) {
					throw new ServiceUnavailableException('The image transformation took too long.', { service: 'files' });
				}

				throw error;
			}

			await publishPreview(file, storageLocation, transformedFilename, output);
		} finally {
			activeTransforms--;
		}

		const stat = await storageLocation.stat(transformedFilename);

		return {
			stream: await storageLocation.read(transformedFilename),
			stat,
			file,
			range: undefined,
			transformed: true,
		};
	}

	private async _resolveAsset(id: string, transformation: TransformationSet): Promise<ResolvedAsset> {
		const storage = await getStorage();

		const publicSettings = await this.knex
			.select('project_logo', 'public_background', 'public_foreground')
			.from('directus_settings')
			.first();

		const systemPublicKeys = Object.values(publicSettings || {});

		// Postgres errors when a non-UUID string is used in a WHERE on a UUID column; validate up front.
		const isValidUUID = validateUUID(id, 4);

		if (isValidUUID === false) throw new ForbiddenException();

		if (systemPublicKeys.includes(id) === false && this.accountability?.admin !== true) {
			await this.authorizationService.checkAccess('read', 'directus_files', id);
		}

		const file = (await this.knex.select('*').from('directus_files').where({ id }).first()) as File | undefined;

		if (!file) throw new ForbiddenException();

		const storageLocation = storage.location(file.storage);
		const exists = await storageLocation.exists(file.filename_disk);

		if (!exists) throw new ForbiddenException();

		const type = file.type;
		const transforms = TransformationUtils.resolvePreset(transformation, file);

		if (!type || transforms.length === 0 || !SUPPORTED_IMAGE_TRANSFORM_FORMATS.includes(type)) {
			return {
				file,
				storageLocation,
				sourceFilename: file.filename_disk,
				transforms,
				transformedFilename: null,
				transformedExists: false,
			};
		}

		const maybeNewFormat = TransformationUtils.maybeExtractFormat(transforms);

		const transformedFilename =
			path.basename(file.filename_disk, path.extname(file.filename_disk)) +
			getAssetSuffix(transforms) +
			(maybeNewFormat ? `.${maybeNewFormat}` : path.extname(file.filename_disk));

		if (maybeNewFormat) {
			file.type = contentType(transformedFilename) || null;
		}

		const transformedExists = await storageLocation.exists(transformedFilename);

		return {
			file,
			storageLocation,
			sourceFilename: file.filename_disk,
			transforms,
			transformedFilename,
			transformedExists,
		};
	}
}

const getAssetSuffix = (transforms: Transformation[]) => {
	if (Object.keys(transforms).length === 0) return '';
	return `__${hash(transforms)}`;
};

/**
 * Stores a generated preview so that it's never readable at its name before it's complete. Cloud storage
 * publishes an object only once its upload completes. Local storage writes in place, so there the preview
 * is written under a temporary name and moved into place.
 */
async function publishPreview(file: File, location: StorageLocation, filename: string, output: Buffer) {
	const content = Readable.from(output, { objectMode: false });
	const type = file.type ?? undefined;

	if (getConfigFromEnv(`STORAGE_${file.storage.toUpperCase()}_`)['driver'] !== 'local') {
		await location.write(filename, content, type);
		return;
	}

	// Starting with the file id keeps a leftover within the cleanup that runs when the file is replaced or deleted.
	const temporary = `${file.id}.${randomUUID()}.partial`;

	try {
		await location.write(temporary, content, type);
		await location.move(temporary, filename);
	} catch (error) {
		await location.delete(temporary).catch((cleanupError) => {
			logger.warn(cleanupError, `Couldn't remove the temporary preview ${temporary}`);
		});

		throw error;
	}
}
