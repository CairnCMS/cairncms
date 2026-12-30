import {
	ForbiddenException,
	InvalidPayloadException,
	ServiceUnavailableException,
	UnsupportedMediaTypeException,
} from '@cairncms/exceptions';
import type { Accountability, Query, SchemaOverview } from '@cairncms/types';
import { parseJSON } from '@cairncms/utils';
import { queue } from 'async';
import csv from 'csv-parser';
import destroyStream from 'destroy';
import { dump as toYAML } from 'js-yaml';
import { parse as toXML } from 'js2xmlparser';
import { Parser as CSVParser, transforms as CSVTransforms } from 'json2csv';
import type { Knex } from 'knex';
import { transform } from 'lodash-es';
import { createReadStream } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import streamArray from 'stream-json/streamers/stream-array.js';
import stripBomStream from 'strip-bom-stream';
import { file as createTmpFile } from 'tmp-promise';
import getDatabase from '../database/index.js';
import { isInternalTable } from '../database/internal-tables.js';
import emitter from '../emitter.js';
import env from '../env.js';
import logger from '../logger.js';
import { defaultStorageLocation } from '../storage/get-storage-locations.js';
import type { AbstractServiceOptions, ActionEventParams, File } from '../types/index.js';
import { getDateFormatted } from '../utils/get-date-formatted.js';
import { setOwn } from '../utils/set-own.js';
import { FilesService } from './files.js';
import { ItemsService } from './items.js';
import { NotificationsService } from './notifications.js';

type ExportFormat = 'csv' | 'json' | 'xml' | 'yaml';

