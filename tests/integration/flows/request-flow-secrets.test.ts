import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { Api } from '../fixtures/environment';
import { countRunRecords, readFinishedRuns, stepOutput, type FinishedRun } from '../fixtures/flow-outcomes';
import { defineFlows, flowFixtures, type FlowDefinition, type FlowFixture } from '../fixtures/flows';
import secretsJson from '../fixtures/flows/request-flow-secrets.json';
import request from '../fixtures/request';
import { createRequestListenerTest } from '../fixtures/request-listener';
import { CreateCollection } from '../fixtures/schema';
import { initializeFixtures } from '../harness/fixture-setup.mjs';
import { sleep } from '../utils/sleep';

initializeFixtures();

const NUMERIC_KEY = '20240601';
const LISTED_KEY = 'alpha,beta';
const ECHO_KEY = `echo-key-${randomUUID()}`;
const OTHER_VALUE = `other-secret-${randomUUID()}`;
const HOOK_TOKEN = `hook-token-${randomUUID()}`;
const QUOTED_ID = randomUUID();
const QUOTED_KEY = `demo'key ${QUOTED_ID}`;
const QUOTED_SENT = `demo%27key%20${QUOTED_ID}`;
const PADDED_KEY = `padded-key-${randomUUID()}`;

const test = createRequestListenerTest((origin) => ({
	env: {
		IMPORT_IP_DENY_LIST: '169.254.169.254',
		CAIRNCMS_FLOW_CONTACT_SYNC_URL: `${origin}/contacts`,
		CAIRNCMS_FLOW_CONTACT_SYNC_X_API_KEY: NUMERIC_KEY,
		CAIRNCMS_FLOW_CONTACT_SYNC_API_KEY: LISTED_KEY,
		CAIRNCMS_FLOW_ECHO_KEY: ECHO_KEY,
		CAIRNCMS_FLOW_OTHER: OTHER_VALUE,
		CAIRNCMS_FLOW_HOOK_URL: `${origin}/hooks/${HOOK_TOKEN}?wait=true`,
		CAIRNCMS_FLOW_QUOTED_KEY: QUOTED_KEY,
		CAIRNCMS_FLOW_PADDED_KEY: ` ${PADDED_KEY}\t`,
		SITE_LABEL: 'integration-site',
		FLOWS_ENV_ALLOW_LIST: 'SITE_LABEL,CAIRNCMS_FLOW_ECHO_KEY,[CAIRNCMS_FLOW_OTHER]',
		LOG_STYLE: 'raw',
	},
	extensions: ['cairncms-extension-confined-log-operation'],
})).extend(flowFixtures);

function named(name: string): FlowDefinition {
	const flow = defineFlows('request-flow-secrets.json', secretsJson).find((definition) => definition.name === name);
	if (!flow) throw new Error(`No flow definition named ${name}`);
	return flow;
}

const asAdmin = (api: Api) => `Bearer ${api.adminToken}`;

async function createCollection(api: Api, collection: string, fields: string[]): Promise<void> {
	await CreateCollection(api, {
		collection,
		fields: fields.map((field) => ({ field, type: 'string', meta: {}, schema: {} })),
	});
}

const REDACTED = '--redact--';

/** The flow's one run record since the case began, as stored. */
async function onlyRun(api: Api, flows: FlowFixture, flowId: string): Promise<FinishedRun> {
	const records = await readFinishedRuns(api.database, flowId, { after: flows.baseline });
	expect(records).toHaveLength(1);
	return records[0]!;
}

/** The server log's line naming the missing variable, written since the offset. */
async function missingSecretWarning(api: Api, logOffset: number): Promise<string | undefined> {
	await expect
		.poll(async () => (await api.readLogs()).slice(logOffset), { timeout: 5000 })
		.toContain('CAIRNCMS_FLOW_CONTACT_SYNC_MISSING');

	return (await api.readLogs())
		.slice(logOffset)
		.split('\n')
		.find((entry) => entry.includes('CAIRNCMS_FLOW_CONTACT_SYNC_MISSING'));
}

/** Polls the file API's log, because a line can reach the file after the response that caused it. */
async function logContains(api: Api, marker: string): Promise<boolean> {
	const deadline = performance.now() + 5000;

	while (performance.now() < deadline) {
		if ((await api.readLogs()).includes(marker)) return true;
		await sleep(25);
	}

	return false;
}

