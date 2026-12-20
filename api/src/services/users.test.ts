import { FailedValidationException, ForbiddenException, InvalidPayloadException } from '@cairncms/exceptions';
import type { SchemaOverview } from '@cairncms/types';
import type { Knex } from 'knex';
import knex from 'knex';
import { createTracker, MockClient, Tracker } from 'knex-mock-client';
import type { MockedFunction, MockInstance } from 'vitest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordNotUniqueException } from '../exceptions/database/record-not-unique.js';
import jwt from 'jsonwebtoken';
import { withMutationGuard } from '../database/mutation-guard.js';
import { ItemsService, MailService, UsersService } from './index.js';
import { SettingsService } from './settings.js';

vi.mock('@cairncms/exceptions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@cairncms/exceptions')>();

	return {
		...actual,
		FailedValidationException: vi.fn(function (
			item: ConstructorParameters<typeof actual.FailedValidationException>[0]
		) {
			return new actual.FailedValidationException(item);
		}),
	};
});

const originalInviteUrl = (UsersService.prototype as any).inviteUrl;

vi.mock('../../src/database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

vi.mock('../env', () => {
	const MOCK_ENV = {
		SECRET: 'test-secret-for-jwt',
		PUBLIC_URL: 'http://localhost:8055',
		PASSWORD_RESET_URL_ALLOW_LIST: 'https://example.com',
		USER_INVITE_URL_ALLOW_LIST: 'https://invite.example.com/accept',
	};

	return {
		default: MOCK_ENV,
		getEnv: () => MOCK_ENV,
	};
});

vi.mock('./mail', () => {
	const MailService = vi.fn();
	MailService.prototype.send = vi.fn().mockResolvedValue(undefined);

	return { MailService };
});

const testRoleId = '4ccdb196-14b3-4ed1-b9da-c1978be07ca2';

const testSchema = {
	collections: {
		directus_users: {
			collection: 'directus_users',
			primary: 'id',
			singleton: false,
			sortField: null,
			note: null,
			accountability: null,
			fields: {
				id: {
					field: 'id',
					defaultValue: null,
					nullable: false,
					generated: true,
					type: 'integer',
					dbType: 'integer',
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
} as SchemaOverview;

describe('Integration Tests', () => {
	let db: MockedFunction<Knex>;
	let tracker: Tracker;

	beforeAll(async () => {
		db = vi.mocked(knex.default({ client: MockClient }));
		tracker = createTracker(db);
	});

	beforeEach(() => {
		tracker.on.any('directus_users').response({});

		// mock notifications update query in deleteOne/deleteMany/deleteByQuery methods
		tracker.on.update('directus_notifications').response({});
	});

	afterEach(() => {
		tracker.reset();
	});

	describe('Services / Users', () => {
		let service: UsersService;
		let mailService: MailService;
		let superCreateManySpy: MockInstance;
		let superUpdateManySpy: MockInstance;
		let checkUniqueEmailsSpy: MockInstance;
		let checkPasswordPolicySpy: MockInstance;
		let checkRemainingAdminExistenceSpy: MockInstance;
		let checkRemainingActiveAdminSpy: MockInstance;

		beforeEach(() => {
			service = new UsersService({
				knex: db,
				schema: {
					collections: {
						directus_users: {
							collection: 'directus_users',
							primary: 'id',
							singleton: false,
							sortField: null,
							note: null,
							accountability: null,
							fields: {
								id: {
									field: 'id',
									defaultValue: null,
									nullable: false,
									generated: true,
									type: 'integer',
									dbType: 'integer',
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
				},
			});

			superCreateManySpy = vi.spyOn(ItemsService.prototype as any, 'createMany');
			superUpdateManySpy = vi.spyOn(ItemsService.prototype as any, 'updateMany');

			// "as any" are needed since these are private methods
			checkUniqueEmailsSpy = vi
				.spyOn(UsersService.prototype as any, 'checkUniqueEmails')
				.mockImplementation(() => vi.fn());

			checkPasswordPolicySpy = vi
				.spyOn(UsersService.prototype as any, 'checkPasswordPolicy')
				.mockResolvedValue(() => vi.fn());

			checkRemainingAdminExistenceSpy = vi
				.spyOn(UsersService.prototype as any, 'checkRemainingAdminExistence')
				.mockResolvedValue(() => vi.fn());

			checkRemainingActiveAdminSpy = vi
				.spyOn(UsersService.prototype as any, 'checkRemainingActiveAdmin')
				.mockResolvedValue(() => vi.fn());

			vi.spyOn(UsersService.prototype as any, 'inviteUrl').mockImplementation(() => vi.fn());

			mailService = new MailService({
				schema: testSchema,
			});
		});

		afterEach(() => {
			vi.clearAllMocks();
		});

		describe('createOne', () => {
			it('should not checkUniqueEmails', async () => {
				await service.createOne({});
				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('should checkUniqueEmails once', async () => {
				await service.createOne({ email: 'test@example.com' });
				expect(checkUniqueEmailsSpy).toBeCalledTimes(1);
			});

			it('should not checkPasswordPolicy', async () => {
				await service.createOne({});
				expect(checkPasswordPolicySpy).not.toBeCalled();
			});

			it('should checkPasswordPolicy once', async () => {
				await service.createOne({ password: 'testpassword' });
				expect(checkPasswordPolicySpy).toBeCalledTimes(1);
			});

			it('should reject users with the public role sentinel as string', async () => {
				await expect(
					service.createOne({ email: 'bot@example.com', role: '00000000-0000-0000-0000-000000000000' })
				).rejects.toBeInstanceOf(InvalidPayloadException);
			});

			it('should reject users with the public role sentinel as object (GraphQL shape)', async () => {
				await expect(
					service.createOne({
						email: 'bot@example.com',
						role: { id: '00000000-0000-0000-0000-000000000000' } as any,
					})
				).rejects.toBeInstanceOf(InvalidPayloadException);
			});
		});

		describe('createMany', () => {
			it('should not checkUniqueEmails', async () => {
				await service.createMany([{}]);
				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('should checkUniqueEmails once', async () => {
				await service.createMany([{ email: 'test@example.com' }]);
				expect(checkUniqueEmailsSpy).toBeCalledTimes(1);
			});

			it('should not checkPasswordPolicy', async () => {
				await service.createMany([{}]);
				expect(checkPasswordPolicySpy).not.toBeCalled();
			});

			it('should checkPasswordPolicy once', async () => {
				await service.createMany([{ password: 'testpassword' }]);
				expect(checkPasswordPolicySpy).toBeCalledTimes(1);
			});

			it('should reject batches containing public role sentinel assignment', async () => {
				await expect(
					service.createMany([
						{ email: 'ok@example.com', role: testRoleId },
						{ email: 'bot@example.com', role: '00000000-0000-0000-0000-000000000000' },
					])
				).rejects.toBeInstanceOf(InvalidPayloadException);
			});
		});

		describe('updateOne', () => {
			it('should not checkRemainingAdminExistence', async () => {
				// mock newRole query in updateMany (called by ItemsService updateOne)
				tracker.on.select(/select "admin_access" from "directus_roles"/).response({ admin_access: true });

				await service.updateOne(1, { role: testRoleId });
				expect(checkRemainingAdminExistenceSpy).not.toBeCalled();
			});

			it('should checkRemainingAdminExistence once', async () => {
				// mock newRole query in updateMany (called by ItemsService updateOne)
				tracker.on.select(/select "admin_access" from "directus_roles"/).response({ admin_access: false });

				await service.updateOne(1, { role: testRoleId });
				expect(checkRemainingAdminExistenceSpy).toBeCalledTimes(1);
			});

			it('should not checkRemainingActiveAdmin', async () => {
				await service.updateOne(1, {});
				expect(checkRemainingActiveAdminSpy).not.toBeCalled();
			});

			it('should checkRemainingActiveAdmin once', async () => {
				await service.updateOne(1, { status: 'inactive' });
				expect(checkRemainingActiveAdminSpy).toBeCalledTimes(1);
			});

			it('should not checkUniqueEmails', async () => {
				await service.updateOne(1, {});
				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('should checkUniqueEmails once', async () => {
				await service.updateOne(1, { email: 'test@example.com' });
				expect(checkUniqueEmailsSpy).toBeCalledTimes(1);
			});

			it('should not checkPasswordPolicy', async () => {
				await service.updateOne(1, {});
				expect(checkPasswordPolicySpy).not.toBeCalled();
			});

			it('should checkPasswordPolicy once', async () => {
				await service.updateOne(1, { password: 'testpassword' });
				expect(checkPasswordPolicySpy).toBeCalledTimes(1);
			});

			it.each(['provider', 'external_identifier'])(
				'should throw InvalidPayloadException for non-admin users when updating "%s" field',
				async (field) => {
					const service = new UsersService({
						knex: db,
						schema: testSchema,
						accountability: { role: 'test', admin: false },
					});

					const promise = service.updateOne(1, { [field]: 'test' });

					expect.assertions(5); // to ensure both assertions in the catch block are reached

					try {
						await promise;
					} catch (err: any) {
						expect(err.message).toBe(`You don't have permission to access this.`);
						expect(err).toBeInstanceOf(ForbiddenException);
					}

					expect(superUpdateManySpy).toHaveBeenCalled();

					expect(superUpdateManySpy.mock.lastCall![2].preMutationException.message).toBe(
						`You can't change the "${field}" value manually.`
					);

					expect(superUpdateManySpy.mock.lastCall![2].preMutationException).toBeInstanceOf(InvalidPayloadException);
				}
			);

			it.each(['provider', 'external_identifier'])('should allow admin users to update "%s" field', async (field) => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'admin', admin: true },
				});

				const promise = service.updateOne(1, { [field]: 'test' });

				await expect(promise).resolves.not.toThrow();
				expect(superUpdateManySpy).toBeCalledWith([1], expect.objectContaining({ auth_data: null }), undefined);
			});

			it.each(['provider', 'external_identifier'])(
				'should allow null accountability to update "%s" field',
				async (field) => {
					const service = new UsersService({
						knex: db,
						schema: testSchema,
					});

					const promise = service.updateOne(1, { [field]: 'test' });

					await expect(promise).resolves.not.toThrow();
					expect(superUpdateManySpy).toBeCalledWith([1], expect.objectContaining({ auth_data: null }), undefined);
				}
			);
		});

		describe('updateMany', () => {
			it('should not checkRemainingAdminExistence', async () => {
				// mock newRole query in updateMany
				tracker.on.select(/select "admin_access" from "directus_roles"/).response({ admin_access: true });

				await service.updateMany([1], { role: testRoleId });
				expect(checkRemainingAdminExistenceSpy).not.toBeCalled();
			});

			it('should reject assigning public role sentinel', async () => {
				await expect(service.updateMany([1], { role: '00000000-0000-0000-0000-000000000000' })).rejects.toBeInstanceOf(
					InvalidPayloadException
				);
			});

			it('should checkRemainingAdminExistence once', async () => {
				// mock newRole query in updateMany
				tracker.on.select(/select "admin_access" from "directus_roles"/).response({ admin_access: false });

				await service.updateMany([1], { role: testRoleId });
				expect(checkRemainingAdminExistenceSpy).toBeCalledTimes(1);
			});

			it('should not checkRemainingActiveAdmin', async () => {
				await service.updateMany([1], {});
				expect(checkRemainingActiveAdminSpy).not.toBeCalled();
			});

			it('should checkRemainingActiveAdmin once', async () => {
				await service.updateMany([1], { status: 'inactive' });
				expect(checkRemainingActiveAdminSpy).toBeCalledTimes(1);
			});

			it('should not checkUniqueEmails', async () => {
				await service.updateMany([1], {});
				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('should checkUniqueEmails once', async () => {
				await service.updateMany([1], { email: 'test@example.com' });
				expect(checkUniqueEmailsSpy).toBeCalledTimes(1);
			});

			it('should throw RecordNotUniqueException for multiple keys with same email', async () => {
				expect.assertions(2); // to ensure both assertions in the catch block are reached

				try {
					await service.updateMany([1, 2], { email: 'test@example.com' });
				} catch (err: any) {
					expect(err.message).toBe(`Field "email" has to be unique.`);
					expect(err).toBeInstanceOf(RecordNotUniqueException);
				}
			});

			it('should not checkPasswordPolicy', async () => {
				await service.updateMany([1], {});
				expect(checkPasswordPolicySpy).not.toBeCalled();
			});

			it('should checkPasswordPolicy once', async () => {
				await service.updateMany([1], { password: 'testpassword' });
				expect(checkPasswordPolicySpy).toBeCalledTimes(1);
			});

			it.each(['provider', 'external_identifier'])(
				'should throw InvalidPayloadException for non-admin users when updating "%s" field',
				async (field) => {
					const service = new UsersService({
						knex: db,
						schema: testSchema,
						accountability: { role: 'test', admin: false },
					});

					const promise = service.updateMany([1], { [field]: 'test' });

					expect.assertions(5); // to ensure both assertions in the catch block are reached

					try {
						await promise;
					} catch (err: any) {
						expect(err.message).toBe(`You don't have permission to access this.`);
						expect(err).toBeInstanceOf(ForbiddenException);
					}

					expect(superUpdateManySpy).toHaveBeenCalled();

					expect(superUpdateManySpy.mock.lastCall![2].preMutationException.message).toBe(
						`You can't change the "${field}" value manually.`
					);

					expect(superUpdateManySpy.mock.lastCall![2].preMutationException).toBeInstanceOf(InvalidPayloadException);
				}
			);

			it.each(['provider', 'external_identifier'])('should allow admin users to update "%s" field', async (field) => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'admin', admin: true },
				});

				const promise = service.updateMany([1], { [field]: 'test' });

				await expect(promise).resolves.not.toThrow();
				expect(superUpdateManySpy).toBeCalledWith([1], expect.objectContaining({ auth_data: null }), undefined);
			});

			it.each(['provider', 'external_identifier'])(
				'should allow null accountability to update "%s" field',
				async (field) => {
					const service = new UsersService({
						knex: db,
						schema: testSchema,
					});

					const promise = service.updateMany([1], { [field]: 'test' });

					await expect(promise).resolves.not.toThrow();
					expect(superUpdateManySpy).toBeCalledWith([1], expect.objectContaining({ auth_data: null }), undefined);
				}
			);
		});

		describe('updateByQuery', () => {
			it('should not checkRemainingAdminExistence', async () => {
				// mock newRole query in updateMany (called by ItemsService updateByQuery)
				tracker.on.select(/select "admin_access" from "directus_roles"/).response({ admin_access: true });

				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, { role: testRoleId });
				expect(checkRemainingAdminExistenceSpy).not.toBeCalled();
			});

			it('should checkRemainingAdminExistence once', async () => {
				// mock newRole query in updateMany (called by ItemsService updateByQuery)
				tracker.on.select(/select "admin_access" from "directus_roles"/).response({ admin_access: false });

				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, { role: testRoleId });
				expect(checkRemainingAdminExistenceSpy).toBeCalledTimes(1);
			});

			it('should not checkRemainingActiveAdmin', async () => {
				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, {});
				expect(checkRemainingActiveAdminSpy).not.toBeCalled();
			});

			it('should checkRemainingActiveAdmin once', async () => {
				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, { status: 'inactive' });
				expect(checkRemainingActiveAdminSpy).toBeCalledTimes(1);
			});

			it('should not checkUniqueEmails', async () => {
				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, {});
				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('should checkUniqueEmails once', async () => {
				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, { email: 'test@example.com' });
				expect(checkUniqueEmailsSpy).toBeCalledTimes(1);
			});

			it('should throw RecordNotUniqueException for multiple keys with same email', async () => {
				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1, 2]);

				expect.assertions(2); // to ensure both assertions in the catch block are reached

				try {
					await service.updateByQuery({}, { email: 'test@example.com' });
				} catch (err: any) {
					expect(err.message).toBe(`Field "email" has to be unique.`);
					expect(err).toBeInstanceOf(RecordNotUniqueException);
				}
			});

			it('should not checkPasswordPolicy', async () => {
				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, {});
				expect(checkPasswordPolicySpy).not.toBeCalled();
			});

			it('should checkPasswordPolicy once', async () => {
				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				await service.updateByQuery({}, { password: 'testpassword' });
				expect(checkPasswordPolicySpy).toBeCalledTimes(1);
			});

			it.each(['provider', 'external_identifier'])(
				'should throw InvalidPayloadException for non-admin users when updating "%s" field',
				async (field) => {
					const service = new UsersService({
						knex: db,
						schema: testSchema,
						accountability: { role: 'test', admin: false },
					});

					vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

					const promise = service.updateByQuery({}, { [field]: 'test' });

					expect.assertions(5); // to ensure both assertions in the catch block are reached

					try {
						await promise;
					} catch (err: any) {
						expect(err.message).toBe(`You don't have permission to access this.`);
						expect(err).toBeInstanceOf(ForbiddenException);
					}

					expect(superUpdateManySpy).toHaveBeenCalled();

					expect(superUpdateManySpy.mock.lastCall![2].preMutationException.message).toBe(
						`You can't change the "${field}" value manually.`
					);

					expect(superUpdateManySpy.mock.lastCall![2].preMutationException).toBeInstanceOf(InvalidPayloadException);
				}
			);

			it.each(['provider', 'external_identifier'])('should allow admin users to update "%s" field', async (field) => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'admin', admin: true },
				});

				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

				const promise = service.updateByQuery({}, { [field]: 'test' });

				await expect(promise).resolves.not.toThrow();
				expect(superUpdateManySpy).toBeCalledWith([1], expect.objectContaining({ auth_data: null }), undefined);
			});

			it.each(['provider', 'external_identifier'])(
				'should allow null accountability to update "%s" field',
				async (field) => {
					const service = new UsersService({
						knex: db,
						schema: testSchema,
					});

					vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValue([1]);

					const promise = service.updateByQuery({}, { [field]: 'test' });

					await expect(promise).resolves.not.toThrow();
					expect(superUpdateManySpy).toBeCalledWith([1], expect.objectContaining({ auth_data: null }), undefined);
				}
			);
		});

		describe('deleteOne', () => {
			it('should checkRemainingAdminExistence once', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: false },
				});

				const promise = service.deleteOne(1);

				expect.assertions(3); // to ensure both assertions in the catch block are reached

				try {
					await promise;
				} catch (err: any) {
					expect(err.message).toBe(`You don't have permission to access this.`);
					expect(err).toBeInstanceOf(ForbiddenException);
				}

				expect(checkRemainingAdminExistenceSpy).toBeCalledTimes(1);
			});
		});

		describe('deleteMany', () => {
			it('should checkRemainingAdminExistence once', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: false },
				});

				const promise = service.deleteMany([1]);

				expect.assertions(3); // to ensure both assertions in the catch block are reached

				try {
					await promise;
				} catch (err: any) {
					expect(err.message).toBe(`You don't have permission to access this.`);
					expect(err).toBeInstanceOf(ForbiddenException);
				}

				expect(checkRemainingAdminExistenceSpy).toBeCalledTimes(1);
			});

			it('leaves notification senders untouched when a mutation guard refuses the delete', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'admin', admin: true },
				});

				const refusal = new ForbiddenException();
				const opts = withMutationGuard({}, { beforeDelete: vi.fn().mockRejectedValue(refusal) });

				await expect(service.deleteMany([1], opts)).rejects.toBe(refusal);

				expect(tracker.history.update.filter(({ sql }) => sql.includes('directus_notifications'))).toEqual([]);
			});
		});

		describe('deleteByQuery', () => {
			it('should checkRemainingAdminExistence once', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: false },
				});

				vi.spyOn(ItemsService.prototype, 'getKeysByQuery').mockResolvedValueOnce([1]);

				const promise = service.deleteByQuery({ filter: { id: { _eq: 1 } } });

				expect.assertions(3); // to ensure both assertions in the catch block are reached

				try {
					await promise;
				} catch (err: any) {
					expect(err.message).toBe(`You don't have permission to access this.`);
					expect(err).toBeInstanceOf(ForbiddenException);
				}

				expect(checkRemainingAdminExistenceSpy).toBeCalledTimes(1);
			});
		});

		describe('invite', () => {
			it('should invite new users', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: true },
				});

				const promise = service.inviteUser('user@example.com', 'invite-role', null);

				await expect(promise).resolves.not.toThrow();

				expect(superCreateManySpy.mock.lastCall![0]).toEqual([
					expect.objectContaining({
						email: 'user@example.com',
						status: 'invited',
						role: 'invite-role',
					}),
				]);

				expect(mailService.send).toBeCalledTimes(1);
			});

			it('should refuse a caller without user write permission before looking up any address', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: false, user: 'caller', permissions: [] },
				});

				const lookup = vi.spyOn(UsersService.prototype as any, 'getUserByEmail');
				lookup.mockClear();

				await expect(service.inviteUser('user@example.com', 'invite-role', null)).rejects.toBeInstanceOf(
					ForbiddenException
				);

				expect(lookup).not.toBeCalled();
				expect(mailService.send).not.toBeCalled();
			});

			it('should refuse a link outside the allow list before looking up any address', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: true },
				});

				const lookup = vi.spyOn(UsersService.prototype as any, 'getUserByEmail');
				lookup.mockClear();

				await expect(
					service.inviteUser('user@example.com', 'invite-role', 'https://elsewhere.example.com/accept')
				).rejects.toBeInstanceOf(InvalidPayloadException);

				expect(lookup).not.toBeCalled();
				expect(mailService.send).not.toBeCalled();
			});

			it('should re-send invites for invited users', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: true },
				});

				// mock an invited user
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					status: 'invited',
					role: 'invite-role',
					email: 'user@example.com',
				});

				const promise = service.inviteUser('user@example.com', 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(superCreateManySpy).not.toBeCalled();
				expect(mailService.send).toBeCalledTimes(1);
			});

			it('should not re-send invites for users in state other than invited', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: true },
				});

				// mock an active user
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					status: 'active',
					role: 'invite-role',
					email: 'user@example.com',
				});

				const promise = service.inviteUser('user@example.com', 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(superCreateManySpy).not.toBeCalled();
				expect(mailService.send).not.toBeCalled();
			});

			it('should update role when re-sent invite contains different role than user has', async () => {
				const service = new UsersService({
					knex: db,
					schema: testSchema,
					accountability: { role: 'test', admin: true },
				});

				tracker.on.select(/select "admin_access" from "directus_roles"/).response({ admin_access: true });

				// mock an invited user with different role
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					id: 1,
					status: 'invited',
					role: 'existing-role',
					email: 'user@example.com',
				});

				const promise = service.inviteUser('user@example.com', 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(superUpdateManySpy.mock.lastCall![0]).toEqual([1]);
				expect(superUpdateManySpy.mock.lastCall![1]).toEqual({ role: 'invite-role' });
			});

			it('sends the invite to the stored address even when supplied a confusable variant', async () => {
				vi.spyOn(UsersService.prototype as any, 'inviteUrl').mockImplementation(originalInviteUrl);

				const storedEmail = 'julian@cure53.de';
				const suppliedEmail = 'julian@cüre53.de';

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					id: 'user-id',
					role: 'invite-role',
					status: 'invited',
					email: storedEmail,
				});

				const promise = service.inviteUser(suppliedEmail, 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(mailService.send).toBeCalledTimes(1);
				const sendArgs = (mailService.send as any).mock.calls[0][0];

				expect(sendArgs.to).toBe(storedEmail);
				expect(sendArgs.template.data.email).toBe(storedEmail);

				const tokenMatch = sendArgs.template.data.url.match(/token=([^&]+)/);
				expect(tokenMatch).not.toBeNull();
				const decoded = jwt.decode(tokenMatch[1]) as { email: string };
				expect(decoded.email).toBe(storedEmail);
			});

			it('sends the invite to the supplied address when the user is new (no existing account)', async () => {
				vi.spyOn(UsersService.prototype as any, 'inviteUrl').mockImplementation(originalInviteUrl);

				const suppliedEmail = 'new-user@example.com';

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce(null);

				const promise = service.inviteUser(suppliedEmail, 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(mailService.send).toBeCalledTimes(1);
				const sendArgs = (mailService.send as any).mock.calls[0][0];

				expect(sendArgs.to).toBe(suppliedEmail);
				expect(sendArgs.template.data.email).toBe(suppliedEmail);

				const tokenMatch = sendArgs.template.data.url.match(/token=([^&]+)/);
				expect(tokenMatch).not.toBeNull();
				const decoded = jwt.decode(tokenMatch[1]) as { email: string };
				expect(decoded.email).toBe(suppliedEmail);
			});
		});

		describe('requestPasswordReset', () => {
			it('sends the reset email to the stored address even when supplied a confusable variant', async () => {
				const storedEmail = 'julian@cure53.de';
				const suppliedEmail = 'julian@cüre53.de';

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					id: 'user-id',
					role: 'user-role',
					status: 'active',
					password: 'hashed-password',
					email: storedEmail,
				});

				const promise = service.requestPasswordReset(suppliedEmail, null);
				await expect(promise).resolves.not.toThrow();

				expect(mailService.send).toBeCalledTimes(1);
				const sendArgs = (mailService.send as any).mock.calls[0][0];

				expect(sendArgs.to).toBe(storedEmail);
				expect(sendArgs.template.data.email).toBe(storedEmail);

				const tokenMatch = sendArgs.template.data.url.match(/token=([^&]+)/);
				expect(tokenMatch).not.toBeNull();
				const decoded = jwt.decode(tokenMatch[1]) as { email: string };
				expect(decoded.email).toBe(storedEmail);
			});

			describe('GHSA-jr94-gj3h-c8rf', () => {
				it('rejects an invalid reset_url BEFORE the user lookup (non-existing user)', async () => {
					const getUserSpy = vi.spyOn(UsersService.prototype as any, 'getUserByEmail');

					await expect(service.requestPasswordReset('attacker@example.com', 'https://evil.com')).rejects.toBeInstanceOf(
						InvalidPayloadException
					);

					expect(getUserSpy).not.toHaveBeenCalled();
				});

				it('rejects an invalid reset_url BEFORE the user lookup (inactive user)', async () => {
					const getUserSpy = vi.spyOn(UsersService.prototype as any, 'getUserByEmail');

					await expect(
						service.requestPasswordReset('suspended@example.com', 'https://evil.com')
					).rejects.toBeInstanceOf(InvalidPayloadException);

					expect(getUserSpy).not.toHaveBeenCalled();
				});

				it('does not block the response on mail-send latency (active user, valid URL)', async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
						id: 'user-id',
						role: 'user-role',
						status: 'active',
						password: 'hashed-password',
						email: 'active@example.com',
					});

					(mailService.send as any).mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 750)));

					const t0 = Date.now();
					await service.requestPasswordReset('active@example.com', 'https://example.com');
					const elapsed = Date.now() - t0;

					expect(elapsed).toBeLessThan(700);
					expect(mailService.send).toHaveBeenCalledTimes(1);
				});

				it('does not propagate mail-send rejection out of the request handler', async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
						id: 'user-id',
						role: 'user-role',
						status: 'active',
						password: 'hashed-password',
						email: 'active@example.com',
					});

					(mailService.send as any).mockRejectedValueOnce(new Error('SMTP failed'));

					await expect(
						service.requestPasswordReset('active@example.com', 'https://example.com')
					).resolves.not.toThrow();
				});

				it('non-existing user with valid URL still hits the stall and throws ForbiddenException (regression)', async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce(null);

					await expect(
						service.requestPasswordReset('nobody@example.com', 'https://example.com')
					).rejects.toBeInstanceOf(ForbiddenException);
				});
			});
		});

		describe('resetPassword', () => {
			describe('bug-exposing — malformed and invalid JWTs map to ForbiddenException', () => {
				it('throws ForbiddenException on a malformed JWT', async () => {
					await expect(service.resetPassword('not-a-jwt', 'NewPassw0rd!123')).rejects.toBeInstanceOf(
						ForbiddenException
					);
				});

				it('throws ForbiddenException on an expired JWT', async () => {
					const expired = jwt.sign({ email: 'a@b.com', scope: 'password-reset', hash: 'h' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
						expiresIn: '-1s',
					});

					await expect(service.resetPassword(expired, 'NewPassw0rd!123')).rejects.toBeInstanceOf(ForbiddenException);
				});

				it('throws ForbiddenException on a signature-mismatched JWT', async () => {
					const wrongSecret = jwt.sign(
						{ email: 'a@b.com', scope: 'password-reset', hash: 'h' },
						'completely-different-secret',
						{ issuer: 'cairncms' }
					);

					await expect(service.resetPassword(wrongSecret, 'NewPassw0rd!123')).rejects.toBeInstanceOf(
						ForbiddenException
					);
				});
			});

			describe('regression — existing scope and hash checks still fire', () => {
				it('throws ForbiddenException on a valid JWT with wrong scope', async () => {
					const wrongScope = jwt.sign({ email: 'a@b.com', scope: 'other-scope', hash: 'h' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
					});

					await expect(service.resetPassword(wrongScope, 'NewPassw0rd!123')).rejects.toBeInstanceOf(ForbiddenException);
				});

				it('throws ForbiddenException on a valid JWT missing the hash claim', async () => {
					const noHash = jwt.sign({ email: 'a@b.com', scope: 'password-reset' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
					});

					await expect(service.resetPassword(noHash, 'NewPassw0rd!123')).rejects.toBeInstanceOf(ForbiddenException);
				});
			});
		});

		describe('acceptInvite', () => {
			const FORBIDDEN_DEFAULT_MESSAGE = `You don't have permission to access this.`;

			const expectUniformForbidden = (rejection: any, ...identifiersThatMustNotAppear: string[]) => {
				expect(rejection).toBeInstanceOf(ForbiddenException);
				expect(rejection.status).toBe(403);
				expect(rejection.code).toBe('FORBIDDEN');
				expect(rejection.message).toBe(FORBIDDEN_DEFAULT_MESSAGE);

				for (const identifier of identifiersThatMustNotAppear) {
					expect(rejection.message).not.toContain(identifier);
				}
			};

			describe('failure modes collapse to uniform ForbiddenException', () => {
				it('throws uniform ForbiddenException on a malformed JWT', async () => {
					const rejection = await service.acceptInvite('not-a-jwt', 'NewPassw0rd!123').catch((err: any) => err);

					expectUniformForbidden(rejection);
				});

				it('throws uniform ForbiddenException on a wrong-signature JWT', async () => {
					const wrongSecret = jwt.sign(
						{ email: 'token@example.test', scope: 'invite' },
						'completely-different-secret',
						{
							issuer: 'cairncms',
						}
					);

					const rejection = await service.acceptInvite(wrongSecret, 'NewPassw0rd!123').catch((err: any) => err);

					expectUniformForbidden(rejection, 'token@example.test');
				});

				it('throws uniform ForbiddenException on an expired JWT', async () => {
					const expired = jwt.sign({ email: 'token@example.test', scope: 'invite' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
						expiresIn: '-1s',
					});

					const rejection = await service.acceptInvite(expired, 'NewPassw0rd!123').catch((err: any) => err);

					expectUniformForbidden(rejection, 'token@example.test');
				});

				it('throws uniform ForbiddenException on a valid JWT with wrong scope', async () => {
					const wrongScope = jwt.sign({ email: 'token@example.test', scope: 'password-reset' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
					});

					const rejection = await service.acceptInvite(wrongScope, 'NewPassw0rd!123').catch((err: any) => err);

					expectUniformForbidden(rejection, 'token@example.test');
				});

				it('throws uniform ForbiddenException when no account matches the token email', async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce(null);

					const validToken = jwt.sign({ email: 'attacker@example.test', scope: 'invite' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
					});

					const rejection = await service.acceptInvite(validToken, 'NewPassw0rd!123').catch((err: any) => err);

					expectUniformForbidden(rejection, 'attacker@example.test');
				});

				it('throws uniform ForbiddenException when the account is not in invited status, without leaking either email', async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
						id: 'user-id',
						role: 'user-role',
						status: 'active',
						password: 'hashed-password',
						email: 'victim@example.test',
					});

					const validToken = jwt.sign({ email: 'attacker@example.test', scope: 'invite' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
					});

					const rejection = await service.acceptInvite(validToken, 'NewPassw0rd!123').catch((err: any) => err);

					expectUniformForbidden(rejection, 'attacker@example.test', 'victim@example.test');
				});
			});

			describe('regression — happy path still updates the invited user', () => {
				it('updates the user with password and active status on a valid invite token', async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
						id: 'user-id',
						role: 'user-role',
						status: 'invited',
						password: null,
						email: 'invited@example.test',
					});

					const updateOneSpy = vi.spyOn(UsersService.prototype, 'updateOne').mockResolvedValueOnce('user-id');

					const validToken = jwt.sign({ email: 'invited@example.test', scope: 'invite' }, 'test-secret-for-jwt', {
						issuer: 'cairncms',
					});

					await service.acceptInvite(validToken, 'NewPassw0rd!123');

					expect(updateOneSpy).toHaveBeenCalledTimes(1);

					expect(updateOneSpy).toHaveBeenCalledWith('user-id', {
						password: 'NewPassw0rd!123',
						status: 'active',
					});
				});
			});
		});
	});

	describe('password policy', () => {
		const password = 'short-policy-password-marker';

		beforeEach(() => {
			vi.restoreAllMocks();
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('rejects a password that fails the policy without passing or returning the password', async () => {
			vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValue({ auth_password_policy: '/^.{64,}$/' });
			vi.mocked(FailedValidationException).mockClear();
			const service = new UsersService({ knex: db, schema: testSchema });

			const error = await (service as any).checkPasswordPolicy([password]).catch((thrown: unknown) => thrown);

			expect(error.code).toBe('FAILED_VALIDATION');
			expect(error.message).toBe(`Validation failed for field "password". Value doesn't have the correct format.`);
			expect(error.extensions).toStrictEqual({ field: 'password', type: 'regex' });
			expect(JSON.stringify({ message: error.message, extensions: error.extensions })).not.toContain(password);
			expect(JSON.stringify(vi.mocked(FailedValidationException).mock.calls.at(-1)![0])).not.toContain(password);
		});

		it('accepts a password that meets the policy', async () => {
			vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValue({ auth_password_policy: '/^.{8,}$/' });
			const service = new UsersService({ knex: db, schema: testSchema });

			await expect((service as any).checkPasswordPolicy([password])).resolves.toBeUndefined();
		});
	});
});
