import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { logSpy, loadState } = vi.hoisted(() => ({
	logSpy: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), trace: vi.fn(), debug: vi.fn(), log: vi.fn() },
	loadState: {
		rows: [] as Array<Record<string, unknown>>,
		flows: [] as Array<Record<string, unknown>>,
	},
}));

vi.mock('./logger.js', () => ({ default: logSpy }));

vi.mock('./database/index.js', () => ({
	default: () => ({ select: () => ({ from: () => Promise.resolve(loadState.rows) }) }),
}));

vi.mock('./services/flows.js', () => ({
	FlowsService: class {
		async readByQuery() {
			return structuredClone(loadState.flows);
		}
	},
}));

vi.mock('./utils/get-schema.js', () => ({ getSchema: async () => ({ collections: {}, relations: [] }) }));

import { getFlowManager } from './flows.js';

const KEY_VALUE = 'stored-flow-secret-DO-NOT-LEAK';

// SQLite returns options as text. After the shared parser drops `__proto__`, both have the same reference.
const VALID =
	'{"url": "https://api.example.test", "headers": [{"header": "X-API-Key", "value": {"$flowSecret": "UNIT_KEY"}}]}';

const MALFORMED =
	'{"url": "https://api.example.test", "headers": [{"header": "X-API-Key", "value": {"$flowSecret": "UNIT_KEY", "__proto__": "unused"}}]}';

function storeFlow(requestColumn: string) {
	loadState.rows = [
		{ id: 'op-request', type: 'request', options: requestColumn },
		{ id: 'op-capture', type: 'capture', options: '{}' },
	];

	loadState.flows = [
		{
			id: 'secrets-flow',
			name: 'secrets-flow',
			status: 'active',
			trigger: 'operation',
			accountability: null,
			options: {},
			operation: 'op-request',
			operations: [
				{
					id: 'op-request',
					key: 'send',
					type: 'request',
					options: {},
					resolve: null,
					reject: 'op-capture',
					flow: 'secrets-flow',
				},
				{
					id: 'op-capture',
					key: 'after',
					type: 'capture',
					options: {},
					resolve: null,
					reject: null,
					flow: 'secrets-flow',
				},
			],
		},
	];
}

describe('stored flow secrets survive loading a text options column', () => {
	let send: ReturnType<typeof vi.fn>;
	let captured: unknown[];

	beforeEach(() => {
		const manager = getFlowManager() as any;
		manager.clearOperations();
		manager.isLoaded = false;
		manager.operationFlowHandlers = {};

		vi.stubEnv('CAIRNCMS_FLOW_UNIT_KEY', KEY_VALUE);

		send = vi.fn(() => null);
		captured = [];

		manager.addOperation('request', send, true);

		manager.addOperation('capture', ((_options: unknown, context: Record<string, any>) => {
			captured.push(context['data']['$last']);
			return null;
		}) as any);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	async function run() {
		await (getFlowManager() as any).operationFlowHandlers['secrets-flow']({}, { accountability: null });
	}

	it('refuses a reference whose extra member the shared parser would strip', async () => {
		storeFlow(MALFORMED);
		await (getFlowManager() as any).load();

		await run();

		expect(send).not.toHaveBeenCalled();
		expect(captured).toEqual([expect.objectContaining({ code: 'INVALID_CONFIG' })]);
	});

	it('sends a well-formed reference from a text column', async () => {
		storeFlow(VALID);
		await (getFlowManager() as any).load();

		await run();

		expect(send).toHaveBeenCalledOnce();
		expect(send.mock.calls[0]![0]).toMatchObject({ headers: [{ header: 'X-API-Key', value: KEY_VALUE }] });
		expect(captured).toEqual([]);
	});
});