test('sends the URL, a header and a query parameter from flow secrets exactly as the instance sets them', async ({
	api,
	flows,
	listener,
}) => {
	const flow = named('Secrets delivery');
	await flows.install([flow]);

	const response = await request(api.url).post(`/flows/trigger/${flow.id}`).send({});

	expect(response.status).toBe(200);
	expect(listener.received).toHaveLength(1);

	const [sent] = listener.received;

	expect(sent).toMatchObject({ method: 'GET', path: '/contacts' });
	expect(sent!.query.getAll('api_key')).toEqual([LISTED_KEY]);
	expect(sent!.headers['x-api-key']).toBe(NUMERIC_KEY);

	const record = await onlyRun(api, flows, flow.id);

	expect((record.steps[0] as { options: unknown }).options).toEqual(flow.operations[0]!.options);
	expect(JSON.stringify(record)).not.toContain(LISTED_KEY);
});

test('fails a step whose flow secret is missing before sending anything, and takes its failure path', async ({
	api,
	flows,
	listener,
}) => {
	const flow = named('Secrets missing');
	await flows.install([flow]);
	const logOffset = (await api.readLogs()).length;

	const response = await request(api.url).post(`/flows/trigger/${flow.id}`).send({});

	expect(response.status).toBe(200);
	expect(listener.received).toEqual([]);
	expect(JSON.stringify(response.body)).not.toContain('CONTACT_SYNC_MISSING');

	const [run] = await flows.runs(flow.id);

	expect(run!.steps).toEqual([
		{ key: 'send', path: 'failure' },
		{ key: 'received', path: 'success' },
	]);

	expect(stepOutput(run!, 'received')).toMatchObject({
		code: 'SERVICE_UNAVAILABLE',
		message: "A flow secret this step uses isn't available on this instance.",
	});

	expect(await missingSecretWarning(api, logOffset)).toContain(flow.operation);
});

test('refuses a blocked write with SERVICE_UNAVAILABLE when a flow secret is missing', async ({
	api,
	flows,
	listener,
}) => {
	await createCollection(api, 'test_flow_secrets_blocked', ['name']);
	const flow = named('Secrets missing blocking');
	await flows.install([flow]);
	const logOffset = (await api.readLogs()).length;

	const response = await request(api.url)
		.post('/items/test_flow_secrets_blocked')
		.set('Authorization', asAdmin(api))
		.send({ name: 'refused' });

	expect(response.status).toBe(503);

	expect(response.body.errors[0]).toMatchObject({
		message: "A flow secret this step uses isn't available on this instance.",
		extensions: { code: 'SERVICE_UNAVAILABLE' },
	});

	expect(JSON.stringify(response.body)).not.toContain('CONTACT_SYNC_MISSING');
	expect(await api.database('test_flow_secrets_blocked').select('id')).toEqual([]);
	expect(listener.received).toEqual([]);
	expect(await missingSecretWarning(api, logOffset)).toContain(flow.operation);
});

test("returns a vendor's echo of a flow secret unchanged, and keeps it out of the run record", async ({
	api,
	flows,
	listener,
}) => {
	const flow = named('Secrets echo');
	await flows.install([flow]);

	const response = await request(api.url)
		.post(`/flows/trigger/${flow.id}`)
		.send({ url: `${listener.origin}/echo` });

	expect(response.status).toBe(200);
	expect(response.body).toMatchObject({ status: 200, data: { received: ECHO_KEY } });
	expect(listener.received[0]!.headers['x-api-key']).toBe(ECHO_KEY);

	const record = await onlyRun(api, flows, flow.id);

	expect(record.data['send']).toMatchObject({ data: { received: REDACTED } });
	expect(JSON.stringify(record)).not.toContain(ECHO_KEY);
});

