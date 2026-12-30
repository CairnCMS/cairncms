import { describe, expect, inject } from 'vitest';
import { createReadStream, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as common from '../../common/functions';
import { type Api } from '../../fixtures/environment';
import request, { setupRequest } from '../../fixtures/request';
import { createStorageTest } from '../../fixtures/storage';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const test = createStorageTest();
const autocannon = createRequire(import.meta.url).resolve('autocannon/autocannon.js');
const imageFilePath = fileURLToPath(new URL('../../fixtures/assets/layers.png', import.meta.url));
const imageBytes = readFileSync(imageFilePath);

const ATTACK_REQUESTS = 600;
const UNSERVABLE_TYPE = 'image/png\u0001';
const VICTIM_DEADLINE_MS = 60_000;

// More than the S3 driver's 500 pooled connections, so abandoned downloads that kept theirs would starve the victim.
const INTERRUPTED_DOWNLOADS = 520;
const LARGE_OBJECT_BYTES = 16 * 1024 * 1024;

// Bounds a download queued behind a pool that abandoned downloads still hold, below the 30 s default test timeout.
const DOWNLOAD_DEADLINE_MS = 20_000;

type VictimOutcome =
	| { kind: 'response'; status: number; bodyMatches: boolean }
	| { kind: 'transport error'; message: string }
	| { kind: 'client timeout' };

async function createTenant(api: Api, name: string, token: string) {
	const role = await common.CreateRole(api, { name, appAccessEnabled: false, adminAccessEnabled: false });
	const ownFiles = { uploaded_by: { _eq: '$CURRENT_USER' } };

	for (const [action, permissions] of [
		['create', {}],
		['read', ownFiles],
		['update', ownFiles],
	] as const) {
		await setupRequest(api.url)
			.post('/permissions')
			.set('Authorization', `Bearer ${api.adminToken}`)
			.send({ role: role.id, collection: 'directus_files', action, fields: ['*'], permissions, validation: {} })
			.expect(200);
	}

	await common.CreateUser(api, { token, email: `${token.toLowerCase()}@example.com`, role: role.id });

	const upload = await setupRequest(api.url)
		.post('/files')
		.set('Authorization', `Bearer ${token}`)
		.field('storage', 's3')
		.attach('file', createReadStream(imageFilePath))
		.expect(200);

	return upload.body.data.id as string;
}

/** Fetches a tenant's image, giving up at the victim deadline. */
async function fetchWithinDeadline(api: Api, file: string, token: string): Promise<VictimOutcome> {
	const probe = request(api.url)
		.get(`/assets/${file}`)
		.set('Authorization', `Bearer ${token}`)
		.timeout(VICTIM_DEADLINE_MS * 2);

	let deadline: NodeJS.Timeout | undefined;

	try {
		return await Promise.race([
			probe.then(
				(res): VictimOutcome => ({
					kind: 'response',
					status: res.status,
					bodyMatches: Buffer.isBuffer(res.body) && res.body.equals(imageBytes),
				}),
				(error): VictimOutcome => ({ kind: 'transport error', message: error.message })
			),
			new Promise<VictimOutcome>((resolve) => {
				deadline = setTimeout(() => {
					probe.abort();
					resolve({ kind: 'client timeout' });
				}, VICTIM_DEADLINE_MS);
			}),
		]);
	} finally {
		clearTimeout(deadline);
	}
}

/**
 * Starts one download and abandons it after its first chunk. Reports `interrupted 200` only when
 * the response advertised the whole object and that chunk was a part of it.
 */
function interruptOne(url: string, agent: http.Agent): Promise<string> {
	return new Promise((resolve) => {
		const req = http.get(url, { agent }, (res) => {
			res.once('data', (chunk: Buffer) => {
				const advertised = Number(res.headers['content-length']);

				resolve(
					advertised === LARGE_OBJECT_BYTES && chunk.length < LARGE_OBJECT_BYTES
						? `interrupted ${res.statusCode}`
						: `unexpected ${res.statusCode}: ${chunk.length} of ${advertised} bytes`
				);

				req.destroy();
			});

			res.once('close', () => resolve(`closed before any data ${res.statusCode}`));
		});

		const deadline = setTimeout(() => {
			resolve('no data before the deadline');
			req.destroy();
		}, DOWNLOAD_DEADLINE_MS);

		req.once('close', () => clearTimeout(deadline));
		req.on('error', (error) => resolve(`error ${error.message}`));
	});
}

/** Starts the given number of downloads at once, each abandoned after its first chunk or at its deadline. */
async function interruptedDownloads(url: string, count: number) {
	const agent = new http.Agent({ keepAlive: false });

	try {
		return await Promise.all(Array.from({ length: count }, () => interruptOne(url, agent)));
	} finally {
		agent.destroy();
	}
}

describe('/assets', () => {
	describe('GET /assets/:id with a shared S3 connection pool', () => {
		test("keeps serving another tenant's assets after a burst of requests for a file that cannot be served", async ({
			api,
		}) => {
			const tenantA = 'PoolTenantAToken';
			const tenantB = 'PoolTenantBToken';
			const fileA = await createTenant(api, 'Pool Tenant A', tenantA);
			const fileB = await createTenant(api, 'Pool Tenant B', tenantB);

			await request(api.url)
				.patch(`/files/${fileA}`)
				.set('Authorization', `Bearer ${tenantA}`)
				.send({ type: UNSERVABLE_TYPE })
				.expect(200);

			const observations: Record<string, unknown> = {};
			let attack: { statusCodeStats: Record<string, { count: number }>; errors: number; timeouts: number } | undefined;
			let loadProcess: { status: number | null; signal: string | null; completed: unknown } | undefined;
			let victim: VictimOutcome | undefined;

			try {
				const attackStarted = Date.now();
				const url = `${api.url}/assets/${fileA}?access_token=${tenantA}`;

				const load = api.startNode(
					autocannon,
					['--json', '-c', '100', '-a', String(ATTACK_REQUESTS), '--timeout', '60', url],
					{ timeoutMs: 600_000 }
				);

				load.child.stdin!.end();
				const result = await load.result;
				const attackEnded = Date.now();

				observations['load'] = {
					status: result.status,
					signal: result.signal,
					durationMs: attackEnded - attackStarted,
				};

				const report = JSON.parse(result.stdout);
				loadProcess = { status: result.status, signal: result.signal, completed: report.requests?.total };
				attack = { statusCodeStats: report.statusCodeStats, errors: report.errors, timeouts: report.timeouts };
				observations['attack'] = { ...attack, completed: report.requests?.total };

				const victimStarted = Date.now();

				victim = await fetchWithinDeadline(api, fileB, tenantB);

				observations['victim'] = {
					...victim,
					elapsedMs: Date.now() - victimStarted,
					gapSinceAttackMs: victimStarted - attackEnded,
				};
			} finally {
				await writeFile(
					join(inject('integration').directory, `${basename(api.directory)}-s3-pool-observations.json`),
					JSON.stringify(observations, null, 2)
				);
			}

			expect(victim).toEqual({ kind: 'response', status: 200, bodyMatches: true });
			expect(loadProcess).toEqual({ status: 0, signal: null, completed: ATTACK_REQUESTS });
			expect(attack).toEqual({ statusCodeStats: { '500': { count: ATTACK_REQUESTS } }, errors: 0, timeouts: 0 });

			await request(api.url)
				.patch(`/files/${fileA}`)
				.set('Authorization', `Bearer ${tenantA}`)
				.send({ type: 'image/png' })
				.expect(200);

			await request(api.url).get(`/assets/${fileA}`).set('Authorization', `Bearer ${tenantA}`).expect(200);
		}, 600_000);

		test("keeps serving another tenant's assets after more downloads are abandoned than the pool has connections", async ({
			api,
		}) => {
			const interrupter = 'PoolTenantCToken';
			const tenantD = 'PoolTenantDToken';
			await createTenant(api, 'Pool Tenant C', interrupter);
			const fileD = await createTenant(api, 'Pool Tenant D', tenantD);

			const large = await setupRequest(api.url)
				.post('/files')
				.set('Authorization', `Bearer ${interrupter}`)
				.field('storage', 's3')
				.attach('file', Buffer.alloc(LARGE_OBJECT_BYTES, 0x61), {
					filename: 'large.bin',
					contentType: 'application/octet-stream',
				})
				.expect(200);

			const outcomes = await interruptedDownloads(
				`${api.url}/assets/${large.body.data.id}?access_token=${interrupter}`,
				INTERRUPTED_DOWNLOADS
			);

			expect(outcomes.filter((outcome) => outcome !== 'interrupted 200')).toEqual([]);

			expect(await fetchWithinDeadline(api, fileD, tenantD)).toEqual({
				kind: 'response',
				status: 200,
				bodyMatches: true,
			});
		});
	});
});
