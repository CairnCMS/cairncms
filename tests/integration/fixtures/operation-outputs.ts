import { CORE_OPERATIONS, type OperationValue } from '@cairncms/constants';
import type { Fixtures } from '@vitest/runner';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from 'vitest';
import type { Api } from './environment';
import type { RunView } from './flow-outcomes';
import { defineFlows, type FlowDefinition, type FlowFixture } from './flows';
import outputsJson from './flows/operation-outputs.json';
import { capturePrerequisite, requirePrerequisite, type Prerequisite } from './prerequisite';
import request from './request';

export type Listener = {
	origin: string;
	readonly requests: number;
};

export function outputFlow(name: string, stepOptions: Record<string, unknown> = {}): FlowDefinition {
	const flow = defineFlows('operation-outputs.json', outputsJson).find((definition) => definition.name === name);
	if (!flow) throw new Error(`No flow definition named ${name}`);
	const step = flow.operations[0]!;
	step.options = { ...step.options, ...stepOptions };
	return flow;
}

export async function triggerRun(
	api: Api,
	flows: FlowFixture,
	flow: FlowDefinition,
	body: Record<string, unknown> = {}
): Promise<RunView> {
	const before = (await flows.runs(flow.id)).length;
	await request(api.url).post(`/flows/trigger/${flow.id}`).send(body);
	const runs = await flows.runs(flow.id);
	expect(runs).toHaveLength(before + 1);
	return runs.at(-1)!;
}

const KEY: OperationValue = {
	kind: 'oneOf',
	options: [
		{ kind: 'value', type: 'string' },
		{ kind: 'value', type: 'number' },
	],
};

/** `inputs` are as the handler decodes them: keys as the resolved list, and JSON text parsed. */
export function outputMismatches(
	type: string,
	path: 'success' | 'failure',
	value: unknown,
	inputs: Record<string, unknown> = {}
): string[] {
	const entry = CORE_OPERATIONS.find((candidate) => candidate.id === type);
	if (!entry) throw new Error(`No core operation metadata describes ${type}`);

	const shape = entry.output[path];
	if (!shape) return [`${type} declares no ${path} output`];

	const keys = entry.targets ? inputs[entry.targets.keys] : undefined;
	const singleKey = Array.isArray(keys) && keys.length === 1;
	const mismatches: string[] = [];
	check(value, shape, '$', { inputs, singleKey }, mismatches);
	return mismatches;
}

type Context = { inputs: Record<string, unknown>; singleKey: boolean };

function check(value: unknown, shape: OperationValue, at: string, context: Context, out: string[]): void {
	const fail = (expected: string) => {
		out.push(`${at}: expected ${expected}, got ${JSON.stringify(value)}`);
	};

	switch (shape.kind) {
		case 'none':
			if (value !== null && value !== undefined) fail('no value');
			return;

		case 'keys':
			return check(value, selection(shape, KEY, context), at, context, out);

		case 'records':
			return check(value, selection(shape, { kind: 'object' }, context), at, context, out);

		case 'object': {
			if (!isRecord(value)) return fail('an object');
			if (!shape.properties) return;

			for (const name of Object.keys(value)) {
				if (!Object.hasOwn(shape.properties, name)) out.push(`${at}.${name}: is not declared`);
			}

			for (const [name, property] of Object.entries(shape.properties)) {
				if (Object.hasOwn(value, name)) check(value[name], property, `${at}.${name}`, context, out);
				else if (!shape.optionalProperties) out.push(`${at}.${name}: is missing`);
			}

			return;
		}

		case 'list':
			if (!Array.isArray(value)) return fail('a list');
			value.forEach((item, index) => check(item, shape.items, `${at}[${index}]`, context, out));
			return;

		case 'oneOf': {
			const attempts = shape.options.map((option) => {
				const attempt: string[] = [];
				check(value, option, at, context, attempt);
				return attempt;
			});

			if (attempts.every((attempt) => attempt.length > 0)) {
				out.push(`${at}: matches none of its declared shapes (${attempts.map((a) => a.join('; ')).join(' | ')})`);
			}

			return;
		}

		case 'value':
			if (typeof value !== shape.type) fail(`a ${shape.type}`);
			return;

		case 'dynamic': {
			const source = shape.perItemOf ? context.inputs[shape.perItemOf] : undefined;

			if (Array.isArray(source) && (!Array.isArray(value) || value.length !== source.length)) {
				fail(`a list of ${source.length}`);
			}

			return;
		}

		default:
			throw new Error(`${at}: ${shape.kind} is not an output shape`);
	}
}

function selection(
	shape: Extract<OperationValue, { kind: 'keys' | 'records' }>,
	item: OperationValue,
	context: Context
): OperationValue {
	if (shape.noneWithout && !context.inputs[shape.noneWithout]) return { kind: 'none' };
	const one = shape.cardinality === 'one' || (shape.cardinality === 'one-for-single-key' && context.singleKey);
	return one ? item : { kind: 'list', items: item };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function withListener(ready: (listener: Listener) => Promise<void>): Promise<void> {
	let requests = 0;

	const server = http.createServer((req, res) => {
		requests++;
		const missing = req.url === '/missing';
		res.writeHead(missing ? 404 : 200, { 'content-type': 'application/json' });
		res.end(JSON.stringify(missing ? { error: 'missing' } : { ok: true }));
	});

	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);

			server.listen(0, '127.0.0.1', () => {
				server.removeListener('error', reject);
				resolve();
			});
		});

		await ready({
			origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
			get requests() {
				return requests;
			},
		});
	} finally {
		if (server.listening) {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
		}
	}
}

export const listenerFixtures: Fixtures<
	{ listenerState: Prerequisite<Listener>; listener: Listener },
	{ teardownFailures: unknown[] }
> = {
	listenerState: async ({ teardownFailures }, use) => {
		await capturePrerequisite(withListener, use, teardownFailures);
	},
	listener: async ({ listenerState, task, skip }, use) => {
		await use(requirePrerequisite(listenerState, 'request listener', { task, skip }));
	},
};
