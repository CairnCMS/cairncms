import { expect } from 'vitest';
import type { Api } from '../fixtures/environment';
import { stepOutput } from '../fixtures/flow-outcomes';
import { flowTest } from '../fixtures/flows';
import { listenerFixtures, outputFlow, outputMismatches, triggerRun } from '../fixtures/operation-outputs';
import { setupRequest } from '../fixtures/request';
import { CreateCollection } from '../fixtures/schema';
import { initializeFixtures } from '../harness/fixture-setup.mjs';

initializeFixtures();

const test = flowTest.extend(listenerFixtures);

type Row = { id: number; name: string; category: string };

const asAdmin = (api: Api) => `Bearer ${api.adminToken}`;

async function createRows(api: Api, collection: string, rows: Omit<Row, 'id'>[]): Promise<Row[]> {
	await CreateCollection(api, {
		collection,
		fields: ['name', 'category'].map((field) => ({ field, type: 'string', meta: {}, schema: {} })),
	});

	if (rows.length === 0) return [];

	const response = await setupRequest(api.url)
		.post(`/items/${collection}`)
		.set('Authorization', asAdmin(api))
		.send(rows);

	return response.body.data;
}

const sortedKeys = (output: unknown) => [...(output as number[])].sort((a, b) => a - b);
const idsOf = (output: unknown) => sortedKeys((output as Row[]).map(({ id }) => id));

test('Read Data returns a record for one key and a list for several keys or a query', async ({ api, flows }) => {
	const collection = 'test_outputs_read';

	const [first, second, third] = await createRows(api, collection, [
		{ name: 'first', category: 'other' },
		{ name: 'second', category: 'picked' },
		{ name: 'third', category: 'other' },
	]);

	const byKey = outputFlow('Outputs read', { collection });
	const byQuery = outputFlow('Outputs read by query', { collection });
	await flows.install([byKey, byQuery]);

	const one = stepOutput(await triggerRun(api, flows, byKey, { key: first!.id }), 'read');
	expect(outputMismatches('item-read', 'success', one, { key: [first!.id] })).toEqual([]);
	expect(one).toMatchObject({ id: first!.id, name: 'first' });

	const several = [first!.id, third!.id];
	const listed = stepOutput(await triggerRun(api, flows, byKey, { key: several }), 'read');
	expect(outputMismatches('item-read', 'success', listed, { key: several })).toEqual([]);
	expect(idsOf(listed)).toEqual(several);

	const queried = stepOutput(await triggerRun(api, flows, byQuery), 'read');
	expect(outputMismatches('item-read', 'success', queried)).toEqual([]);
	expect(idsOf(queried)).toEqual([second!.id]);
});

test('Create Data returns a list of new keys with a payload, and nothing without one', async ({ api, flows }) => {
	const collection = 'test_outputs_create';
	await createRows(api, collection, []);
	const withPayload = outputFlow('Outputs create', { collection });
	const withoutPayload = outputFlow('Outputs create without payload', { collection });
	await flows.install([withPayload, withoutPayload]);

	const payload = { name: 'created', category: 'picked' };
	const created = stepOutput(await triggerRun(api, flows, withPayload, { payload }), 'create');
	expect(outputMismatches('item-create', 'success', created, { payload })).toEqual([]);
	expect(created).toHaveLength(1);

	expect(
		await api
			.database(collection)
			.whereIn('id', created as number[])
			.pluck('name')
	).toEqual(['created']);

	const nothing = stepOutput(await triggerRun(api, flows, withoutPayload), 'create');
	expect(outputMismatches('item-create', 'success', nothing)).toEqual([]);
	expect(nothing).toBeNull();
});

test('Update Data returns one key for one key and a list for several keys or a query', async ({ api, flows }) => {
	const collection = 'test_outputs_update';

	const [first, second, third, fourth] = await createRows(api, collection, [
		{ name: 'first', category: 'picked' },
		{ name: 'second', category: 'other' },
		{ name: 'third', category: 'other' },
		{ name: 'fourth', category: 'other' },
	]);

	const byKey = outputFlow('Outputs update', { collection });
	const byQuery = outputFlow('Outputs update by query', { collection });
	await flows.install([byKey, byQuery]);
	const payload = { name: 'updated' };

	const one = stepOutput(await triggerRun(api, flows, byKey, { key: second!.id, payload }), 'update');
	expect(outputMismatches('item-update', 'success', one, { key: [second!.id], payload })).toEqual([]);
	expect(one).toBe(second!.id);

	const several = [third!.id, fourth!.id];
	const listed = stepOutput(await triggerRun(api, flows, byKey, { key: several, payload }), 'update');
	expect(outputMismatches('item-update', 'success', listed, { key: several, payload })).toEqual([]);
	expect(sortedKeys(listed)).toEqual(several);

	const queried = stepOutput(await triggerRun(api, flows, byQuery, { payload }), 'update');
	expect(outputMismatches('item-update', 'success', queried, { payload })).toEqual([]);
	expect(queried).toEqual([first!.id]);
});

