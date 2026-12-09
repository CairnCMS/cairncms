import { InvalidCredentialsException } from '@cairncms/exceptions';
import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { getAuthProvider } from '../../auth.js';
import { extractError } from '../../exceptions/database/dialects/mysql.js';
import type { RecordNotUniqueException } from '../../exceptions/database/record-not-unique.js';
import { InvalidProviderException } from '../../exceptions/index.js';
import logger from '../../logger.js';
import errorHandler from '../../middleware/error-handler.js';
import { AuthenticationService } from '../../services/authentication.js';
import { logRedactedError } from '../../utils/error-log.js';
import { createSAMLAuthRouter, SAMLAuthDriver } from './saml.js';

vi.mock('../../auth.js', () => ({ getAuthProvider: vi.fn() }));

vi.mock('../../services/authentication.js', () => ({ AuthenticationService: vi.fn() }));

vi.mock('../../utils/error-log.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../utils/error-log.js')>()),
	logRedactedError: vi.fn(),
}));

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

	it.each([
		['an ordinary identifier', 'external-identifier-0123456789', 'external_identifier', 'external_identifier'],
		['an identifier with apostrophes', "a'b'directus_users.directus_users_leak_unique'c", 'leak', undefined],
		[
			'an identifier naming an inherited property',
			"a'b'directus_users.directus_users_constructor_unique'c",
			'constructor',
			undefined,
		],
		['an identifier naming an alias field', "a'b'directus_users.directus_users_tasks_unique'c", 'tasks', undefined],
	])(
		'warns about a duplicate user with only a real users column, for %s through the MySQL translator',
		async (_label, identifier, parsed, logged) => {
			const driver = createDriver({ provider: 'saml-test', identifierKey: 'uid', allowPublicRegistration: true });

			(driver as any).schema = {
				collections: {
					directus_users: {
						fields: { email: { alias: false }, external_identifier: { alias: false }, tasks: { alias: true } },
					},
				},
				relations: [],
			};

			const translated = extractError({
				code: 'ER_DUP_ENTRY',
				sqlMessage: `Duplicate entry '${identifier}' for key 'directus_users.directus_users_external_identifier_unique'`,
			} as any);

			expect((translated as RecordNotUniqueException).extensions.field).toBe(parsed);

			driver.usersService = { createOne: vi.fn(async () => Promise.reject(translated)) } as any;

			await expect(driver.getUserID({ uid: identifier })).rejects.toThrow(InvalidProviderException);

			expect(warn.mock.calls).toEqual([
				[{ provider: 'saml-test', field: logged }, '[SAML] Failed to register user. User not unique'],
			]);

			expect(JSON.stringify(warn.mock.calls)).not.toContain(identifier);

			if (logged === undefined) expect(JSON.stringify(warn.mock.calls)).not.toContain(parsed);
		}
	);
});

describe('SAML callback warnings', () => {
	let warn: MockInstance;

	beforeEach(() => {
		warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
		vi.mocked(logRedactedError).mockClear();
	});

	afterEach(() => {
		warn.mockRestore();
	});

	function callback(error: unknown, relayState?: string) {
		vi.mocked(getAuthProvider).mockReturnValue({
			sp: { parseLoginResponse: vi.fn(async () => ({ extract: { attributes: { uid: 'user' } } })) },
			idp: {},
		} as any);

		vi.mocked(AuthenticationService).mockImplementation(function () {
			return { login: vi.fn(async () => Promise.reject(error)) } as any;
		});

		const app = express();

		app.use(cookieParser());
		app.use('/auth/login/saml-test', createSAMLAuthRouter('saml-test'));
		app.use(errorHandler);

		return request(app)
			.post('/auth/login/saml-test/acs')
			.type('form')
			.send({ SAMLResponse: 'response', ...(relayState ? { RelayState: relayState } : {}) });
	}

	it.each([
		['a CairnCMS exception', new InvalidCredentialsException(), 401, 'INVALID_CREDENTIALS', 'debug'],
		['an unexpected error', new Error('socket hang up'), 500, 'INTERNAL_SERVER_ERROR', 'error'],
	])(
		'passes %s without a RelayState to the error handler, with no callback warning',
		async (_label, error, status, code, level) => {
			const response = await callback(error);

			expect(response.status).toBe(status);
			expect(response.body.errors[0].extensions.code).toBe(code);
			expect(warn).not.toHaveBeenCalled();
			expect(vi.mocked(logRedactedError).mock.calls.map(([logged]) => logged)).toEqual([level]);
		}
	);

	it('redirects with the code of a CairnCMS exception and no callback warning', async () => {
		const response = await callback(new InvalidCredentialsException(), '/admin');

		expect(response.status).toBe(302);
		expect(response.headers['location']).toBe('/admin?reason=INVALID_CREDENTIALS');
		expect(warn).not.toHaveBeenCalled();
	});

	it('warns once and redirects with UNKNOWN_EXCEPTION for an unexpected error', async () => {
		const error = new Error('socket hang up');
		const response = await callback(error, '/admin');

		expect(response.headers['location']).toBe('/admin?reason=UNKNOWN_EXCEPTION');
		expect(warn.mock.calls).toEqual([[error, '[SAML] Unexpected error during SAML login']]);
	});
});
