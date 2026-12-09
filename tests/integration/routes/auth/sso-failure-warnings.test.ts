import { expect } from 'vitest';
import { createApiTest, type Api } from '../../fixtures/environment';
import request from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

const PROVIDER = 'sso';
const LOG_BARRIER = 'sso_failure_log_barrier_5c2e';
const UNUSED_PROVIDER = 'http://127.0.0.1:9';

const test = createApiTest({
	absoluteOrigin: true,
	env: {
		LOG_STYLE: 'raw',
		LOG_LEVEL: 'debug',
		AUTH_PROVIDERS: PROVIDER,
		AUTH_SSO_DRIVER: 'oauth2',
		AUTH_SSO_CLIENT_ID: 'client',
		AUTH_SSO_CLIENT_SECRET: 'client-secret-for-integration',
		AUTH_SSO_AUTHORIZE_URL: `${UNUSED_PROVIDER}/authorize`,
		AUTH_SSO_ACCESS_URL: `${UNUSED_PROVIDER}/token`,
		AUTH_SSO_PROFILE_URL: `${UNUSED_PROVIDER}/userinfo`,
	},
});

initializeFixtures();

async function logsThroughLine(api: Api, offset: number, parts: string[]) {
	const window = async () => (await api.readLogs()).slice(offset);

	await expect
		.poll(async () => (await window()).split('\n').some((line) => parts.every((part) => line.includes(part))), {
			timeout: 10_000,
		})
		.toBe(true);

	return window();
}

function logRecords(logs: string): Record<string, unknown>[] {
	return logs.split('\n').flatMap((line) => {
		try {
			return [JSON.parse(line)];
		} catch {
			return [];
		}
	});
}

async function startSignIn(api: Api) {
	const response = await request(api.url).get(`/auth/login/${PROVIDER}`).query({ redirect: '/admin' }).expect(302);
	const state = new URL(response.headers['location']!).searchParams.get('state');

	const cookie = ([] as string[])
		.concat(response.headers['set-cookie'] ?? [])
		.find((header) => header.startsWith(`oauth2.${PROVIDER}=`))
		?.split(';')[0];

	expect(state).toBeTruthy();
	expect(cookie).toBeTruthy();

	return { state: state!, cookie: cookie! };
}

function verifierOf(cookie: string): string {
	const payload = cookie.slice(cookie.indexOf('=') + 1).split('.')[1]!;
	return JSON.parse(Buffer.from(payload, 'base64url').toString()).verifier;
}

test('logs one warning without the code verifier when a sign-in returns after another one started', async ({ api }) => {
	const offset = (await api.readLogs()).length;
	const first = await startSignIn(api);
	const second = await startSignIn(api);
	const verifier = verifierOf(second.cookie);

	expect(verifier).toBeTruthy();

	const response = await request(api.url)
		.get(`/auth/login/${PROVIDER}/callback`)
		.query({ code: 'authorization-code', state: first.state })
		.set('Cookie', second.cookie)
		.expect(302);

	expect(response.headers['location']).toBe('/admin?reason=INVALID_CREDENTIALS');

	await request(api.url).get(`/${LOG_BARRIER}`).expect(404);

	const logs = await logsThroughLine(api, offset, ['ROUTE_NOT_FOUND', LOG_BARRIER]);
	const warnings = logRecords(logs).filter((record) => record['msg'] === '[OAuth2] Unknown RP error');

	expect(warnings).toHaveLength(1);
	expect(logs).not.toContain(verifier);
	expect(warnings[0]).toMatchObject({ level: 40, provider: PROVIDER });
	expect(String(warnings[0]!['reason']).startsWith('state mismatch')).toBe(true);
});
