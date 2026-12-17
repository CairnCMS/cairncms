import {
	ContentTooLargeException,
	ForbiddenException,
	InvalidPayloadException,
	ServiceUnavailableException,
} from '@cairncms/exceptions';
import type { Driver } from '@cairncms/storage';
import type { Accountability, SchemaOverview } from '@cairncms/types';
import type { Knex } from 'knex';
import knex from 'knex';
import { createTracker, MockClient, Tracker } from 'knex-mock-client';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { MockedFunction, MockInstance } from 'vitest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import env from '../env.js';
import { FilesService, ItemsService } from './index.js';

const ATTACKER_FILENAME_DISK = '../victim-deadbeef.bin';
const ATTACKER_UPLOADED_BY = '00000000-dead-dead-dead-000000000000';

const storageWrite = vi.fn<Driver['write']>(async () => undefined);
const storageStat = vi.fn(async () => ({ size: 42 }));

const storageList = vi.fn<Driver['list']>(() => ({
	async *[Symbol.asyncIterator]() {
		// no entries
	},
}));

const storageDelete = vi.fn<(key: string) => Promise<void>>(async () => undefined);
const storageRead = vi.fn();

vi.mock('../storage/index.js', () => ({
	getStorage: vi.fn(async () => ({
		location: () => ({
			write: storageWrite,
			stat: storageStat,
			list: storageList,
			delete: storageDelete,
			read: storageRead,
		}),
	})),
}));

vi.mock('../emitter.js', () => ({
	default: {
		emitAction: vi.fn(),
	},
}));

const { mockCheckAccess, mockValidatePayload, mockValidateFields } = vi.hoisted(() => ({
	mockCheckAccess: vi.fn(),
	mockValidatePayload: vi.fn(),
	mockValidateFields: vi.fn(),
}));

vi.mock('./authorization.js', () => ({
	AuthorizationService: vi.fn(function () {
		return {
			checkAccess: mockCheckAccess,
			validatePayload: mockValidatePayload,
			validateFields: mockValidateFields,
		};
	}),
}));

const { mockAxiosGet } = vi.hoisted(() => ({ mockAxiosGet: vi.fn() }));

vi.mock('../request/index.js', () => ({
	getAxios: vi.fn(async () => ({ get: mockAxiosGet })),
}));