export class ImportService {
	knex: Knex;
	accountability: Accountability | null;
	schema: SchemaOverview;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.schema = options.schema;
	}

	async import(collection: string, mimetype: string, stream: Readable): Promise<void> {
		if (isInternalTable(collection)) throw new ForbiddenException();
		if (this.accountability?.admin !== true && collection.startsWith('directus_')) throw new ForbiddenException();

		const createPermissions = this.accountability?.permissions?.find(
			(permission) => permission.collection === collection && permission.action === 'create'
		);

		const updatePermissions = this.accountability?.permissions?.find(
			(permission) => permission.collection === collection && permission.action === 'update'
		);

		if (this.accountability?.admin !== true && (!createPermissions || !updatePermissions)) {
			throw new ForbiddenException();
		}

		switch (mimetype) {
			case 'application/json':
				return await this.importJSON(collection, stream);
			case 'text/csv':
			case 'application/vnd.ms-excel':
				return await this.importCSV(collection, stream);
			default:
				throw new UnsupportedMediaTypeException(`Can't import files of type "${mimetype}"`);
		}
	}

	async importJSON(collection: string, stream: Readable): Promise<void> {
		const extractJSON = streamArray.withParserAsStream();
		const nestedActionEvents: ActionEventParams[] = [];

		await this.knex.transaction((trx) => {
			const service = new ItemsService(collection, {
				knex: trx,
				schema: this.schema,
				accountability: this.accountability,
			});

			// eslint-disable-next-line @typescript-eslint/no-misused-promises -- The async library runs an async worker directly and reports its rejection to saveQueue.error.
			const saveQueue = queue(async (value: Record<string, unknown>) => {
				return await service.upsertOne(value, { bypassEmitAction: (params) => nestedActionEvents.push(params) });
			});

			return new Promise<void>((resolve, reject) => {
				let settled = false;

				const fail = (error: unknown) => {
					if (settled) return;
					settled = true;
					saveQueue.kill();
					destroyStream(stream);
					destroyStream(extractJSON);
					reject(error);
				};

				const finish = () => {
					if (settled) return;
					settled = true;
					resolve();
				};

				stream.pipe(extractJSON);

				extractJSON.on('data', ({ value }: Record<string, any>) => {
					// eslint-disable-next-line @typescript-eslint/no-floating-promises -- push resolves even when the worker fails. Failures reach saveQueue.error.
					if (!settled) saveQueue.push(value);
				});

				extractJSON.on('error', (err: any) => {
					fail(new InvalidPayloadException(err.message));
				});

				saveQueue.error((err) => {
					fail(err);
				});

				extractJSON.on('end', () => {
					if (saveQueue.idle()) finish();
					else saveQueue.drain(finish);
				});
			});
		});

		for (const nestedActionEvent of nestedActionEvents) {
			emitter.emitAction(nestedActionEvent.event, nestedActionEvent.meta, nestedActionEvent.context);
		}
	}

	async importCSV(collection: string, stream: Readable): Promise<void> {
		const nestedActionEvents: ActionEventParams[] = [];

		await this.knex.transaction((trx) => {
			const service = new ItemsService(collection, {
				knex: trx,
				schema: this.schema,
				accountability: this.accountability,
			});

			// eslint-disable-next-line @typescript-eslint/no-misused-promises -- The async library runs an async worker directly and reports its rejection to saveQueue.error.
			const saveQueue = queue(async (value: Record<string, unknown>) => {
				return await service.upsertOne(value, { bypassEmitAction: (action) => nestedActionEvents.push(action) });
			});

			return new Promise<void>((resolve, reject) => {
				let settled = false;

				const fail = (error: unknown) => {
					if (settled) return;
					settled = true;
					saveQueue.kill();
					destroyStream(stream);
					reject(error);
				};

				const finish = () => {
					if (settled) return;
					settled = true;
					resolve();
				};

				stream
					.pipe(stripBomStream())
					.pipe(csv())
					.on('data', (value: Record<string, string>) => {
						if (settled) return;

						const obj = transform(value, (result: Record<string, string>, value, key) => {
							if (value.length === 0) {
								delete result[key];
							} else {
								try {
									const parsedJson = parseJSON(value);

									if (typeof parsedJson === 'number') {
										setOwn(result, key, value);
									} else {
										setOwn(result, key, parsedJson);
									}
								} catch {
									setOwn(result, key, value);
								}
							}
						});

						// eslint-disable-next-line @typescript-eslint/no-floating-promises -- push resolves even when the worker fails. Failures reach saveQueue.error.
						saveQueue.push(obj);
					})
					.on('error', (err: any) => {
						fail(new InvalidPayloadException(err.message));
					})
					.on('end', () => {
						if (saveQueue.idle()) finish();
						else saveQueue.drain(finish);
					});

				saveQueue.error((err) => {
					fail(err);
				});
			});
		});

		for (const nestedActionEvent of nestedActionEvents) {
			emitter.emitAction(nestedActionEvent.event, nestedActionEvent.meta, nestedActionEvent.context);
		}
	}
}

