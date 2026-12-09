import { InvalidCredentialsException, ServiceUnavailableException } from '@cairncms/exceptions';
import cookieParser from 'cookie-parser';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { errors, generators, Issuer } from 'openid-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { REDACT_TEXT } from '../../constants.js';
import emitter from '../../emitter.js';
import env from '../../env.js';
import { RecordNotUniqueException } from '../../exceptions/database/record-not-unique.js';
import { InvalidProviderException, InvalidTokenException } from '../../exceptions/index.js';
import logger from '../../logger.js';
import errorHandler from '../../middleware/error-handler.js';
import { AuthenticationService } from '../../services/authentication.js';
import { getConfigFromEnv } from '../../utils/get-config-from-env.js';
import { logRedactedError, redactLogPayload } from '../../utils/error-log.js';
import { snapshotError } from '../../utils/error-snapshot.js';
import { collectSensitiveValuesExhaustive } from '../../utils/redact-sensitive.js';
import { createOAuth2AuthRouter, OAuth2AuthDriver } from './oauth2.js';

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

function createDriver(refreshToken: string | undefined) {
	const updateOne = vi.fn(async () => 'user-1');
	const driver = Object.create(OAuth2AuthDriver.prototype) as OAuth2AuthDriver;

	driver.redirectUrl = 'http://localhost/auth/login/test/callback';
	driver.clientSecrets = [];
	driver.config = { provider: 'test' };
	(driver as any).schema = { collections: {}, relations: [] };

	driver.client = {
		oauthCallback: vi.fn(async () => ({ access_token: 'ACCESS', refresh_token: refreshToken })),
		userinfo: vi.fn(async () => ({ sub: 'external-id', email: 'user@example.com' })),
	} as any;

	driver.usersService = { updateOne } as any;
	(driver as any).fetchUserId = vi.fn(async () => 'user-1');

	return { driver, updateOne };
}

const payload = { code: 'CODE', codeVerifier: 'VERIFIER', state: 'STATE' };

describe('OAuth2 auth driver auth_data persistence', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('passes the computed refresh-token auth_data through the auth.update hook and persists the hook return', async () => {
		const { driver, updateOne } = createDriver('REFRESH');

		await driver.getUserID(payload);

		expect(emitter.emitFilter).toHaveBeenCalledTimes(1);

		expect(vi.mocked(emitter.emitFilter).mock.calls[0]![1]).toEqual({
			auth_data: JSON.stringify({ refreshToken: 'REFRESH' }),
		});

		expect(updateOne).toHaveBeenCalledWith('user-1', { auth_data: JSON.stringify({ refreshToken: 'REFRESH' }) });
	});

	it('passes auth_data as null when the provider returns no refresh token', async () => {
		const { driver, updateOne } = createDriver(undefined);

		await driver.getUserID(payload);

		expect(vi.mocked(emitter.emitFilter).mock.calls[0]![1]).toEqual({ auth_data: null });
		expect(updateOne).toHaveBeenCalledWith('user-1', { auth_data: null });
	});

	it('persists the auth_data value returned by the auth.update hook', async () => {
		const { driver, updateOne } = createDriver('REFRESH');
		vi.mocked(emitter.emitFilter).mockResolvedValueOnce({ auth_data: 'hook-modified' });

		await driver.getUserID(payload);

		expect(updateOne).toHaveBeenCalledWith('user-1', { auth_data: 'hook-modified' });
	});
});