test("keeps a vendor's echo out of a blocked write's error and the platform log, and rolls back its run record", async ({
	api,
	flows,
	listener,
}) => {
	await createCollection(api, 'test_flow_secrets_echoed', ['name', 'url']);
	const flow = named('Secrets echo blocking');
	await flows.install([flow]);
	const tag = randomUUID();

	const response = await request(api.url)
		.post('/items/test_flow_secrets_echoed')
		.set('Authorization', asAdmin(api))
		.send({ name: 'echoed', url: `${listener.origin}/reject?case=${tag}` });

	expect(response.status).toBe(500);
	expect(listener.received[0]!.headers['x-api-key']).toBe(ECHO_KEY);
	expect(JSON.stringify(response.body)).not.toContain(ECHO_KEY);
	expect(await logContains(api, tag)).toBe(true);
	expect(await api.readLogs()).not.toContain(ECHO_KEY);
	expect(await countRunRecords(api.database, flow.id, { after: flows.baseline })).toEqual({ activity: 0, detail: 0 });
	expect(await api.database('test_flow_secrets_echoed').select('id')).toEqual([]);
});

test("keeps a webhook URL's path out of the run record when the server names it without the query", async ({
	api,
	flows,
	listener,
}) => {
	const flow = named('Secrets hook');
	await flows.install([flow]);

	const response = await request(api.url).post(`/flows/trigger/${flow.id}`).send({});

	expect(response.status).toBe(200);
	expect(listener.received[0]!.path).toBe(`/hooks/${HOOK_TOKEN}`);
	expect(response.body).toMatchObject({ status: 404, data: `<pre>Cannot POST /hooks/${HOOK_TOKEN}</pre>` });

	const record = await onlyRun(api, flows, flow.id);

	expect(record.data['received']).toMatchObject({ status: 404, data: `<pre>Cannot POST ${REDACTED}</pre>` });
	expect(JSON.stringify(record)).not.toContain(HOOK_TOKEN);
});

test("keeps a webhook URL's path out of a blocked write's error and the platform log", async ({
	api,
	flows,
	listener,
}) => {
	await createCollection(api, 'test_flow_secrets_hooked', ['name']);
	const flow = named('Secrets hook blocking');
	await flows.install([flow]);
	const logOffset = (await api.readLogs()).length;

	const response = await request(api.url)
		.post('/items/test_flow_secrets_hooked')
		.set('Authorization', asAdmin(api))
		.send({ name: 'hooked' });

	expect(response.status).toBe(500);
	expect(listener.received[0]!.path).toBe(`/hooks/${HOOK_TOKEN}`);
	expect(JSON.stringify(response.body)).not.toContain(HOOK_TOKEN);

	await expect
		.poll(async () => (await api.readLogs()).slice(logOffset), { timeout: 5000 })
		.toContain(`Cannot POST ${REDACTED}`);

	expect((await api.readLogs()).slice(logOffset)).not.toContain(HOOK_TOKEN);
	expect(await countRunRecords(api.database, flow.id, { after: flows.baseline })).toEqual({ activity: 0, detail: 0 });
	expect(await api.database('test_flow_secrets_hooked').select('id')).toEqual([]);
});

test("keeps a query value's sent form out of the run record and Log to Console's output", async ({
	api,
	flows,
	listener,
}) => {
	const flow = named('Secrets query echo');
	await flows.install([flow]);
	const tag = randomUUID();
	const logOffset = (await api.readLogs()).length;

	const response = await request(api.url)
		.post(`/flows/trigger/${flow.id}`)
		.send({ url: `${listener.origin}/reject`, tag });

	expect(response.status).toBe(200);
	expect(listener.received[0]!.query.get('api_key')).toBe(QUOTED_KEY);
	expect(response.body).toMatchObject({ status: 400, data: { target: `/reject?api_key=${QUOTED_SENT}` } });

	const run = await onlyRun(api, flows, flow.id);
	const record = JSON.stringify(run);

	expect(run.data['received']).toMatchObject({ data: { target: `/reject?api_key=${REDACTED}` } });
	expect(record).not.toContain(QUOTED_SENT);
	expect(record).not.toContain(QUOTED_KEY);

	await expect
		.poll(async () => (await api.readLogs()).slice(logOffset), { timeout: 5000 })
		.toContain(`flow-secrets-query-logged ${tag}`);

	const logged = (await api.readLogs()).slice(logOffset);
	const line = logged.split('\n').find((entry) => entry.includes(`flow-secrets-query-logged ${tag}`));

	expect(line).toContain(`/reject?api_key=${REDACTED}`);
	expect(logged).not.toContain(QUOTED_SENT);
	expect(logged).not.toContain(QUOTED_KEY);
});