export class ExportService {
	knex: Knex;
	accountability: Accountability | null;
	schema: SchemaOverview;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.schema = options.schema;
	}

	/**
	 * Export the query results as a named file. Will query in batches, and keep appending a tmp file
	 * until all the data is retrieved. Uploads the result as a new file using the regular
	 * FilesService upload method.
	 */
	async exportToFile(
		collection: string,
		query: Partial<Query>,
		format: ExportFormat,
		options?: {
			file?: Partial<File>;
		}
	) {
		if (isInternalTable(collection)) throw new ForbiddenException();

		try {
			const mimeTypes = {
				csv: 'text/csv',
				json: 'application/json',
				xml: 'text/xml',
				yaml: 'text/yaml',
			};

			const storage = options?.file?.storage ?? defaultStorageLocation();
			const database = getDatabase();

			const { path, cleanup } = await createTmpFile();

			await database.transaction(async (trx) => {
				const service = new ItemsService(collection, {
					accountability: this.accountability,
					schema: this.schema,
					knex: trx,
				});

				const totalCount = await service
					.readByQuery({
						...query,
						aggregate: {
							count: ['*'],
						},
					})
					// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A read filter can replace the result with null.
					.then((result) => Number(result?.[0]?.['count'] ?? 0));

				const requestedLimit = query.limit ?? -1;
				const count = requestedLimit === -1 ? totalCount : Math.max(0, Math.min(totalCount, requestedLimit));
				const batchesRequired = Math.ceil(count / env['EXPORT_BATCH_SIZE']);

				let readCount = 0;

				for (let batch = 0; batch < batchesRequired; batch++) {
					let limit = env['EXPORT_BATCH_SIZE'];

					if (requestedLimit > 0 && env['EXPORT_BATCH_SIZE'] > requestedLimit - readCount) {
						limit = requestedLimit - readCount;
					}

					const result = await service.readByQuery({
						...query,
						limit,
						offset: batch * env['EXPORT_BATCH_SIZE'],
					});

					readCount += result.length;

					if (result.length) {
						await appendFile(
							path,
							this.transform(result, format, {
								includeHeader: batch === 0,
								includeFooter: batch + 1 === batchesRequired,
							})
						);
					}
				}

				if (count === 0) {
					await appendFile(path, this.transform([], format, { includeHeader: true, includeFooter: true }));
				}
			});

			const filesService = new FilesService({
				accountability: this.accountability,
				schema: this.schema,
			});

			const title = `export-${collection}-${getDateFormatted()}`;
			const filename = `${title}.${format}`;

			const fileWithDefaults: Partial<File> & { storage: string; filename_download: string } = {
				...(options?.file ?? {}),
				title: options?.file?.title ?? title,
				filename_download: options?.file?.filename_download ?? filename,
				storage,
				type: mimeTypes[format],
			};

			const savedFile = await filesService.uploadOne(createReadStream(path), fileWithDefaults);

			if (this.accountability?.user) {
				const notificationsService = new NotificationsService({
					accountability: this.accountability,
					schema: this.schema,
				});

				await notificationsService.createOne({
					recipient: this.accountability.user,
					sender: this.accountability.user,
					subject: `Your export of ${collection} is ready`,
					collection: `directus_files`,
					item: savedFile,
				});
			}

			await cleanup();
		} catch (err: any) {
			logger.error(err, `Couldn't export ${collection}: ${err.message}`);

			if (this.accountability?.user) {
				const notificationsService = new NotificationsService({
					accountability: this.accountability,
					schema: this.schema,
				});

				await notificationsService.createOne({
					recipient: this.accountability.user,
					sender: this.accountability.user,
					subject: `Your export of ${collection} failed`,
					message: `Please contact your system administrator for more information.`,
				});
			}
		}
	}

	/**
	 * Transform a given input object / array to the given type
	 */
	transform(
		input: Record<string, any>[],
		format: ExportFormat,
		options?: {
			includeHeader?: boolean;
			includeFooter?: boolean;
		}
	): string {
		if (format === 'json') {
			// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The response data passed in can be empty.
			let string = JSON.stringify(input || null, null, '\t');

			if (options?.includeHeader === false) string = string.split('\n').slice(1).join('\n');

			if (options?.includeFooter === false) {
				const lines = string.split('\n');
				string = lines.slice(0, lines.length - 1).join('\n');
				string += ',\n';
			}

			return string;
		}

		if (format === 'xml') {
			let string = toXML('data', input);

			if (options?.includeHeader === false) string = string.split('\n').slice(2).join('\n');

			if (options?.includeFooter === false) {
				const lines = string.split('\n');
				string = lines.slice(0, lines.length - 1).join('\n');
				string += '\n';
			}

			return string;
		}

		if (format === 'csv') {
			if (input.length === 0) return '';

			const parser = new CSVParser({
				transforms: [CSVTransforms.flatten({ separator: '.' })],
				header: options?.includeHeader !== false,
			});

			let string = parser.parse(input);

			if (options?.includeHeader === false) {
				string = '\n' + string;
			}

			return string;
		}

		// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The export format comes from the request body and is only checked for presence.
		if (format === 'yaml') {
			return toYAML(input);
		}

		throw new ServiceUnavailableException(`Illegal export type used: "${format}"`, { service: 'export' });
	}
}