describe('Integration Tests', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;

	beforeAll(() => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	afterEach(() => {
		tracker.reset();
		vi.clearAllMocks();
	});

	describe('Services / Files', () => {
		describe('createOne', () => {
			let service: FilesService;
			let superCreateOne: MockInstance<ItemsService['createOne']>;

			beforeEach(() => {
				service = new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				superCreateOne = vi.spyOn(ItemsService.prototype, 'createOne').mockReturnValue(Promise.resolve(1));
			});

			it('throws InvalidPayloadException when "type" is not provided', async () => {
				try {
					await service.createOne({
						title: 'Test File',
						storage: 'local',
						filename_download: 'test_file',
					});
				} catch (err: any) {
					expect(err).toBeInstanceOf(InvalidPayloadException);
					expect(err.message).toBe('"type" is required');
				}

				expect(superCreateOne).not.toHaveBeenCalled();
			});

			it('creates a file entry when "type" is provided', async () => {
				await service.createOne({
					title: 'Test File',
					storage: 'local',
					filename_download: 'test_file',
					type: 'application/octet-stream',
				});

				expect(superCreateOne).toHaveBeenCalled();
			});

			it('strips user-supplied filename_disk and uploaded_by before reaching super', async () => {
				await service.createOne({
					title: 'Test File',
					storage: 'local',
					filename_download: 'test_file',
					type: 'application/octet-stream',
					filename_disk: ATTACKER_FILENAME_DISK,
					uploaded_by: ATTACKER_UPLOADED_BY,
				} as any);

				expect(superCreateOne).toHaveBeenCalledOnce();
				const [payload] = superCreateOne.mock.calls[0]!;
				expect(payload).not.toHaveProperty('filename_disk');
				expect(payload).not.toHaveProperty('uploaded_by');
				expect(payload['title']).toBe('Test File');
				expect(payload['type']).toBe('application/octet-stream');
			});
		});

		describe('createMany', () => {
			let service: FilesService;
			let superCreateMany: MockInstance<ItemsService['createMany']>;

			beforeEach(() => {
				service = new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany').mockReturnValue(Promise.resolve([1, 2]));
			});

			it('strips user-supplied filename_disk and uploaded_by from every item before reaching super', async () => {
				await service.createMany([
					{
						title: 'File A',
						type: 'application/octet-stream',
						filename_disk: ATTACKER_FILENAME_DISK,
						uploaded_by: ATTACKER_UPLOADED_BY,
					} as any,
					{
						title: 'File B',
						type: 'application/octet-stream',
						filename_disk: ATTACKER_FILENAME_DISK,
						uploaded_by: ATTACKER_UPLOADED_BY,
					} as any,
				]);

				expect(superCreateMany).toHaveBeenCalledOnce();
				const [payloads] = superCreateMany.mock.calls[0]!;
				expect(payloads).toHaveLength(2);

				for (const payload of payloads) {
					expect(payload).not.toHaveProperty('filename_disk');
					expect(payload).not.toHaveProperty('uploaded_by');
				}

				expect(payloads[0]!['title']).toBe('File A');
				expect(payloads[1]!['title']).toBe('File B');
			});
		});

		describe('updateOne', () => {
			let service: FilesService;
			let superUpdateOne: MockInstance<ItemsService['updateOne']>;

			beforeEach(() => {
				service = new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				superUpdateOne = vi.spyOn(ItemsService.prototype, 'updateOne').mockReturnValue(Promise.resolve(1));
			});

			it('strips user-supplied filename_disk and uploaded_by before reaching super', async () => {
				await service.updateOne(1, {
					title: 'Renamed',
					filename_disk: ATTACKER_FILENAME_DISK,
					uploaded_by: ATTACKER_UPLOADED_BY,
				} as any);

				expect(superUpdateOne).toHaveBeenCalledOnce();
				const [key, payload] = superUpdateOne.mock.calls[0]!;
				expect(key).toBe(1);
				expect(payload).not.toHaveProperty('filename_disk');
				expect(payload).not.toHaveProperty('uploaded_by');
				expect(payload['title']).toBe('Renamed');
			});
		});

		describe('updateMany', () => {
			let service: FilesService;
			let superUpdateMany: MockInstance<ItemsService['updateMany']>;

			beforeEach(() => {
				service = new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				superUpdateMany = vi.spyOn(ItemsService.prototype, 'updateMany').mockReturnValue(Promise.resolve([1, 2]));
			});

			it('strips user-supplied filename_disk and uploaded_by before reaching super', async () => {
				await service.updateMany([1, 2], {
					title: 'Renamed',
					filename_disk: ATTACKER_FILENAME_DISK,
					uploaded_by: ATTACKER_UPLOADED_BY,
				} as any);

				expect(superUpdateMany).toHaveBeenCalledOnce();
				const [keys, payload] = superUpdateMany.mock.calls[0]!;
				expect(keys).toEqual([1, 2]);
				expect(payload).not.toHaveProperty('filename_disk');
				expect(payload).not.toHaveProperty('uploaded_by');
				expect(payload['title']).toBe('Renamed');
			});
		});

		describe('updateBatch', () => {
			let service: FilesService;
			let superUpdateBatch: MockInstance<ItemsService['updateBatch']>;

			beforeEach(() => {
				service = new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				superUpdateBatch = vi.spyOn(ItemsService.prototype, 'updateBatch').mockReturnValue(Promise.resolve([1, 2]));
			});

			it('strips user-supplied filename_disk and uploaded_by from every item before reaching super', async () => {
				await service.updateBatch([
					{
						id: 1,
						title: 'File A renamed',
						filename_disk: ATTACKER_FILENAME_DISK,
						uploaded_by: ATTACKER_UPLOADED_BY,
					} as any,
					{
						id: 2,
						title: 'File B renamed',
						filename_disk: ATTACKER_FILENAME_DISK,
						uploaded_by: ATTACKER_UPLOADED_BY,
					} as any,
				]);

				expect(superUpdateBatch).toHaveBeenCalledOnce();
				const [payloads] = superUpdateBatch.mock.calls[0]!;
				expect(payloads).toHaveLength(2);

				for (const payload of payloads) {
					expect(payload).not.toHaveProperty('filename_disk');
					expect(payload).not.toHaveProperty('uploaded_by');
				}

				expect(payloads[0]!['id']).toBe(1);
				expect(payloads[0]!['title']).toBe('File A renamed');
				expect(payloads[1]!['id']).toBe(2);
				expect(payloads[1]!['title']).toBe('File B renamed');
			});
		});

		describe('uploadOne — regression guard for strip overrides', () => {
			let service: FilesService;
			let superUpdateOne: MockInstance<ItemsService['updateOne']>;

			beforeEach(() => {
				service = new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				superUpdateOne = vi.spyOn(ItemsService.prototype, 'updateOne').mockReturnValue(Promise.resolve(1));

				storageWrite.mockClear();
				storageStat.mockClear();
				storageList.mockClear();
				storageDelete.mockClear();
			});

			it('writes a replacement to a fresh primary-key-prefixed path, ignoring attacker-supplied filename_disk', async () => {
				const primaryKey = 'aaaaaaaa-1111-2222-3333-cccccccccccc';

				tracker.on
					.select(/select "folder", "filename_download"/)
					.response({ folder: null, filename_download: 'legit.bin', storage: 'local' });

				const stream = Readable.from(['payload-bytes']);

				await service.uploadOne(
					stream,
					{
						storage: 'local',
						type: 'application/octet-stream',
						filename_download: 'legit.bin',
						filename_disk: ATTACKER_FILENAME_DISK,
						uploaded_by: ATTACKER_UPLOADED_BY,
					},
					primaryKey,
					{ emitEvents: false }
				);

				expect(storageWrite).toHaveBeenCalledOnce();
				const diskPath = (storageWrite.mock.calls[0] as unknown[])[0] as string;
				expect(diskPath).toMatch(new RegExp(`^${primaryKey}-[A-Za-z0-9_-]+\\.bin$`));
				expect(diskPath).not.toContain('victim-deadbeef');

				const finalUpdateCall = superUpdateOne.mock.calls.at(-1)!;
				const finalPayload = finalUpdateCall[1] as Record<string, unknown>;
				expect(finalPayload['filename_disk']).toBe(diskPath);
				expect(finalPayload).not.toHaveProperty('uploaded_by');
			});
		});

		describe('uploadOne — auth gate, size limit, and cleanup', () => {
			const primaryKey = 'aaaaaaaa-1111-2222-3333-cccccccccccc';

			const data = {
				storage: 'local',
				type: 'application/octet-stream',
				folder: null,
				filename_download: 'upload.bin',
			};

			beforeEach(() => {
				storageWrite.mockReset().mockResolvedValue(undefined);
				storageStat.mockReset().mockResolvedValue({ size: 42 });

				storageList.mockReset().mockReturnValue({
					// eslint-disable-next-line require-yield
					async *[Symbol.asyncIterator]() {
						return;
					},
				});

				storageDelete.mockReset().mockResolvedValue(undefined);
				mockCheckAccess.mockReset().mockResolvedValue(undefined);
				mockValidatePayload.mockReset().mockImplementation((_action, _collection, payload) => payload);
				vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue(1 as never);
			});

			afterEach(() => {
				vi.restoreAllMocks();
			});

			function uploadService() {
				return new FilesService({ knex: db, schema: { collections: {}, relations: [] } });
			}

			function authedService() {
				return new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
					accountability: { role: 'role', user: 'user', admin: false, app: true } as never,
				});
			}

			function mockExisting() {
				tracker.on
					.select(/select "folder", "filename_download"/)
					.response({ folder: null, filename_download: 'old.bin', storage: 'local' });
			}

			it('rejects a replace without update access before writing anything', async () => {
				mockExisting();
				mockCheckAccess.mockRejectedValue(new ForbiddenException());

				await expect(
					authedService().uploadOne(Readable.from(['x']), { ...data }, primaryKey, { emitEvents: false })
				).rejects.toBeInstanceOf(ForbiddenException);

				expect(storageWrite).not.toHaveBeenCalled();
			});

			it('rejects a disallowed field update before writing anything', async () => {
				mockExisting();

				mockValidatePayload.mockImplementation(() => {
					throw new ForbiddenException();
				});

				await expect(
					authedService().uploadOne(Readable.from(['x']), { ...data }, primaryKey, { emitEvents: false })
				).rejects.toBeInstanceOf(ForbiddenException);

				expect(storageWrite).not.toHaveBeenCalled();
			});

			it('rejects a truncated replacement and cleans only the fresh object', async () => {
				mockExisting();
				const stream = Readable.from(['too-big']);
				(stream as Readable & { truncated?: boolean }).truncated = true;

				await expect(
					uploadService().uploadOne(stream, { ...data }, primaryKey, { emitEvents: false })
				).rejects.toBeInstanceOf(ContentTooLargeException);

				expect(storageWrite).toHaveBeenCalledOnce();
				const freshKey = (storageWrite.mock.calls[0] as unknown[])[0];
				expect(storageDelete).toHaveBeenCalledWith(freshKey);
				expect(ItemsService.prototype.updateOne).not.toHaveBeenCalled();
			});

			it('cleans the new row and object when a create write fails', async () => {
				const newPk = 'bbbbbbbb-1111-2222-3333-cccccccccccc';
				vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue(newPk as never);
				const deleteSpy = vi.spyOn(ItemsService.prototype, 'deleteOne').mockResolvedValue(newPk as never);
				storageWrite.mockRejectedValueOnce(new Error('disk full'));

				await expect(
					uploadService().uploadOne(Readable.from(['x']), { ...data }, undefined, { emitEvents: false })
				).rejects.toBeInstanceOf(ServiceUnavailableException);

				expect(deleteSpy).toHaveBeenCalledWith(newPk, { emitEvents: false });
				expect(storageDelete).toHaveBeenCalled();
			});

			it('removes the new row even when object cleanup itself fails', async () => {
				const newPk = 'cccccccc-1111-2222-3333-cccccccccccc';
				vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue(newPk as never);
				const deleteSpy = vi.spyOn(ItemsService.prototype, 'deleteOne').mockResolvedValue(newPk as never);
				storageWrite.mockRejectedValueOnce(new Error('disk full'));
				storageDelete.mockRejectedValue(new Error('location gone'));

				await expect(
					uploadService().uploadOne(Readable.from(['x']), { ...data }, undefined, { emitEvents: false })
				).rejects.toBeInstanceOf(ServiceUnavailableException);

				expect(deleteSpy).toHaveBeenCalledWith(newPk, { emitEvents: false });
			});

			it('preserves the existing row and old object when a replace write fails', async () => {
				mockExisting();
				const deleteSpy = vi.spyOn(ItemsService.prototype, 'deleteOne');
				storageWrite.mockRejectedValueOnce(new Error('disk full'));

				await expect(
					uploadService().uploadOne(Readable.from(['x']), { ...data }, primaryKey, { emitEvents: false })
				).rejects.toBeInstanceOf(ServiceUnavailableException);

				expect(deleteSpy).not.toHaveBeenCalled();
				const freshKey = (storageWrite.mock.calls[0] as unknown[])[0];
				expect(storageDelete).toHaveBeenCalledWith(freshKey);
			});

			it('deletes old objects but never the live one on a successful replace', async () => {
				mockExisting();

				storageList.mockReturnValue({
					async *[Symbol.asyncIterator]() {
						yield `${primaryKey}.bin`;
						const fresh = (storageWrite.mock.calls[0] as unknown[] | undefined)?.[0];
						if (fresh) yield fresh as string;
					},
				});

				await uploadService().uploadOne(Readable.from(['x']), { ...data }, primaryKey, { emitEvents: false });

				const freshKey = (storageWrite.mock.calls[0] as unknown[])[0];
				expect(storageDelete).toHaveBeenCalledWith(`${primaryKey}.bin`);
				expect(storageDelete).not.toHaveBeenCalledWith(freshKey);
			});

			it.each([
				['photo.png', '.jpg'],
				['photo.png', '.jpeg'],
				['photo.PNG', '.png'],
				['photo.jpeg', '.jpg'],
			])(
				'keeps a %s replacement that the storage lists with %s, and deletes the previous objects',
				async (filename_download, listedExtension) => {
					mockExisting();

					const fresh = () => (storageWrite.mock.calls[0] as unknown[])[0] as string;

					const listedFresh = () =>
						`${fresh().slice(0, fresh().length - path.extname(fresh()).length)}${listedExtension}`;

					storageList.mockReturnValue({
						async *[Symbol.asyncIterator]() {
							yield `${primaryKey}.png`;
							yield listedFresh();
							yield `${primaryKey}__thumbnail.png`;
						},
					});

					await uploadService().uploadOne(Readable.from(['x']), { ...data, filename_download }, primaryKey, {
						emitEvents: false,
					});

					expect(storageDelete.mock.calls).toStrictEqual([[`${primaryKey}.png`], [`${primaryKey}__thumbnail.png`]]);
				}
			);

			it('deletes the previous objects that share the primary key but not the live name', async () => {
				mockExisting();

				storageList.mockReturnValue({
					async *[Symbol.asyncIterator]() {
						const fresh = (storageWrite.mock.calls[0] as unknown[])[0] as string;
						yield `${primaryKey}-earlierAbCd.bin`;
						yield `${fresh.slice(0, -'.bin'.length)}__thumbnail.bin`;
						yield fresh;
					},
				});

				await uploadService().uploadOne(Readable.from(['x']), { ...data }, primaryKey, { emitEvents: false });

				const fresh = (storageWrite.mock.calls[0] as unknown[])[0] as string;

				expect(storageDelete.mock.calls).toStrictEqual([
					[`${primaryKey}-earlierAbCd.bin`],
					[`${fresh.slice(0, -'.bin'.length)}__thumbnail.bin`],
				]);
			});

			it('keeps the replacement when the previous location name shares its storage', async () => {
				tracker.on
					.select(/select "folder", "filename_download"/)
					.response({ folder: null, filename_download: 'old.bin', storage: 'archive' });

				storageList.mockReturnValue({
					async *[Symbol.asyncIterator]() {
						yield `${primaryKey}.bin`;
						yield (storageWrite.mock.calls[0] as unknown[])[0] as string;
					},
				});

				await uploadService().uploadOne(Readable.from(['x']), { ...data }, primaryKey, { emitEvents: false });

				expect(storageDelete.mock.calls).toStrictEqual([[`${primaryKey}.bin`]]);
			});

			function mockExistingWithMetadata() {
				tracker.on.select(/select "folder", "filename_download"/).response({
					folder: null,
					filename_download: 'old.png',
					storage: 'local',
					title: 'Operator Title',
					description: 'Operator Desc',
					tags: ['a', 'b'],
					metadata: { ifd0: { Make: 'CairnCam' } },
				});

				vi.spyOn(FilesService.prototype as any, 'getMetadata').mockResolvedValue({});
			}

			it('keeps operator-set title/description/tags on an image replace when not re-supplied', async () => {
				mockExistingWithMetadata();
				const updateSpy = vi.mocked(ItemsService.prototype.updateOne);

				await uploadService().uploadOne(
					Readable.from(['img']),
					{ storage: 'local', type: 'image/png', filename_download: 'new.png', folder: null },
					primaryKey,
					{ emitEvents: false }
				);

				const finalPayload = updateSpy.mock.calls.at(-1)![1] as Record<string, unknown>;
				expect(finalPayload['title']).toBe('Operator Title');
				expect(finalPayload['description']).toBe('Operator Desc');
				expect(finalPayload['tags']).toEqual(['a', 'b']);
				expect(finalPayload['metadata']).toEqual({ ifd0: { Make: 'CairnCam' } });
			});

			it('lets a caller-supplied field override the preserved one on an image replace', async () => {
				mockExistingWithMetadata();
				const updateSpy = vi.mocked(ItemsService.prototype.updateOne);

				await uploadService().uploadOne(
					Readable.from(['img']),
					{ storage: 'local', type: 'image/png', filename_download: 'new.png', folder: null, title: 'New Title' },
					primaryKey,
					{ emitEvents: false }
				);

				const finalPayload = updateSpy.mock.calls.at(-1)![1] as Record<string, unknown>;
				expect(finalPayload['title']).toBe('New Title');
				expect(finalPayload['description']).toBe('Operator Desc');
			});
		});

		describe('importOne — MIME allow-list and size cap on URL imports', () => {
			function axiosResponse(contentType: string, byteCount: number) {
				let sent = 0;

				const data = new Readable({
					read() {
						if (sent >= byteCount) {
							this.push(null);
							return;
						}

						const n = Math.min(4, byteCount - sent);
						sent += n;
						this.push(Buffer.alloc(n, 0x61));
					},
				});

				return {
					data,
					headers: { 'content-type': contentType },
					request: { res: { responseUrl: 'https://example.com/import/photo.png' } },
				};
			}

			function drainingWrite() {
				storageWrite.mockImplementationOnce(async (_path: string, stream: Readable) => {
					for await (const chunk of stream) {
						void chunk;
					}
				});
			}

			function service() {
				return new FilesService({ knex: db, schema: { collections: {}, relations: [] } });
			}

			beforeEach(() => {
				storageWrite.mockReset().mockResolvedValue(undefined);
				storageStat.mockReset().mockResolvedValue({ size: 42 });
				storageDelete.mockReset().mockResolvedValue(undefined);
				mockAxiosGet.mockReset();
				tracker.on.select(/storage_default_folder/).response({ storage_default_folder: null });
			});

			afterEach(() => {
				env['FILES_MIME_TYPE_ALLOW_LIST'] = '*/*';
				delete env['FILES_MAX_UPLOAD_SIZE'];
				vi.restoreAllMocks();
			});

			it('rejects a URL import whose content type is not allowed and aborts the fetched stream', async () => {
				env['FILES_MIME_TYPE_ALLOW_LIST'] = 'image/*';
				const response = axiosResponse('application/pdf', 8);
				mockAxiosGet.mockResolvedValue(response);
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne');

				await expect(service().importOne('https://example.com/x.pdf', {})).rejects.toBeInstanceOf(
					InvalidPayloadException
				);

				expect(uploadSpy).not.toHaveBeenCalled();
				expect(response.data.destroyed).toBe(true);
			});

			it('imports a URL whose content type is allowed and stores the normalized type', async () => {
				env['FILES_MIME_TYPE_ALLOW_LIST'] = 'image/*';
				mockAxiosGet.mockResolvedValue(axiosResponse('image/png; charset=binary', 8));
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne').mockResolvedValue('new-key' as never);

				await service().importOne('https://example.com/x.png', {});

				expect(uploadSpy).toHaveBeenCalledOnce();
				expect((uploadSpy.mock.calls[0]![1] as Record<string, unknown>)['type']).toBe('image/png');
			});

			it('stores the server-resolved type, ignoring a caller-supplied type override', async () => {
				env['FILES_MIME_TYPE_ALLOW_LIST'] = 'image/*';
				mockAxiosGet.mockResolvedValue(axiosResponse('image/png', 8));
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne').mockResolvedValue('new-key' as never);

				await service().importOne('https://example.com/x.png', { type: 'application/x-evil' } as never);

				expect((uploadSpy.mock.calls[0]![1] as Record<string, unknown>)['type']).toBe('image/png');
			});

			it('rejects an over-limit URL import and cleans up the new row', async () => {
				env['FILES_MAX_UPLOAD_SIZE'] = '10b';
				mockAxiosGet.mockResolvedValue(axiosResponse('image/png', 100));
				vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue('new-key' as never);
				const deleteSpy = vi.spyOn(ItemsService.prototype, 'deleteOne').mockResolvedValue('new-key' as never);
				drainingWrite();

				await expect(service().importOne('https://example.com/big.png', {})).rejects.toBeInstanceOf(
					ContentTooLargeException
				);

				expect(deleteSpy).toHaveBeenCalled();
			});

			it('imports a URL within the size cap', async () => {
				env['FILES_MAX_UPLOAD_SIZE'] = '1mb';
				mockAxiosGet.mockResolvedValue(axiosResponse('application/octet-stream', 8));
				vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue('new-key' as never);
				vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('new-key' as never);
				drainingWrite();

				const key = await service().importOne('https://example.com/small.png', {});
				expect(key).toBe('new-key');
			});
		});

		describe('importOne — URL replacement gate', () => {
			const EXISTING_ID = '11111111-1111-4111-8111-111111111111';
			const MISSING_ID = '22222222-2222-4222-8222-222222222222';

			const filesSchema: SchemaOverview = {
				collections: {
					directus_files: {
						collection: 'directus_files',
						primary: 'id',
						singleton: false,
						sortField: null,
						note: null,
						accountability: 'all',
						fields: {
							id: {
								field: 'id',
								defaultValue: null,
								nullable: false,
								generated: false,
								type: 'uuid',
								dbType: 'uuid',
								precision: null,
								scale: null,
								special: [],
								note: null,
								validation: null,
								alias: false,
							},
						},
					},
				},
				relations: [],
			};

			function axiosResponse(contentType = 'image/png', responseUrl = 'https://example.com/import/photo.png') {
				return {
					data: new Readable({
						read() {
							this.push(Buffer.alloc(4, 0x61));
							this.push(null);
						},
					}),
					headers: { 'content-type': contentType },
					request: { res: { responseUrl } },
				};
			}

			function drainingWrite() {
				storageWrite.mockImplementationOnce(async (_path: string, stream: Readable) => {
					for await (const chunk of stream) {
						void chunk;
					}
				});
			}

			function service(options: { admin?: boolean } = {}) {
				const accountability: Accountability = {
					user: 'u1',
					role: 'r1',
					admin: options.admin ?? false,
					permissions: [],
				};

				return new FilesService({ knex: db, schema: filesSchema, accountability });
			}

			beforeEach(() => {
				storageWrite.mockReset().mockResolvedValue(undefined);
				storageStat.mockReset().mockResolvedValue({ size: 42 });
				mockAxiosGet.mockReset();
				mockCheckAccess.mockReset().mockResolvedValue(undefined);
				mockValidateFields.mockReset();
				mockValidatePayload.mockReset().mockReturnValue({});
			});

			afterEach(() => {
				delete env['FILES_MAX_UPLOAD_SIZE'];
				vi.restoreAllMocks();
			});

			it('rejects a non-scalar id before fetching', async () => {
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne');

				await expect(service().importOne('https://example.com/x.png', { id: {} } as never)).rejects.toBeInstanceOf(
					InvalidPayloadException
				);

				expect(mockAxiosGet).not.toHaveBeenCalled();
				expect(uploadSpy).not.toHaveBeenCalled();
			});

			it('rejects an empty id before fetching', async () => {
				await expect(service().importOne('https://example.com/x.png', { id: '' })).rejects.toBeInstanceOf(
					InvalidPayloadException
				);

				expect(mockAxiosGet).not.toHaveBeenCalled();
			});

			it('rejects a malformed id before fetching', async () => {
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne');

				await expect(service().importOne('https://example.com/x.png', { id: 'not-a-uuid' })).rejects.toBeInstanceOf(
					ForbiddenException
				);

				expect(mockAxiosGet).not.toHaveBeenCalled();
				expect(uploadSpy).not.toHaveBeenCalled();
			});

			it('refuses a missing target before fetching, without checking access', async () => {
				tracker.on.select(/directus_files/).response(null);
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne');

				await expect(service().importOne('https://example.com/x.png', { id: MISSING_ID })).rejects.toBeInstanceOf(
					ForbiddenException
				);

				expect(mockCheckAccess).not.toHaveBeenCalled();
				expect(mockAxiosGet).not.toHaveBeenCalled();
				expect(uploadSpy).not.toHaveBeenCalled();
			});

			it('checks the submitted field names, including caller content, before fetching', async () => {
				tracker.on.select(/directus_files/).response({ storage: 'local' });

				mockValidateFields.mockImplementation(() => {
					throw new ForbiddenException();
				});

				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne');

				await expect(
					service().importOne('https://example.com/x.png', { id: EXISTING_ID, evil: 'x' } as never)
				).rejects.toBeInstanceOf(ForbiddenException);

				expect(mockValidateFields).toHaveBeenCalledWith(
					'update',
					'directus_files',
					expect.arrayContaining(['folder', 'filename_download', 'storage', 'type', 'evil'])
				);

				expect(mockAxiosGet).not.toHaveBeenCalled();
				expect(uploadSpy).not.toHaveBeenCalled();
			});

			it('preserves the existing storage and injects no new-file defaults on a replace', async () => {
				tracker.on.select(/directus_files/).response({ storage: 'secondary' });
				mockAxiosGet.mockResolvedValue(axiosResponse('image/png'));
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne').mockResolvedValue(EXISTING_ID as never);

				await service().importOne('https://example.com/x.png', { id: EXISTING_ID });

				expect(uploadSpy).toHaveBeenCalledOnce();
				const [, payload, key] = uploadSpy.mock.calls[0]!;
				expect(key).toBe(EXISTING_ID);
				expect((payload as Record<string, unknown>)['storage']).toBe('secondary');
				expect((payload as Record<string, unknown>)['type']).toBe('image/png');
				expect(payload).not.toHaveProperty('title');
				expect(payload).not.toHaveProperty('filename_download');
			});

			it('updates the existing row and never creates on a replace', async () => {
				tracker.on
					.select(/directus_files/)
					.response({ storage: 'local', folder: null, filename_download: 'existing.bin' });

				mockAxiosGet.mockResolvedValue(axiosResponse('application/octet-stream'));
				const createSpy = vi.spyOn(ItemsService.prototype, 'createOne');
				const updateSpy = vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue(EXISTING_ID as never);
				drainingWrite();

				await service().importOne('https://example.com/x.bin', { id: EXISTING_ID });

				expect(createSpy).not.toHaveBeenCalled();
				expect(updateSpy).toHaveBeenCalledWith(EXISTING_ID, expect.anything(), expect.anything());
			});

			it('destroys the fetched stream when the response URL cannot be decoded', async () => {
				const response = axiosResponse('image/png', 'https://example.com/%FF');
				mockAxiosGet.mockResolvedValue(response);

				await expect(service({ admin: true }).importOne('https://example.com/x.png', {})).rejects.toThrow();

				expect(response.data.destroyed).toBe(true);
			});

			it.each([
				['https://example.com/import/photo.png', 'photo.png'],
				['https://example.com/import/my%20photo.png', 'my photo.png'],
			])('derives the filename of a new import from the response URL %s', async (responseUrl, filename) => {
				mockAxiosGet.mockResolvedValue(axiosResponse('image/png', responseUrl));
				const uploadSpy = vi.spyOn(FilesService.prototype, 'uploadOne').mockResolvedValue('new-key' as never);

				await service({ admin: true }).importOne('https://example.com/x.png', {});

				expect((uploadSpy.mock.calls[0]![1] as Record<string, unknown>)['filename_download']).toBe(filename);
			});

			function abortedSource() {
				return new Readable({
					read() {
						/* The test aborts this stream. */
					},
				});
			}

			function gateStorageDelete() {
				const events: string[] = [];
				let release!: () => void;

				const gate = new Promise<void>((resolve) => {
					release = resolve;
				});

				let deletedKey: string | undefined;

				storageDelete.mockReset().mockResolvedValue(undefined);

				storageDelete.mockImplementationOnce(async (key: string) => {
					deletedKey = key;
					events.push('delete-start');
					await gate;
					events.push('delete-end');
				});

				return {
					events,
					release: () => release(),
					deletedKey: () => deletedKey,
				};
			}

			it('awaits cleanup before rejecting an interrupted replace with a size cap', async () => {
				tracker.on
					.select(/directus_files/)
					.response({ storage: 'local', folder: null, filename_download: 'existing.png' });

				env['FILES_MAX_UPLOAD_SIZE'] = '1mb';

				const source = abortedSource();

				mockAxiosGet.mockResolvedValue({
					data: source,
					headers: { 'content-type': 'image/png' },
					request: { res: { responseUrl: 'https://example.com/import/photo.png' } },
				});

				// Fail before storage starts consuming the stream.
				mockCheckAccess
					.mockReset()
					.mockResolvedValueOnce(undefined)
					.mockImplementationOnce(async () => {
						source.destroy(new Error('connection reset'));
					});

				drainingWrite();

				const deleteOneSpy = vi.spyOn(ItemsService.prototype, 'deleteOne').mockResolvedValue('unused' as never);
				const gate = gateStorageDelete();
				let caught: unknown;

				const pending = service()
					.importOne('https://example.com/import/photo.png', { id: EXISTING_ID })
					.catch((err) => {
						gate.events.push('import-rejected');
						caught = err;
					});

				try {
					await vi.waitFor(() => expect(gate.events).toContain('delete-start'));
					expect(gate.events).not.toContain('import-rejected');
				} finally {
					gate.release();
					await pending;
				}

				expect(gate.events).toEqual(['delete-start', 'delete-end', 'import-rejected']);
				expect((caught as Error).message).toContain('connection reset');

				const freshKey = (storageWrite.mock.calls[0] as unknown[])[0];
				expect(gate.deletedKey()).toBe(freshKey);
				expect((storageDelete.mock.calls as unknown[][]).every((call) => call[0] === freshKey)).toBe(true);
				expect(deleteOneSpy).not.toHaveBeenCalled();
			});

			it('awaits cleanup before rejecting an interrupted replace without a size cap', async () => {
				tracker.on
					.select(/directus_files/)
					.response({ storage: 'local', folder: null, filename_download: 'existing.png' });

				const source = abortedSource();

				mockAxiosGet.mockResolvedValue({
					data: source,
					headers: { 'content-type': 'image/png' },
					request: { res: { responseUrl: 'https://example.com/import/photo.png' } },
				});

				mockCheckAccess
					.mockReset()
					.mockResolvedValueOnce(undefined)
					.mockImplementationOnce(async () => {
						source.destroy(new Error('connection reset'));
					});

				drainingWrite();

				const deleteOneSpy = vi.spyOn(ItemsService.prototype, 'deleteOne').mockResolvedValue('unused' as never);
				const gate = gateStorageDelete();
				let caught: unknown;

				const pending = service()
					.importOne('https://example.com/import/photo.png', { id: EXISTING_ID })
					.catch((err) => {
						gate.events.push('import-rejected');
						caught = err;
					});

				try {
					await vi.waitFor(() => expect(gate.events).toContain('delete-start'));
					expect(gate.events).not.toContain('import-rejected');
				} finally {
					gate.release();
					await pending;
				}

				expect(gate.events).toEqual(['delete-start', 'delete-end', 'import-rejected']);
				expect((caught as Error).message).toContain('connection reset');

				const freshKey = (storageWrite.mock.calls[0] as unknown[])[0];
				expect(gate.deletedKey()).toBe(freshKey);
				expect((storageDelete.mock.calls as unknown[][]).every((call) => call[0] === freshKey)).toBe(true);
				expect(deleteOneSpy).not.toHaveBeenCalled();
			});

			it('awaits cleanup before rejecting an interrupted create', async () => {
				tracker.on.select(/storage_default_folder/).response({ storage_default_folder: null });

				const source = abortedSource();

				mockAxiosGet.mockResolvedValue({
					data: source,
					headers: { 'content-type': 'application/octet-stream' },
					request: { res: { responseUrl: 'https://example.com/import/photo.bin' } },
				});

				// Creation inserts a row before storage starts consuming the stream.
				vi.spyOn(ItemsService.prototype, 'createOne').mockImplementation(async () => {
					source.destroy(new Error('connection reset'));
					return 'new-key' as never;
				});

				const deleteOneSpy = vi.spyOn(ItemsService.prototype, 'deleteOne').mockResolvedValue('new-key' as never);
				drainingWrite();

				const gate = gateStorageDelete();
				let caught: unknown;

				const pending = service({ admin: true })
					.importOne('https://example.com/import/photo.bin', {})
					.catch((err) => {
						gate.events.push('import-rejected');
						caught = err;
					});

				try {
					await vi.waitFor(() => expect(gate.events).toContain('delete-start'));
					expect(gate.events).not.toContain('import-rejected');
				} finally {
					gate.release();
					await pending;
				}

				expect(gate.events).toEqual(['delete-start', 'delete-end', 'import-rejected']);
				expect((caught as Error).message).toContain('connection reset');

				const freshKey = (storageWrite.mock.calls[0] as unknown[])[0];
				expect(gate.deletedKey()).toBe(freshKey);
				expect(deleteOneSpy).toHaveBeenCalledWith('new-key', { emitEvents: false });
			});
		});

		describe('updateByQuery', () => {
			let service: FilesService;
			let superUpdateByQuery: MockInstance<ItemsService['updateByQuery']>;

			beforeEach(() => {
				service = new FilesService({
					knex: db,
					schema: { collections: {}, relations: [] },
				});

				superUpdateByQuery = vi.spyOn(ItemsService.prototype, 'updateByQuery').mockReturnValue(Promise.resolve([1]));
			});

			it('strips user-supplied filename_disk and uploaded_by before reaching super', async () => {
				const query = { filter: { type: { _eq: 'image/png' } } };

				await service.updateByQuery(query, {
					title: 'Bulk renamed',
					filename_disk: ATTACKER_FILENAME_DISK,
					uploaded_by: ATTACKER_UPLOADED_BY,
				} as any);

				expect(superUpdateByQuery).toHaveBeenCalledOnce();
				const [passedQuery, payload] = superUpdateByQuery.mock.calls[0]!;
				expect(passedQuery).toEqual(query);
				expect(payload).not.toHaveProperty('filename_disk');
				expect(payload).not.toHaveProperty('uploaded_by');
				expect(payload['title']).toBe('Bulk renamed');
			});
		});
	});
});
