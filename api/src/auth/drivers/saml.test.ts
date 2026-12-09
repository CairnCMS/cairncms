import { InvalidCredentialsException } from '@cairncms/exceptions';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import logger from '../../logger.js';
import { SAMLAuthDriver } from './saml.js';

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

function createDriver(config: Record<string, unknown>) {
	const driver = Object.create(SAMLAuthDriver.prototype) as SAMLAuthDriver;

	driver.config = config;
	driver.fetchUserID = vi.fn(async () => undefined);

	return driver;
}

describe('SAML auth driver sign-in warnings', () => {
	let warn: MockInstance;

	beforeEach(() => {
		warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		warn.mockRestore();
	});

	it('warns once, naming the provider, when a user does not exist and registration is off', async () => {
		const driver = createDriver({ provider: 'saml-test', identifierKey: 'uid', allowPublicRegistration: false });

		await expect(driver.getUserID({ uid: 'new-user' })).rejects.toThrow(InvalidCredentialsException);

		expect(warn.mock.calls).toEqual([
			[`[SAML] User doesn't exist, and public registration not allowed for provider "saml-test"`],
		]);
	});
});