describe('OAuth2 auth driver provider error details', () => {
	const SECRET = 'provider-secret-value-1234567890';

	async function rejectWithProviderError(description: string): Promise<unknown> {
		const server: Server = createServer((_req, res) => {
			res.writeHead(500, { 'content-type': 'application/json' });
			res.end(`{"error":"server_error","error_description":${description}}`);
		});

		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

		try {
			const { port } = server.address() as AddressInfo;
			const { driver } = createDriver(undefined);

			const issuer = new Issuer({
				issuer: 'test',
				authorization_endpoint: `http://127.0.0.1:${port}/authorize`,
				token_endpoint: `http://127.0.0.1:${port}/token`,
				userinfo_endpoint: `http://127.0.0.1:${port}/userinfo`,
			});

			driver.client = new issuer.Client({
				client_id: 'client',
				client_secret: 'client-secret',
				redirect_uris: [driver.redirectUrl],
				response_types: ['code'],
			});

			const codeVerifier = generators.codeVerifier();

			return await driver
				.getUserID({ code: 'CODE', codeVerifier, state: generators.codeChallenge(codeVerifier) })
				.catch((error: unknown) => error);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	}

	it.each([
		['without', `{"password":"${SECRET}","echo":"${SECRET}"}`],
		['with', `{"__proto__":{"label":"ordinary"},"password":"${SECRET}","echo":"${SECRET}"}`],
	])('redacts a provider error description %s an own __proto__ key in the log payload', async (_label, description) => {
		const error = await rejectWithProviderError(description);

		expect(error).toBeInstanceOf(ServiceUnavailableException);

		const snapshot = snapshotError(error);
		const payload = redactLogPayload(snapshot, collectSensitiveValuesExhaustive(snapshot));

		expect(JSON.stringify(payload)).not.toContain(SECRET);
		expect((payload.err['extensions'] as any).message.echo).toBe(REDACT_TEXT);
	});
});

describe('OAuth2 auth driver provider failure warnings', () => {
	const CLIENT_SECRET = 'S3cretValue/with+chars=0123456789';
	const CODE = 'authorization-code-0123456789';
	const VERIFIER = 'code-verifier-0123456789abcdefghijklmnopq';
	const ACCESS_TOKEN = 'access-token-0123456789abcdef';
	const REFRESH_TOKEN = 'refresh-token-0123456789abcdef';

	let warn: MockInstance;

	beforeEach(() => {
		warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		warn.mockRestore();
	});

	function warnings() {
		return warn.mock.calls.map(([details, label]) => ({ details, label }));
	}

	function failingDriver(client: Record<string, unknown>) {
		const { driver } = createDriver(undefined);

		driver.clientSecrets = [CLIENT_SECRET];
		driver.client = { ...(driver.client as any), ...client };

		return driver;
	}

	function rejectExchange(error: unknown) {
		return failingDriver({ oauthCallback: vi.fn(async () => Promise.reject(error)) })
			.getUserID({ code: CODE, codeVerifier: VERIFIER, state: 'STATE' })
			.catch((caught: unknown) => caught);
	}

	it.each([
		[
			'an invalid grant',
			new errors.OPError({ error: 'invalid_grant', error_description: 'Grant expired' }),
			InvalidTokenException,
			'[OAuth2] Invalid grant',
			{ provider: 'test', code: 'invalid_grant', description: 'Grant expired' },
		],
		[
			'a provider error',
			new errors.OPError({ error: 'server_error', error_description: 'Upstream unavailable' }),
			ServiceUnavailableException,
			'[OAuth2] Unknown OP error',
			{ provider: 'test', code: 'server_error', description: 'Upstream unavailable' },
		],
		[
			'a failed response check',
			new errors.RPError({
				message: 'unexpected iss value, expected https://a.example, got: https://b.example',
				jwt: 'header.payload.signature',
				checks: { code_verifier: VERIFIER },
				params: { code: CODE },
			}),
			InvalidCredentialsException,
			'[OAuth2] Unknown RP error',
			{ provider: 'test', reason: 'unexpected iss value, expected https://a.example, got: https://b.example' },
		],
	])(
		'logs %s once with its own text and returns the same exception',
		async (_label, error, Exception, label, details) => {
			const caught = await rejectExchange(error);

			expect(caught).toBeInstanceOf(Exception);
			expect(warnings()).toEqual([{ details, label }]);
		}
	);

	it('keeps the provider description in the exception it returns for a provider error', async () => {
		const caught = await rejectExchange(
			new errors.OPError({ error: 'server_error', error_description: 'Upstream unavailable' })
		);

		expect((caught as ServiceUnavailableException).extensions).toEqual({
			service: 'oauth2',
			message: 'Upstream unavailable',
		});
	});

	it('logs a state mismatch from a second sign-in without its code verifier', async () => {
		const { driver } = createDriver(undefined);

		const issuer = new Issuer({
			issuer: 'test',
			authorization_endpoint: 'http://127.0.0.1:9/authorize',
			token_endpoint: 'http://127.0.0.1:9/token',
			userinfo_endpoint: 'http://127.0.0.1:9/userinfo',
		});

		driver.clientSecrets = [CLIENT_SECRET];

		driver.client = new issuer.Client({
			client_id: 'client',
			client_secret: CLIENT_SECRET,
			redirect_uris: [driver.redirectUrl],
			response_types: ['code'],
		});

		const secondVerifier = generators.codeVerifier();
		const firstState = generators.codeChallenge(generators.codeVerifier());

		const caught = await driver
			.getUserID({ code: CODE, codeVerifier: secondVerifier, state: firstState })
			.catch((error: unknown) => error);

		expect(caught).toBeInstanceOf(InvalidCredentialsException);
		expect(warnings()).toHaveLength(1);
		expect(warnings()[0]!.label).toBe('[OAuth2] Unknown RP error');
		expect((warnings()[0]!.details as { reason: string }).reason.startsWith('state mismatch')).toBe(true);
		expect(JSON.stringify(warnings())).not.toContain(secondVerifier);
	});

	it.each([
		['client secret', CLIENT_SECRET],
		['authorization code', CODE],
		['code verifier', VERIFIER],
	])('removes an echoed %s from the description', async (_label, echoed) => {
		await rejectExchange(new errors.OPError({ error: 'invalid_client', error_description: `Rejected ${echoed} here` }));

		expect(warnings()).toHaveLength(1);
		expect(JSON.stringify(warnings())).not.toContain(echoed);
	});

	it('removes an echoed access token when the user info request fails', async () => {
		const driver = failingDriver({
			oauthCallback: vi.fn(async () => ({ access_token: ACCESS_TOKEN })),
			userinfo: vi.fn(async () =>
				Promise.reject(
					new errors.OPError({ error: 'invalid_token', error_description: `Token ${ACCESS_TOKEN} revoked` })
				)
			),
		});

		await driver.getUserID({ code: CODE, codeVerifier: VERIFIER, state: 'STATE' }).catch(() => undefined);

		expect(warnings()).toHaveLength(1);
		expect(JSON.stringify(warnings())).not.toContain(ACCESS_TOKEN);
	});

	it('removes an echoed refresh token on refresh', async () => {
		const driver = failingDriver({
			refresh: vi.fn(async () =>
				Promise.reject(
					new errors.OPError({ error: 'invalid_grant', error_description: `Refresh token ${REFRESH_TOKEN} expired` })
				)
			),
		});

		const caught = await driver
			.refresh({ id: 'user-1', auth_data: JSON.stringify({ refreshToken: REFRESH_TOKEN }) } as any)
			.catch((error: unknown) => error);

		expect(caught).toBeInstanceOf(InvalidTokenException);

		expect(warnings()).toEqual([
			{
				details: { provider: 'test', code: 'invalid_grant', description: expect.any(String) },
				label: '[OAuth2] Invalid grant',
			},
		]);

		expect(JSON.stringify(warnings())).not.toContain(REFRESH_TOKEN);
	});

	it('removes an echoed code verifier when building the sign-in URL fails', () => {
		const driver = failingDriver({
			authorizationUrl: vi.fn(() => {
				throw new errors.RPError(`Unsupported parameter for ${VERIFIER}`);
			}),
		});

		expect(() => driver.generateAuthUrl(VERIFIER)).toThrow(InvalidCredentialsException);
		expect(warnings()).toHaveLength(1);
		expect(JSON.stringify(warnings())).not.toContain(VERIFIER);
	});

	describe('with a client secret from the config loader', () => {
		const received: string[] = [];
		let server: Server;

		beforeAll(async () => {
			server = createServer((req, res) => {
				let body = '';

				req.on('data', (chunk) => (body += chunk));

				req.on('end', () => {
					const basic = req.headers.authorization?.split(' ')[1];

					const values = basic
						? [decodeURIComponent(Buffer.from(basic, 'base64').toString().split(':')[1]!)]
						: new URLSearchParams(body).getAll('client_secret');

					received.push(...values);
					res.writeHead(400, { 'content-type': 'application/json' });

					res.end(
						JSON.stringify({
							error: 'invalid_client',
							error_description: `Client secret ${values.join(' and ')} is not valid`,
						})
					);
				});
			});

			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

			const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

			const endpoints = {
				AUTHORIZE_URL: `${base}/authorize`,
				ACCESS_URL: `${base}/token`,
				PROFILE_URL: `${base}/userinfo`,
			};

			const savedEnv = process.env;
			let loaded: Record<string, unknown>;

			process.env = { ...savedEnv };

			for (const [name, secret, extra] of [
				['DIGITS', '73915482650193', {}],
				['COMMA', 'first-secret-part,second-secret-part', { CLIENT_TOKEN_ENDPOINT_AUTH_METHOD: 'client_secret_post' }],
			] as const) {
				for (const [key, value] of Object.entries({
					CLIENT_ID: 'client',
					CLIENT_SECRET: secret,
					...endpoints,
					...extra,
				})) {
					process.env[`AUTH_${name}_${key}`] = value;
				}
			}

			try {
				loaded = ((await vi.importActual('../../env.js')) as { default: Record<string, unknown> }).default;
			} finally {
				process.env = savedEnv;
			}

			for (const key of Object.keys(loaded).filter((key) => key.startsWith('AUTH_'))) {
				(env as Record<string, unknown>)[key] = loaded[key];
			}
		});

		afterAll(async () => {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		});

		it.each([
			['digits-only', 'digits', 73915482650193, ['73915482650193']],
			[
				'comma-containing',
				'comma',
				['first-secret-part', 'second-secret-part'],
				['first-secret-part', 'second-secret-part'],
			],
		])('removes a %s client secret in every form the client sends it', async (_label, name, loadedValue, sent) => {
			const config = getConfigFromEnv(`AUTH_${name.toUpperCase()}_`);

			expect(config['clientSecret']).toEqual(loadedValue);

			const driver = new OAuth2AuthDriver({ knex: {}, schema: { collections: {}, relations: [] } } as any, {
				provider: name,
				...config,
			});

			received.length = 0;

			const caught = await driver
				.getUserID({ code: CODE, codeVerifier: VERIFIER, state: generators.codeChallenge(VERIFIER) })
				.catch((error: unknown) => error);

			expect(caught).toBeInstanceOf(ServiceUnavailableException);
			expect(received).toEqual(sent);
			expect(warnings()).toHaveLength(1);

			for (const value of sent) expect(JSON.stringify(warnings())).not.toContain(value);
		});
	});

	it('falls back to the provider when a known credential cannot be scrubbed, and returns the same exception', async () => {
		const driver = failingDriver({
			oauthCallback: vi.fn(async () => ({ access_token: ACCESS_TOKEN, refresh_token: 'refresh-\uD800-token' })),
			userinfo: vi.fn(async () =>
				Promise.reject(new errors.OPError({ error: 'server_error', error_description: 'Upstream unavailable' }))
			),
		});

		const caught = await driver
			.getUserID({ code: CODE, codeVerifier: VERIFIER, state: 'STATE' })
			.catch((error: unknown) => error);

		expect(caught).toBeInstanceOf(ServiceUnavailableException);
		expect(warnings()).toEqual([{ details: { provider: 'test' }, label: '[OAuth2] Unknown OP error' }]);
	});

	it('returns an unexpected error unchanged without a driver warning', async () => {
		const error = new Error('socket hang up');

		expect(await rejectExchange(error)).toBe(error);
		expect(warn).not.toHaveBeenCalled();
	});
});

describe('OAuth2 callback warnings', () => {
	let warn: MockInstance;

	beforeEach(() => {
		warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
		vi.mocked(logRedactedError).mockClear();
	});

	afterEach(() => {
		warn.mockRestore();
	});

	function callback(login: (payload: Record<string, unknown>) => Promise<unknown>, redirect?: string) {
		vi.mocked(AuthenticationService).mockImplementation(function () {
			return { login: vi.fn((_provider: string, payload: Record<string, unknown>) => login(payload)) } as any;
		});

		const app = express();

		app.use(cookieParser());
		app.use('/auth/login/test', createOAuth2AuthRouter('test'));
		app.use(errorHandler);

		const cookie = jwt.sign({ verifier: 'VERIFIER', redirect, prompt: false }, 'test-secret-for-jwt', {
			issuer: 'cairncms',
			expiresIn: '5m',
		});

		return request(app).get('/auth/login/test/callback?code=CODE&state=STATE').set('Cookie', `oauth2.test=${cookie}`);
	}

	it.each([
		['a CairnCMS exception', new InvalidCredentialsException(), 401, 'INVALID_CREDENTIALS', 'debug'],
		['an unexpected error', new Error('socket hang up'), 500, 'INTERNAL_SERVER_ERROR', 'error'],
	])(
		'passes %s without a redirect to the error handler, with no callback warning',
		async (_label, error, status, code, level) => {
			const response = await callback(async () => Promise.reject(error));

			expect(response.status).toBe(status);
			expect(response.body.errors[0].extensions.code).toBe(code);
			expect(warn).not.toHaveBeenCalled();
			expect(vi.mocked(logRedactedError).mock.calls.map(([logged]) => logged)).toEqual([level]);
		}
	);

	it('redirects with the code of a CairnCMS exception and no callback warning', async () => {
		const response = await callback(async () => Promise.reject(new InvalidCredentialsException()), '/admin');

		expect(response.status).toBe(302);
		expect(response.headers['location']).toBe('/admin?reason=INVALID_CREDENTIALS');
		expect(warn).not.toHaveBeenCalled();
	});

	it('warns once and redirects with UNKNOWN_EXCEPTION for an unexpected error', async () => {
		const error = new Error('socket hang up');
		const response = await callback(async () => Promise.reject(error), '/admin');

		expect(response.headers['location']).toBe('/admin?reason=UNKNOWN_EXCEPTION');
		expect(warn.mock.calls).toEqual([[error, '[OAuth2] Unexpected error during OAuth2 login']]);
	});

	it('redirects with the reason of the exception a fallback warning returns', async () => {
		const { driver } = createDriver(undefined);

		driver.clientSecrets = ['client-secret-0123456789'];

		driver.client = {
			oauthCallback: vi.fn(async () => ({ access_token: 'ACCESS', refresh_token: 'refresh-\uD800-token' })),
			userinfo: vi.fn(async () =>
				Promise.reject(new errors.OPError({ error: 'server_error', error_description: 'Upstream unavailable' }))
			),
		} as any;

		const response = await callback((payload) => driver.getUserID(payload), '/admin');

		expect(response.headers['location']).toBe('/admin?reason=SERVICE_UNAVAILABLE');
		expect(warn.mock.calls).toEqual([[{ provider: 'test' }, '[OAuth2] Unknown OP error']]);
	});
});

describe('OAuth2 auth driver stored value warnings', () => {
	let warn: MockInstance;

	beforeEach(() => {
		warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		warn.mockRestore();
	});

	it('warns about unreadable session data without writing the stored value', async () => {
		const stored = 'stored-session-value-0123456789';
		const { driver } = createDriver(undefined);

		await driver.refresh({ id: 'user-1', auth_data: stored } as any);

		expect(warn.mock.calls).toEqual([[{ provider: 'test' }, "[OAuth2] Session data isn't valid JSON"]]);
		expect(JSON.stringify(warn.mock.calls)).not.toContain(stored);
	});

	it('warns about a duplicate user with the field that collided and not its value', async () => {
		const identifier = 'external-identifier-0123456789';
		const { driver } = createDriver(undefined);

		driver.config = { provider: 'test', identifierKey: 'sub', allowPublicRegistration: true };

		driver.schema = {
			collections: { directus_users: { fields: { external_identifier: { alias: false } } } },
			relations: [],
		} as any;

		(driver as any).fetchUserId = vi.fn(async () => undefined);

		driver.client = {
			oauthCallback: vi.fn(async () => ({ access_token: 'ACCESS' })),
			userinfo: vi.fn(async () => ({ sub: identifier, email: 'user@example.com' })),
		} as any;

		driver.usersService = {
			createOne: vi.fn(async () =>
				Promise.reject(
					new RecordNotUniqueException('external_identifier', {
						collection: 'directus_users',
						field: 'external_identifier',
						invalid: identifier,
					})
				)
			),
		} as any;

		await expect(driver.getUserID(payload)).rejects.toThrow(InvalidProviderException);

		expect(warn.mock.calls).toEqual([
			[{ provider: 'test', field: 'external_identifier' }, '[OAuth2] Failed to register user. User not unique'],
		]);

		expect(JSON.stringify(warn.mock.calls)).not.toContain(identifier);
	});
});
