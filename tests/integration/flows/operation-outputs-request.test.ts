import { expect } from 'vitest';
import { createApiTest } from '../fixtures/environment';
import { stepOutput } from '../fixtures/flow-outcomes';
import { flowFixtures } from '../fixtures/flows';
import { listenerFixtures, outputFlow, outputMismatches, triggerRun } from '../fixtures/operation-outputs';
import { initializeFixtures } from '../harness/fixture-setup.mjs';

initializeFixtures();

const test = createApiTest({ env: { IMPORT_IP_DENY_LIST: '169.254.169.254' } })
	.extend(flowFixtures)
	.extend(listenerFixtures);

test('a successful request returns the response status, headers, and data', async ({ api, flows, listener }) => {
	const flow = outputFlow('Outputs request');
	await flows.install([flow]);

	const run = await triggerRun(api, flows, flow, { url: `${listener.origin}/ok` });
	expect(run.steps).toEqual([{ key: 'fetch', path: 'success' }]);

	const response = stepOutput(run, 'fetch');
	expect(outputMismatches('request', 'success', response)).toEqual([]);
	expect(response).toMatchObject({ status: 200, data: { ok: true } });
	expect(listener.requests).toBe(1);
});

test('a request answered with an error status takes the failure path with that response', async ({
	api,
	flows,
	listener,
}) => {
	const flow = outputFlow('Outputs request');
	await flows.install([flow]);

	const run = await triggerRun(api, flows, flow, { url: `${listener.origin}/missing` });

	expect(run.steps).toEqual([
		{ key: 'fetch', path: 'failure' },
		{ key: 'received', path: 'success' },
	]);

	const response = stepOutput(run, 'received');
	expect(outputMismatches('request', 'failure', response)).toEqual([]);
	expect(response).toMatchObject({ status: 404, data: { error: 'missing' } });
	expect(listener.requests).toBe(1);
});

test('an error before the request is sent takes the failure path with its message', async ({
	api,
	flows,
	listener,
}) => {
	const flow = outputFlow('Outputs request', { headers: 'not a list' });
	await flows.install([flow]);

	const run = await triggerRun(api, flows, flow, { url: `${listener.origin}/ok` });

	expect(run.steps).toEqual([
		{ key: 'fetch', path: 'failure' },
		{ key: 'received', path: 'success' },
	]);

	const error = stepOutput(run, 'received');
	expect(outputMismatches('request', 'failure', error)).toEqual([]);
	expect(error).toEqual({ message: expect.any(String) });
	expect(listener.requests).toBe(0);
});