test("keeps a padded header value's unpadded echo out of the run record", async ({ api, flows, listener }) => {
	const flow = named('Secrets padded echo');
	await flows.install([flow]);

	const response = await request(api.url)
		.post(`/flows/trigger/${flow.id}`)
		.send({ url: `${listener.origin}/echo` });

	expect(response.status).toBe(200);
	expect(listener.received[0]!.headers['x-api-key']).toBe(PADDED_KEY);
	expect(response.body).toMatchObject({ status: 200, data: { received: PADDED_KEY } });

	const record = await onlyRun(api, flows, flow.id);

	expect(record.data['send']).toMatchObject({ data: { received: REDACTED } });
	expect(JSON.stringify(record)).not.toContain(PADDED_KEY);
});

test("keeps a vendor's echo out of a confined step's host log", async ({ api, flows, listener }) => {
	const flow = named('Secrets confined log');
	await flows.install([flow]);
	const tag = randomUUID();
	const logOffset = (await api.readLogs()).length;

	const response = await request(api.url)
		.post(`/flows/trigger/${flow.id}`)
		.send({ url: `${listener.origin}/reject`, tag });

	expect(response.status).toBe(200);
	expect(response.body).toEqual({ logged: true });
	expect(listener.received[0]!.headers['x-api-key']).toBe(ECHO_KEY);

	await expect
		.poll(async () => (await api.readLogs()).slice(logOffset), { timeout: 5000 })
		.toContain(`flow-secrets-confined-logged ${tag}`);

	const logged = (await api.readLogs()).slice(logOffset);
	const line = logged.split('\n').find((entry) => entry.includes(`flow-secrets-confined-logged ${tag}`));

	expect(line).toContain('"target":"/reject"');
	expect(line).toContain(`"received":"${REDACTED}"`);
	expect(logged).not.toContain(ECHO_KEY);
});

test("keeps a child's echo out of the parent's run record when Trigger Flow returns it", async ({
	api,
	flows,
	listener,
}) => {
	const parent = named('Secrets parent');
	const child = named('Secrets child');
	await flows.install([parent, child]);

	const response = await request(api.url)
		.post(`/flows/trigger/${parent.id}`)
		.send({ url: `${listener.origin}/echo` });

	expect(response.status).toBe(200);
	expect(response.body).toMatchObject({ data: { received: ECHO_KEY } });

	flows.started(child.id);
	await flows.finished(child.id);

	const parentRecord = await onlyRun(api, flows, parent.id);
	const childRecord = await onlyRun(api, flows, child.id);

	expect(parentRecord.data['call']).toMatchObject({ data: { received: REDACTED } });
	expect(childRecord.data['send']).toMatchObject({ data: { received: REDACTED } });
	expect(JSON.stringify(parentRecord)).not.toContain(ECHO_KEY);
	expect(JSON.stringify(childRecord)).not.toContain(ECHO_KEY);
});

test('leaves every flow secret out of $env, even when the allow list names one', async ({ api, flows }) => {
	const flow = named('Secrets env');
	await flows.install([flow]);

	const response = await request(api.url).get(`/flows/trigger/${flow.id}`);

	expect([response.status, response.body]).toEqual([200, { SITE_LABEL: 'integration-site' }]);
});

test("never resolves a flow secret named in an anonymous caller's data", async ({ api, flows, listener }) => {
	const flow = named('Secrets from caller data');
	await flows.install([flow]);
	const forged = { $flowSecret: 'OTHER' };

	const response = await request(api.url)
		.post(`/flows/trigger/${flow.id}`)
		.send({ url: `${listener.origin}/echo`, auth: forged, payload: { token: forged } });

	expect(response.status).toBe(200);
	expect(listener.received).toHaveLength(1);

	const sentKey = listener.received[0]!.headers['x-api-key'];

	expect(sentKey).toEqual(expect.any(String));
	expect(sentKey).not.toBe('');
	expect(response.body).toMatchObject({ status: 200, data: { received: sentKey } });
	expect(JSON.parse(listener.received[0]!.body)).toEqual({ token: forged });
	expect(JSON.stringify(listener.received)).not.toContain(OTHER_VALUE);
	expect(JSON.stringify(response.body)).not.toContain(OTHER_VALUE);
});
