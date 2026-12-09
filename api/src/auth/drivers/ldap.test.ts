import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { RecordNotUniqueException } from '../../exceptions/database/record-not-unique.js';
import { InvalidProviderException } from '../../exceptions/index.js';
import logger from '../../logger.js';
import { LDAPAuthDriver } from './ldap.js';

vi.mock('../../emitter.js', () => ({
	default: {
		emitFilter: vi.fn(async (_event: string, payload: unknown) => payload),
		emitAction: vi.fn(),
	},
}));

vi.mock('../../database/index.js', () => ({
	default: vi.fn(() => ({})),
	getDatabaseClient: vi.fn(),
}));

vi.mock('../../env.js', () => {
	const MOCK_ENV = {
		SECRET: 'test-secret-for-jwt',
		PUBLIC_URL: 'http://localhost:8055',
		LOGIN_STALL_TIME: 0,
		EXTENSIONS_PATH: './extensions',
		EMAIL_TRANSPORT: 'sendmail',
	};

	return { default: MOCK_ENV, getEnv: () => MOCK_ENV };
});

describe('LDAP auth driver sign-in warnings', () => {
	let warn: MockInstance;

	beforeEach(() => {
		warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		warn.mockRestore();
	});

	it('warns about a duplicate user with the field that collided and not its value', async () => {
		const dn = 'uid=alice,ou=users,dc=example,dc=com';
		const driver = Object.create(LDAPAuthDriver.prototype) as LDAPAuthDriver;

		(driver as any).config = { provider: 'ldap-test', userDn: 'ou=users,dc=example,dc=com' };

		(driver as any).schema = {
			collections: { directus_users: { fields: { external_identifier: { alias: false } } } },
			relations: [],
		};

		(driver as any).validateBindClient = vi.fn(async () => undefined);
		(driver as any).fetchUserInfo = vi.fn(async () => ({ dn, email: 'alice@example.com' }));
		(driver as any).fetchUserId = vi.fn(async () => undefined);

		(driver as any).usersService = {
			createOne: vi.fn(async () =>
				Promise.reject(
					new RecordNotUniqueException('external_identifier', {
						collection: 'directus_users',
						field: 'external_identifier',
						invalid: dn,
					})
				)
			),
		};

		await expect(driver.getUserID({ identifier: 'alice' })).rejects.toThrow(InvalidProviderException);

		expect(warn.mock.calls).toEqual([
			[{ provider: 'ldap-test', field: 'external_identifier' }, '[LDAP] Failed to register user. User not unique'],
		]);

		expect(JSON.stringify(warn.mock.calls)).not.toContain(dn);
	});
});