test('Delete Data returns one key for one key and a list for several keys or a query', async ({ api, flows }) => {
	const collection = 'test_outputs_delete';

	const [first, second, third, fourth] = await createRows(api, collection, [
		{ name: 'first', category: 'other' },
		{ name: 'second', category: 'other' },
		{ name: 'third', category: 'other' },
		{ name: 'fourth', category: 'picked' },
	]);

	const byKey = outputFlow('Outputs delete', { collection });
	const byQuery = outputFlow('Outputs delete by query', { collection });
	await flows.install([byKey, byQuery]);

	const one = stepOutput(await triggerRun(api, flows, byKey, { key: first!.id }), 'delete');
	expect(outputMismatches('item-delete', 'success', one, { key: [first!.id] })).toEqual([]);
	expect(one).toBe(first!.id);

	const several = [second!.id, third!.id];
	const listed = stepOutput(await triggerRun(api, flows, byKey, { key: several }), 'delete');
	expect(outputMismatches('item-delete', 'success', listed, { key: several })).toEqual([]);
	expect(sortedKeys(listed)).toEqual(several);

	const queried = stepOutput(await triggerRun(api, flows, byQuery), 'delete');
	expect(outputMismatches('item-delete', 'success', queried)).toEqual([]);
	expect(queried).toEqual([fourth!.id]);
});

test('Condition passes with nothing, and fails with its rule details or an evaluation error', async ({
	api,
	flows,
}) => {
	const condition = outputFlow('Outputs condition');
	const broken = outputFlow('Outputs condition error');
	await flows.install([condition, broken]);

	const failurePath = [
		{ key: 'check', path: 'failure' },
		{ key: 'received', path: 'success' },
	];

	const passed = await triggerRun(api, flows, condition, { pass: true });
	expect(passed.steps).toEqual([{ key: 'check', path: 'success' }]);
	expect(outputMismatches('condition', 'success', stepOutput(passed, 'check'))).toEqual([]);

	const failed = await triggerRun(api, flows, condition, { pass: false });
	expect(failed.steps).toEqual(failurePath);
	const details = stepOutput(failed, 'received');
	expect(outputMismatches('condition', 'failure', details)).toEqual([]);
	expect(details).toEqual([{ path: expect.any(Array), type: expect.any(String) }]);

	const errored = await triggerRun(api, flows, broken, { pass: 'value' });
	expect(errored.steps).toEqual(failurePath);
	const error = stepOutput(errored, 'received');
	expect(outputMismatches('condition', 'failure', error)).toEqual([]);
	expect(error).toEqual({ message: expect.any(String) });
});

test('Transform Payload and Run Script return the value they build', async ({ api, flows }) => {
	const transform = outputFlow('Outputs transform');
	const script = outputFlow('Outputs script');
	await flows.install([transform, script]);

	const shaped = stepOutput(await triggerRun(api, flows, transform, { value: 'shaped' }), 'shape');
	expect(outputMismatches('transform', 'success', shaped)).toEqual([]);
	expect(shaped).toEqual({ echo: 'shaped' });

	const computed = stepOutput(await triggerRun(api, flows, script, { value: 21 }), 'script');
	expect(outputMismatches('exec', 'success', computed)).toEqual([]);
	expect(computed).toEqual({ doubled: 42 });
});

test('a request the default deny list blocks takes the failure path without reaching the listener', async ({
	api,
	flows,
	listener,
}) => {
	const flow = outputFlow('Outputs request');
	await flows.install([flow]);

	const run = await triggerRun(api, flows, flow, { url: `${listener.origin}/ok` });

	expect(run.steps).toEqual([
		{ key: 'fetch', path: 'failure' },
		{ key: 'received', path: 'success' },
	]);

	expect(listener.requests).toBe(0);
});

test('Send Notification returns the keys of the notifications it creates', async ({ api, flows }) => {
	const flow = outputFlow('Outputs notification');
	await flows.install([flow]);

	const user = await setupRequest(api.url)
		.post('/users')
		.set('Authorization', asAdmin(api))
		.send({ email: 'outputs-recipient@example.com', email_notifications: false });

	const recipient = user.body.data.id;
	const keys = stepOutput(await triggerRun(api, flows, flow, { recipient }), 'notify');
	expect(outputMismatches('notification', 'success', keys)).toEqual([]);
	expect(keys).toHaveLength(1);

	const stored = await api
		.database('directus_notifications')
		.whereIn('id', keys as number[])
		.select('recipient');

	expect(stored).toEqual([{ recipient }]);
});

test('Log to Console and Sleep return nothing', async ({ api, flows }) => {
	const flow = outputFlow('Outputs log and sleep');
	await flows.install([flow]);

	const run = await triggerRun(api, flows, flow);

	expect(run.steps).toEqual([
		{ key: 'log', path: 'success' },
		{ key: 'pause', path: 'success' },
	]);

	expect(outputMismatches('log', 'success', stepOutput(run, 'log'))).toEqual([]);
	expect(outputMismatches('sleep', 'success', stepOutput(run, 'pause'))).toEqual([]);
});

test("Trigger Flow returns the child's result for an object payload, and one result per item for a list", async ({
	api,
	flows,
}) => {
	const parent = outputFlow('Outputs trigger');
	const child = outputFlow('Outputs child');
	await flows.install([parent, child]);

	const object = { value: 'one' };
	const single = stepOutput(await triggerRun(api, flows, parent, { payload: object }), 'call');
	flows.started(child.id);
	await flows.finished(child.id);
	expect(outputMismatches('trigger', 'success', single, { payload: object })).toEqual([]);
	expect(single).toEqual({ received: 'one' });

	const items = [{ value: 'a' }, { value: 'b' }];
	const each = stepOutput(await triggerRun(api, flows, parent, { payload: items }), 'call');
	flows.started(child.id, 2);
	await flows.finished(child.id);
	expect(outputMismatches('trigger', 'success', each, { payload: items })).toEqual([]);
	expect(each).toEqual([{ received: 'a' }, { received: 'b' }]);
});
