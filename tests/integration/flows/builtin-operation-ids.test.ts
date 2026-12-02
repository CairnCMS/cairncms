import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { createApiTest, type Api } from '../fixtures/environment';
import { stepOutput } from '../fixtures/flow-outcomes';
import { flowFixtures, type FlowDefinition } from '../fixtures/flows';
import request from '../fixtures/request';
import { initializeFixtures } from '../harness/fixture-setup.mjs';
import { sleep } from '../utils/sleep';

initializeFixtures();

const FULL_AUTHORITY_CLAIM = 'cairncms-extension-builtin-claim';
const CONFINED_CLAIM = 'cairncms-extension-confined-builtin-claim';

const test = createApiTest({
	extensions: [FULL_AUTHORITY_CLAIM, CONFINED_CLAIM],
	extensionStatuses: { [FULL_AUTHORITY_CLAIM]: 'failed', [CONFINED_CLAIM]: 'partial' },
}).extend(flowFixtures);

const reserved = { code: 'OPERATION_RESERVED', detail: expect.stringContaining('"log"') };

function logFlow(message: string): FlowDefinition {
	return {
		id: 'e3441f57-da2a-4451-88ba-0f5e5d7f9446',
		name: 'Built-in log',
		icon: null,
		color: null,
		description: null,
		status: 'active',
		trigger: 'webhook',
		accountability: 'all',
		options: { method: 'GET', cacheEnabled: false },
		operation: '0bb89b21-68f1-4296-8f79-515d8e9d38e7',
		operations: [
			{
				id: '0bb89b21-68f1-4296-8f79-515d8e9d38e7',
				name: null,
				key: 'log',
				type: 'log',
				position_x: 19,
				position_y: 1,
				options: { message },
				resolve: null,
				reject: null,
			},
		],
	};
}

/** Polls the API's log for a marker, because a line can reach the file after its response. */
async function logContains(api: Api, marker: string): Promise<boolean> {
	const deadline = performance.now() + 5000;

	while (performance.now() < deadline) {
		if ((await api.readLogs()).includes(marker)) return true;
		await sleep(25);
	}

	return false;
}

test('a step of type log runs the built-in operation while extensions of both runtimes claim the ID', async ({
	api,
	flows,
}) => {
	const message = `builtin-log-${randomUUID()}`;
	const flow = logFlow(message);
	await flows.install([flow]);

	await request(api.url).get(`/flows/trigger/${flow.id}`);
	const [run] = await flows.runs(flow.id);

	expect(run!.steps).toEqual([{ key: 'log', path: 'success' }]);
	expect(stepOutput(run!, 'log')).toBe(null);
	expect(await logContains(api, message)).toBe(true);
});

test('the diagnostics refuse each claim on a built-in ID and keep the rest of the bundle', async ({ api }) => {
	const response = await request(api.url).get('/extensions').set('Authorization', `Bearer ${api.adminToken}`);

	expect(response.status).toBe(200);

	type Row = { name: string; status: string; entries?: { name: string; type: string }[] };
	const row = (name: string) => (response.body.data as Row[]).find((entry) => entry.name === name);

	const entry = (name: string, type: string) =>
		row(CONFINED_CLAIM)?.entries?.find((e) => e.name === name && e.type === type);

	expect(row(FULL_AUTHORITY_CLAIM)).toMatchObject({ status: 'failed', reason: reserved });
	expect(row(CONFINED_CLAIM)).toMatchObject({ status: 'partial', runtime: 'confined-server' });
	expect(entry('log', 'operation')).toMatchObject({ status: 'failed', reason: reserved });
	expect(entry('builtin-claim-status', 'endpoint')).toMatchObject({ status: 'loaded' });
});

test("a refused operation entry leaves its bundle's endpoint serving", async ({ api }) => {
	const response = await request(api.url).get('/builtin-claim-status');

	expect([response.status, response.body]).toEqual([200, { ok: true }]);
});
