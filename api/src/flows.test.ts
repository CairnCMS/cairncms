import { readdir } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { CORE_OPERATIONS, extensionOperationMetadata } from '@cairncms/constants';
import { BaseException, FailedValidationException, ForbiddenException } from '@cairncms/exceptions';
import { applyOptionsData } from '@cairncms/utils';
import { REDACT_TEXT } from './constants.js';
import { registerOperation } from './extensions/full-authority-registration.js';
import { buildRevisionData, getFlowManager, type ConfinedOperationDescriptor, type Step } from './flows.js';
import conditionOp from './operations/condition/index.js';
import logOp from './operations/log/index.js';
import execOp from './operations/exec/index.js';
import triggerOp from './operations/trigger/index.js';
import getDatabase from './database/index.js';
import { exceptionsContextExports, exceptionsContextKeys } from './__utils__/exceptions-context-fixtures.js';

const { checkAccessSpy, revisionsCreateSpy, encryptionKey, logSpy, envOverrides } = vi.hoisted(() => ({
	checkAccessSpy: vi.fn(),
	revisionsCreateSpy: vi.fn(),
	encryptionKey: { value: undefined as string | undefined },
	logSpy: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		trace: vi.fn(),
		debug: vi.fn(),
		log: vi.fn(),
	},
	envOverrides: {} as Record<string, unknown>,
}));

vi.mock('./logger.js', () => ({ default: logSpy }));

vi.mock('./env.js', async (importOriginal) => {
	const actual = (await importOriginal()) as { default: Record<string, unknown>; [key: string]: unknown };

	return {
		...actual,
		default: new Proxy(actual.default, {
			get: (target, prop) => {
				if (prop === 'SECRETS_ENCRYPTION_KEY') return encryptionKey.value;
				if (typeof prop === 'string' && prop in envOverrides) return envOverrides[prop];
				return target[prop as string];
			},
			has: (target, prop) => (typeof prop === 'string' && prop in envOverrides) || prop in target,
		}),
	};
});

vi.mock('./database/index.js', () => ({
	default: vi.fn(() => ({})),
}));

vi.mock('./services/authorization.js', () => {
	const AuthorizationService = vi.fn();
	AuthorizationService.prototype.checkAccess = checkAccessSpy;
	return { AuthorizationService };
});

vi.mock('./services/activity.js', () => {
	const ActivityService = vi.fn();
	ActivityService.prototype.createOne = vi.fn().mockResolvedValue('test-activity-id');
	return { ActivityService };
});

vi.mock('./services/revisions.js', () => {
	const RevisionsService = vi.fn();
	RevisionsService.prototype.createOne = revisionsCreateSpy;
	return { RevisionsService };
});

vi.mock('@cairncms/utils', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@cairncms/utils')>();
	return { ...actual, applyOptionsData: vi.fn(actual.applyOptionsData) };
});

const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.HEADER_PAYLOAD_LONG_ENOUGH_TO_BE_REAL_TOKEN';

function makeKeyedData(triggerOverrides: Record<string, unknown>): Record<string, unknown> {
	const trigger = {
		path: '/flows/trigger/abc',
		method: 'POST',
		headers: {},
		query: {},
		body: {},
		...triggerOverrides,
	};

	return {
		$trigger: trigger,
		$last: trigger,
		$accountability: null,
		$env: {},
	};
}

describe('buildRevisionData', () => {
	test('redacts Authorization header in $trigger.headers and preserves other trigger fields', () => {
		const keyedData = makeKeyedData({ headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/json' } });
		const result = buildRevisionData([], keyedData);
		const trigger = (result.data as any).$trigger;

		expect(trigger.headers.authorization).toBe(REDACT_TEXT);
		expect(trigger.headers.accept).toBe('application/json');
		expect(trigger.method).toBe('POST');
		expect(trigger.path).toBe('/flows/trigger/abc');
	});

	test('redacts refresh-token cookie in $trigger.headers and preserves other trigger fields', () => {
		const keyedData = makeKeyedData({
			headers: { cookie: `cairncms_refresh_token=${TOKEN}; other=value` },
		});

		const result = buildRevisionData([], keyedData);
		const trigger = (result.data as any).$trigger;

		expect(trigger.headers.cookie).toBe(REDACT_TEXT);
		expect(trigger.method).toBe('POST');
		expect(trigger.path).toBe('/flows/trigger/abc');
	});

	test('redacts access_token in $trigger.query', () => {
		const keyedData = makeKeyedData({ query: { access_token: TOKEN, page: '1' } });
		const result = buildRevisionData([], keyedData);
		const trigger = (result.data as any).$trigger;

		expect(trigger.query.access_token).toBe(REDACT_TEXT);
		expect(trigger.query.page).toBe('1');
		expect(trigger.method).toBe('POST');
	});

	test('redacts refresh_token in $trigger.query', () => {
		const keyedData = makeKeyedData({ query: { refresh_token: TOKEN, page: '1' } });
		const result = buildRevisionData([], keyedData);
		const trigger = (result.data as any).$trigger;

		expect(trigger.query.refresh_token).toBe(REDACT_TEXT);
		expect(trigger.query.page).toBe('1');
	});

	test('redacts access_token in $trigger.body', () => {
		const keyedData = makeKeyedData({ body: { access_token: TOKEN, action: 'sync' } });
		const result = buildRevisionData([], keyedData);
		const trigger = (result.data as any).$trigger;

		expect(trigger.body.access_token).toBe(REDACT_TEXT);
		expect(trigger.body.action).toBe('sync');
		expect(trigger.method).toBe('POST');
	});

	test('redacts refresh_token in $trigger.body', () => {
		const keyedData = makeKeyedData({ body: { refresh_token: TOKEN, action: 'sync' } });
		const result = buildRevisionData([], keyedData);
		const trigger = (result.data as any).$trigger;

		expect(trigger.body.refresh_token).toBe(REDACT_TEXT);
		expect(trigger.body.action).toBe('sync');
	});

	test('redacts password in $trigger.body and the same value interpolated into a step option', () => {
		const PASSWORD = 'webhook-supplied-password-1234567890';
		const keyedData = makeKeyedData({ body: { password: PASSWORD, action: 'sync' } });

		const steps: Step[] = [
			{
				operation: 'op-1',
				key: 'log-pw',
				status: 'resolve',
				options: { message: `Received password: ${PASSWORD}`, target: 'audit@example.com' },
			},
		];

		const result = buildRevisionData(steps, keyedData);
		const trigger = (result.data as any).$trigger;
		const step = result.steps[0] as Step;

		expect(trigger.body.password).toBe(REDACT_TEXT);
		expect(trigger.body.action).toBe('sync');
		expect(step.options).not.toBeNull();
		expect((step.options as Record<string, unknown>)['message']).not.toContain(PASSWORD);
		expect((step.options as Record<string, unknown>)['target']).toBe('audit@example.com');
	});

	test('redacts token value carried into a step option by template interpolation', () => {
		const keyedData = makeKeyedData({ body: { access_token: TOKEN } });

		const steps: Step[] = [
			{
				operation: 'op-1',
				key: 'send-notification',
				status: 'resolve',
				options: {
					message: TOKEN,
					target: 'user@example.com',
				},
			},
		];

		const result = buildRevisionData(steps, keyedData);
		const step = result.steps[0] as Step;

		expect(step.options).not.toBeNull();
		expect((step.options as Record<string, unknown>)['message']).toBe(REDACT_TEXT);
		expect((step.options as Record<string, unknown>)['target']).toBe('user@example.com');
		expect(step.operation).toBe('op-1');
		expect(step.key).toBe('send-notification');
		expect(step.status).toBe('resolve');
	});

	test('redacts a token produced by a prior step output and interpolated into a later step option', () => {
		const STEP_TOKEN = 'sk_live_step_output_token_value';
		const keyedData = makeKeyedData({});
		keyedData['fetch-token'] = { data: { access_token: STEP_TOKEN } };

		const steps: Step[] = [
			{
				operation: 'op-1',
				key: 'fetch-token',
				status: 'resolve',
				options: { url: 'https://internal/token' },
			},
			{
				operation: 'op-2',
				key: 'send-notification',
				status: 'resolve',
				options: {
					url: `https://hook.example.com/?key=${STEP_TOKEN}`,
					method: 'POST',
				},
			},
		];

		const result = buildRevisionData(steps, keyedData);
		const stepB = result.steps[1] as Step;

		expect(stepB.options).not.toBeNull();
		expect((stepB.options as Record<string, unknown>)['url']).toBe(`https://hook.example.com/?key=${REDACT_TEXT}`);
		expect((stepB.options as Record<string, unknown>)['method']).toBe('POST');
	});

	test('redacts a credential produced by a prior step output and interpolated into a later step message', () => {
		const STEP_CRED = 'super-secret-credential-value-1234';
		const keyedData = makeKeyedData({});
		keyedData['authenticate'] = { credentials: { password: STEP_CRED } };

		const steps: Step[] = [
			{
				operation: 'op-1',
				key: 'authenticate',
				status: 'resolve',
				options: { username: 'service-account' },
			},
			{
				operation: 'op-2',
				key: 'log-message',
				status: 'resolve',
				options: {
					message: `Authenticated with ${STEP_CRED}`,
					target: 'audit@example.com',
				},
			},
		];

		const result = buildRevisionData(steps, keyedData);
		const stepB = result.steps[1] as Step;

		expect(stepB.options).not.toBeNull();
		expect((stepB.options as Record<string, unknown>)['message']).toBe(`Authenticated with ${REDACT_TEXT}`);
		expect((stepB.options as Record<string, unknown>)['target']).toBe('audit@example.com');
	});

	test('preserves non-sensitive-keyed step output values', () => {
		const PROSE = 'an innocuous descriptive prose string';
		const keyedData = makeKeyedData({});
		keyedData['fetch-content'] = { data: { description: PROSE } };

		const steps: Step[] = [
			{
				operation: 'op-1',
				key: 'fetch-content',
				status: 'resolve',
				options: { url: 'https://internal/content' },
			},
			{
				operation: 'op-2',
				key: 'forward',
				status: 'resolve',
				options: { message: `Fetched: ${PROSE}` },
			},
		];

		const result = buildRevisionData(steps, keyedData);
		const stepB = result.steps[1] as Step;

		expect((stepB.options as Record<string, unknown>)['message']).toContain(PROSE);
	});

	test('redacts a confined operation reference value, its minted handle, and the reference key', () => {
		const secret = 'sk_live_confined_reference_secret_value';
		const handle = 'cairn-secret-ref-abc123';

		// The guest receives an opaque handle, while redaction also needs the resolved secret.
		const keyedData = makeKeyedData({});
		keyedData['secret-op'] = { echoedHandle: handle, marker: 'ran' };

		const steps: Step[] = [
			{ operation: 'op-1', key: 'secret-op', status: 'resolve', options: { apiKey: secret, note: 'plain' } },
		];

		const result = buildRevisionData(steps, keyedData, [secret, handle], new Set(['apiKey']));
		const serialized = JSON.stringify(result);

		expect(serialized).not.toContain(secret);
		expect(serialized).not.toContain(handle);

		const step = result.steps[0] as Step;
		expect((step.options as Record<string, unknown>)['apiKey']).toBe(REDACT_TEXT);
		expect((step.options as Record<string, unknown>)['note']).toBe('plain');
	});

	test('redacts an allowlisted $env value carried into a step option', () => {
		const envSecret = 'sk_live_env_secret_value_1234';
		const keyedData = makeKeyedData({});
		keyedData['$env'] = { STRIPE_KEY: envSecret };

		const steps: Step[] = [
			{ operation: 'op-1', key: 'call', status: 'resolve', options: { message: `charge with ${envSecret}` } },
		];

		const result = buildRevisionData(steps, keyedData);
		const serialized = JSON.stringify(result);

		expect(serialized).not.toContain(envSecret);
		expect((result.data as any).$env.STRIPE_KEY).toBe(REDACT_TEXT);
	});

	test('redacts an allowlisted $env value but preserves an unrelated arbitrary value', () => {
		const envSecret = 'sk_live_env_secret_value_1234';
		const ordinary = 'ordinary-non-secret-value-5678';
		const keyedData = makeKeyedData({});
		keyedData['$env'] = { STRIPE_KEY: envSecret };
		keyedData['fetch'] = { note: ordinary };

		const steps: Step[] = [
			{ operation: 'op-1', key: 'render', status: 'resolve', options: { message: `${envSecret} and ${ordinary}` } },
		];

		const serialized = JSON.stringify(buildRevisionData(steps, keyedData));

		expect(serialized).not.toContain(envSecret);
		expect(serialized).toContain(ordinary);
	});

	test('redacts a short allowlisted $env value rather than leaving it in cleartext', () => {
		const shortSecret = 'pin-8842';
		const keyedData = makeKeyedData({});
		keyedData['$env'] = { PIN: shortSecret };

		const steps: Step[] = [
			{ operation: 'op-1', key: 'render', status: 'resolve', options: { message: `code ${shortSecret} sent` } },
		];

		expect(JSON.stringify(buildRevisionData(steps, keyedData))).not.toContain(shortSecret);
	});

	test('redacts an allowlisted $env value the env parser coerced to a number', () => {
		const keyedData = makeKeyedData({});
		keyedData['$env'] = { PIN: 123456 };

		const steps: Step[] = [
			{ operation: 'op-1', key: 'render', status: 'resolve', options: { message: 'code 123456 sent' } },
		];

		const result = buildRevisionData(steps, keyedData);

		expect(JSON.stringify(result)).not.toContain('123456');
		expect((result.data as any).$env.PIN).toBe(REDACT_TEXT);
	});

	test('redacts a nested leaf of a json-typed allowlisted $env value', () => {
		const nestedSecret = 'nested_env_secret_value_1234';
		const keyedData = makeKeyedData({});
		keyedData['$env'] = { SERVICE_CONFIG: { private_key: nestedSecret, region: 'us-east-1' } };

		const steps: Step[] = [
			{
				operation: 'op-1',
				key: 'render',
				status: 'resolve',
				options: { message: `authenticating with ${nestedSecret}` },
			},
		];

		const serialized = JSON.stringify(buildRevisionData(steps, keyedData));

		expect(serialized).not.toContain(nestedSecret);
		expect((JSON.parse(serialized).data.$env.SERVICE_CONFIG as any).private_key).toBe(REDACT_TEXT);
	});

	test('handles a cyclic allowlisted $env value without looping', () => {
		const keyedData = makeKeyedData({});
		const cyclic: Record<string, unknown> = { name: 'config' };
		cyclic['self'] = cyclic;
		keyedData['$env'] = { CFG: cyclic };

		const steps: Step[] = [{ operation: 'op-1', key: 'render', status: 'resolve', options: { message: 'ok' } }];

		expect(() => buildRevisionData(steps, keyedData)).not.toThrow();
	});

	test('does not collect the bytes of a non-plain allowlisted $env value', () => {
		const keyedData = makeKeyedData({});
		keyedData['$env'] = { BIN: Buffer.from([104, 105]) };

		const steps: Step[] = [
			{ operation: 'op-1', key: 'render', status: 'resolve', options: { message: 'count 104 items', code: 105 } },
		];

		const result = buildRevisionData(steps, keyedData);

		expect(JSON.stringify(result)).toContain('count 104 items');
		expect((result.steps[0] as any).options.code).toBe(105);
	});
});

describe('hasBuiltinOperation', () => {
	afterEach(() => {
		getFlowManager().clearOperations();
	});

	test('is true only for an operation registered as trusted', () => {
		const manager = getFlowManager();
		manager.addOperation('builtin-op', () => null, true);
		manager.addOperation('extension-op', () => null);

		expect(manager.hasBuiltinOperation('builtin-op')).toBe(true);
		expect(manager.hasBuiltinOperation('extension-op')).toBe(false);
		expect(manager.hasBuiltinOperation('missing-op')).toBe(false);
	});
});

describe('operation metadata', () => {
	const coreEntry = (id: string) => CORE_OPERATIONS.find((entry) => entry.id === id);

	const confined = (referenceKeys: string[] = []): ConfinedOperationDescriptor => ({
		referenceKeys,
		run: async () => ({ outcome: { ok: true, value: null }, redactionValues: [] }),
	});

	afterEach(() => {
		getFlowManager().clearOperations();
		getFlowManager().clearConfinedOperations();
	});

	test('describes a built-in operation with its core entry', () => {
		const manager = getFlowManager();
		manager.addOperation('log', logOp.handler as any, true);

		expect(manager.getOperationMetadata('log')).toEqual(coreEntry('log'));
	});

	test('leaves later lookups unchanged when a caller edits a returned description', () => {
		const manager = getFlowManager();
		manager.addOperation('item-read', (() => null) as any, true);
		manager.addOperation('item-create', (() => null) as any, true);

		const expectedRead = structuredClone(coreEntry('item-read'));
		const expectedCreate = structuredClone(coreEntry('item-create'));
		const read = manager.getOperationMetadata('item-read')!;

		if (read.inputs === 'undeclared') throw new Error('Read Data declares its inputs');
		const readPermissions = read.inputs.find(({ field }) => field === 'permissions')!;

		readPermissions.default = '$full';
		read.test = 'substitute';

		expect(manager.getOperationMetadata('item-read')).toEqual(expectedRead);
		expect(manager.getOperationMetadata('item-create')).toEqual(expectedCreate);
	});

	test('keeps the core entry after an extension is refused for claiming a built-in ID', () => {
		const manager = getFlowManager();
		manager.addOperation('log', logOp.handler as any, true);

		const refusal = registerOperation({ id: 'log', handler: () => null }, 'cairncms-extension-claim', {} as any);

		expect(refusal).toMatchObject({ code: 'OPERATION_RESERVED' });
		expect(manager.getOperationMetadata('log')).toEqual(coreEntry('log'));
	});

	test('reports a built-in without a description as core, claiming nothing', () => {
		const manager = getFlowManager();
		manager.addOperation('undescribed-builtin', (() => null) as any, true);

		expect(manager.getOperationMetadata('undescribed-builtin')).toEqual({
			...extensionOperationMetadata('undescribed-builtin'),
			source: 'core',
		});
	});

	test("describes a full-authority extension's own operation with the fallback", () => {
		const manager = getFlowManager();
		manager.addOperation('acme-notify', () => null);

		expect(manager.getOperationMetadata('acme-notify')).toEqual(extensionOperationMetadata('acme-notify'));
	});

	test('describes a confined operation with the fallback and its secret option keys', () => {
		const manager = getFlowManager();
		manager.addConfinedOperation('acme-sync', confined(['api_key']));

		expect(manager.getOperationMetadata('acme-sync')).toEqual(extensionOperationMetadata('acme-sync', ['api_key']));
	});

	test('describes nothing for an ID the runner refuses as ambiguous, or for an unknown ID', () => {
		const manager = getFlowManager();
		manager.addOperation('shared-op', () => null);
		manager.addConfinedOperation('shared-op', confined());
		manager.addConfinedOperation('twin-op', confined());
		manager.addConfinedOperation('twin-op', confined());

		expect(manager.getOperationMetadata('shared-op')).toBeUndefined();
		expect(manager.getOperationMetadata('twin-op')).toBeUndefined();
		expect(manager.getOperationMetadata('missing-op')).toBeUndefined();
		expect(manager.listOperationMetadata()).toEqual([]);
	});

	test('lists every resolvable operation in ID order', () => {
		const manager = getFlowManager();
		manager.addOperation('log', logOp.handler as any, true);
		manager.addOperation('acme-notify', () => null);
		manager.addConfinedOperation('acme-sync', confined());

		expect(manager.listOperationMetadata().map(({ id, source }) => [id, source])).toEqual([
			['acme-notify', 'extension'],
			['acme-sync', 'extension'],
			['log', 'core'],
		]);
	});

	test('has a core entry for the exported ID of every built-in operation', async () => {
		const directories = (await readdir(new URL('./operations', import.meta.url), { withFileTypes: true }))
			.filter((entry) => entry.isDirectory())
			.map(({ name }) => name);

		const exportedIds = await Promise.all(
			directories.map(async (name) => {
				const specifier = new URL(`./operations/${name}/index.js`, import.meta.url).href;
				const module: { default: { id: string } } = await import(/* @vite-ignore */ specifier);
				return module.default.id;
			})
		);

		expect(CORE_OPERATIONS.map(({ id }) => id).sort()).toEqual(exportedIds.sort());
	});
});

describe('executeFlow — webhook trigger with failing condition does not leak context into response', () => {
	test('the value returned from executeFlow when a condition fails contains no $accountability or $trigger.headers markers', async () => {
		const manager = getFlowManager();
		manager.addOperation('condition', conditionOp.handler as any);

		const flow = {
			id: 'test-flow',
			name: 'test-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'check',
				type: 'condition',
				options: { filter: { must_pass: { _eq: 'expected' } } },
				resolve: null,
				reject: null,
			},
		};

		const data = {
			path: '/flows/trigger/test',
			method: 'POST',
			headers: { authorization: 'Bearer TOKEN_MARKER_CCC_DO_NOT_LEAK' },
			query: {},
			body: { must_pass: 'actual' },
		};

		const context = {
			accountability: { user: 'USER_MARKER_BBB_DO_NOT_LEAK', role: 'role-id', admin: true, app: true, ip: '127.0.0.1' },
			database: {} as any,
			schema: { collections: {}, relations: [] } as any,
		};

		const result = await (manager as any).executeFlow(flow, data, context);
		const blob = JSON.stringify(result);

		expect(blob).not.toContain('TOKEN_MARKER_CCC_DO_NOT_LEAK');
		expect(blob).not.toContain('USER_MARKER_BBB_DO_NOT_LEAK');
	});
});

describe('executeFlow — confined operation reference redaction reaches the revision sink', () => {
	beforeEach(() => {
		revisionsCreateSpy.mockReset();
		getFlowManager().clearConfinedOperations();
	});

	test('the persisted revision carries neither the secret, the handle, nor a nested sensitive value under the reference key', async () => {
		const rawSecret = 'sk_live_confined_flow_secret_value';
		const handle = 'cairn-secret-ref-xyz789';

		const manager = getFlowManager();

		// Match the runner's outcome/redaction split without executing a guest.
		manager.addConfinedOperation('confined-secret-op', {
			referenceKeys: ['apiKey'],
			run: async () => ({
				outcome: { ok: true, value: { echoedHandle: handle } },
				redactionValues: [rawSecret, handle],
			}),
		});

		const flow = {
			id: 'secret-flow',
			name: 'secret-flow',
			status: 'active',
			trigger: 'webhook',
			// Revisions are written only with full accountability.
			accountability: 'all',
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'run-secret',
				type: 'confined-secret-op',
				options: { apiKey: rawSecret, note: 'plain', audit: { token: rawSecret } },
				resolve: null,
				reject: null,
			},
		};

		const context = {
			accountability: { user: 'u-1', role: 'r-1', admin: true, ip: '127.0.0.1' },
			database: {} as any,
			schema: { collections: {}, relations: [] } as any,
		};

		await (manager as any).executeFlow(flow, { x: 1 }, context);

		expect(revisionsCreateSpy).toHaveBeenCalledTimes(1);

		const revision = revisionsCreateSpy.mock.calls[0]![0] as { data: { steps: Step[]; data: Record<string, unknown> } };
		const serialized = JSON.stringify(revision.data);

		expect(serialized).not.toContain(rawSecret);
		expect(serialized).not.toContain(handle);

		const step = revision.data.steps[0] as Step;

		expect((step.options as Record<string, unknown>)['apiKey']).toBe(REDACT_TEXT);

		expect((step.options as Record<string, any>)['audit']['token']).toBe(REDACT_TEXT);

		expect((step.options as Record<string, unknown>)['note']).toBe('plain');
	});
});

describe('executeFlow — a confined step logs through its run redactor', () => {
	afterEach(() => {
		getFlowManager().clearOperations();
		getFlowManager().clearConfinedOperations();
		vi.unstubAllEnvs();
	});

	test("hands a confined step a redactor built from the run's flow secrets and sensitive keys", async () => {
		const flowSecret = 'confined-log-flow-secret';
		vi.stubEnv('CAIRNCMS_FLOW_UNIT_KEY', flowSecret);

		let redactLog: ((value: unknown) => unknown) | undefined;
		const manager = getFlowManager();

		manager.addOperation('request', async () => ({ status: 200, data: { note: 'sent' } }), true);

		manager.addConfinedOperation('confined-logger', {
			referenceKeys: [],
			run: async (params) => {
				redactLog = params.redactLog;
				return { outcome: { ok: true, value: null }, redactionValues: [] };
			},
		});

		const flow = {
			id: 'confined-log-flow',
			name: 'confined-log-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-request',
				key: 'send',
				type: 'request',
				options: {
					url: 'https://api.example.test',
					headers: [{ header: 'X-API-Key', value: { $flowSecret: 'UNIT_KEY' } }],
				},
				resolve: { id: 'op-confined', key: 'log', type: 'confined-logger', options: {}, resolve: null, reject: null },
				reject: null,
			},
		};

		await (manager as any).executeFlow(
			flow,
			{},
			{
				accountability: null,
				database: {} as any,
				schema: { collections: {}, relations: [] } as any,
			}
		);

		expect(redactLog).toBeTypeOf('function');

		expect(redactLog!({ message: `saw ${flowSecret}`, meta: { password: 'plain-password' } })).toEqual({
			message: `saw ${REDACT_TEXT}`,
			meta: { password: REDACT_TEXT },
		});
	});
});

describe('executeFlow — confined operation envelopes decrypt before interpolation', () => {
	beforeEach(() => {
		encryptionKey.value = Buffer.alloc(32, 5).toString('base64');
		getFlowManager().clearConfinedOperations();
	});

	async function runWithStoredOption(storedValue: unknown): Promise<Record<string, unknown>> {
		const manager = getFlowManager();
		let received: Record<string, unknown> = {};

		manager.addConfinedOperation('envelope-op', {
			referenceKeys: ['apiKey'],
			run: async ({ options }: { options: Record<string, unknown> }) => {
				received = options;
				return { outcome: { ok: true, value: null }, redactionValues: [] };
			},
		} as any);

		const flow = {
			id: 'envelope-flow',
			name: 'envelope-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-env-1',
				key: 'run-envelope',
				type: 'envelope-op',
				options: { apiKey: storedValue, note: 'plain' },
				resolve: null,
				reject: null,
			},
		};

		const context = {
			accountability: null,
			database: {} as any,
			schema: { collections: {}, relations: [] } as any,
		};

		await (getFlowManager() as any).executeFlow(flow, { suffix: 'A1' }, context);

		return received;
	}

	test('a stored envelope decrypts and its templated cleartext interpolates before the handler', async () => {
		const { encryptSecret } = await import('./utils/encrypt-secret.js');
		const envelope = await encryptSecret('sk_live_{{$trigger.suffix}}');

		const received = await runWithStoredOption(envelope);

		expect(received['apiKey']).toBe('sk_live_A1');
		expect(received['note']).toBe('plain');
	});

	test('a tampered envelope never resolves to plaintext', async () => {
		const { encryptSecret, hasSecretMarker } = await import('./utils/encrypt-secret.js');
		const envelope: any = await encryptSecret('sk_live_secret');
		const tampered = { ...envelope, ct: Buffer.from('tampered').toString('base64') };

		const received = await runWithStoredOption(tampered);

		expect(hasSecretMarker(received['apiKey'])).toBe(true);
		expect(JSON.stringify(received)).not.toContain('sk_live_secret');
	});

	test('a plaintext value under a declared key never reaches the handler as a usable string', async () => {
		const received = await runWithStoredOption('sk_live_plaintext_at_rest');

		expect(typeof received['apiKey']).not.toBe('string');
		expect(JSON.stringify(received)).not.toContain('sk_live_plaintext_at_rest');
	});
});

describe('manual flow authorization', () => {
	const FLOW_ID = 'manual-flow-id';
	const TARGET_COLLECTION = 'articles';
	const TARGET_KEYS = ['article-1', 'article-2'];

	function buildFlow(overrides: { options?: Record<string, unknown> } = {}): any {
		return {
			id: FLOW_ID,
			name: 'Manual Flow',
			status: 'active',
			trigger: 'manual',
			accountability: null,
			options: { collections: [TARGET_COLLECTION], ...(overrides.options ?? {}) },
			operation: { id: 'op-1', key: 'log', type: 'log', options: {}, resolve: null, reject: null },
		};
	}

	function buildData(
		bodyOverrides: Record<string, unknown> = { collection: TARGET_COLLECTION, keys: TARGET_KEYS }
	): any {
		return {
			path: `/flows/trigger/${FLOW_ID}`,
			method: 'POST',
			headers: {},
			query: {},
			body: bodyOverrides,
		};
	}

	function buildContext(accountability: Record<string, unknown> | null): any {
		return { accountability, schema: { collections: {}, relations: [] } as any };
	}

	const anonAccountability = {
		user: null,
		role: null,
		admin: false,
		app: false,
		ip: '127.0.0.1',
		permissions: [] as any[],
	};

	const adminAccountability = {
		user: 'admin-uuid',
		role: 'role-uuid',
		admin: true,
		app: true,
		ip: '127.0.0.1',
		permissions: [] as any[],
	};

	const nonAdminWithItemRead = {
		user: 'user-uuid',
		role: 'role-uuid',
		admin: false,
		app: true,
		ip: '127.0.0.1',
		permissions: [{ collection: TARGET_COLLECTION, action: 'read', fields: ['*'] } as any],
	};

	let manager: any;
	let executeFlowSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		manager = getFlowManager();
		executeFlowSpy = vi.spyOn(manager, 'executeFlow').mockResolvedValue('executed' as any);
		checkAccessSpy.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('unauthorized triggers are rejected', () => {
		it('rejects anonymous caller (accountability.user is null)', async () => {
			await expect(
				manager._runManualFlow(buildFlow(), buildData(), buildContext(anonAccountability))
			).rejects.toBeInstanceOf(ForbiddenException);

			expect(executeFlowSpy).not.toHaveBeenCalled();
		});

		it('rejects when checkAccess on target items fails (keys path)', async () => {
			checkAccessSpy.mockImplementation(async (_action: any, collection: any) => {
				if (collection === TARGET_COLLECTION) throw new ForbiddenException();
			});

			await expect(
				manager._runManualFlow(buildFlow(), buildData(), buildContext(nonAdminWithItemRead))
			).rejects.toBeInstanceOf(ForbiddenException);

			expect(executeFlowSpy).not.toHaveBeenCalled();
		});

		it('rejects collection-mode trigger when caller lacks collection read', async () => {
			const flow = buildFlow({ options: { collections: [TARGET_COLLECTION], requireSelection: false } });
			const data = buildData({ collection: TARGET_COLLECTION });

			const nonAdminNoCollectionRead = {
				user: 'user-uuid',
				role: 'role-uuid',
				admin: false,
				app: true,
				ip: '127.0.0.1',
				permissions: [] as any[],
			};

			await expect(manager._runManualFlow(flow, data, buildContext(nonAdminNoCollectionRead))).rejects.toBeInstanceOf(
				ForbiddenException
			);

			expect(executeFlowSpy).not.toHaveBeenCalled();
		});

		it('rejects when keys is absent and requireSelection is not false', async () => {
			const flow = buildFlow();
			const data = buildData({ collection: TARGET_COLLECTION });

			await expect(manager._runManualFlow(flow, data, buildContext(adminAccountability))).rejects.toBeInstanceOf(
				ForbiddenException
			);

			expect(executeFlowSpy).not.toHaveBeenCalled();
		});
	});

	describe('authorized triggers execute', () => {
		it('admin caller with keys executes the flow', async () => {
			await manager._runManualFlow(buildFlow(), buildData(), buildContext(adminAccountability));
			expect(executeFlowSpy).toHaveBeenCalledTimes(1);
		});

		it('admin caller with no keys and requireSelection: false executes the flow', async () => {
			const flow = buildFlow({ options: { collections: [TARGET_COLLECTION], requireSelection: false } });
			const data = buildData({ collection: TARGET_COLLECTION });

			await manager._runManualFlow(flow, data, buildContext(adminAccountability));
			expect(executeFlowSpy).toHaveBeenCalledTimes(1);
		});

		it('triggers without directus_flows.read when caller has target-item read', async () => {
			await manager._runManualFlow(buildFlow(), buildData(), buildContext(nonAdminWithItemRead));

			expect(executeFlowSpy).toHaveBeenCalledTimes(1);
			expect(checkAccessSpy).toHaveBeenCalledWith('read', TARGET_COLLECTION, TARGET_KEYS);
			expect(checkAccessSpy).not.toHaveBeenCalledWith('read', 'directus_flows', expect.anything());
		});

		it('non-admin with collection-level read executes collection-mode flow (no keys + requireSelection: false)', async () => {
			const flow = buildFlow({ options: { collections: [TARGET_COLLECTION], requireSelection: false } });
			const data = buildData({ collection: TARGET_COLLECTION });

			await manager._runManualFlow(flow, data, buildContext(nonAdminWithItemRead));
			expect(executeFlowSpy).toHaveBeenCalledTimes(1);
		});

		it('rejects collections outside the flow allowlist', async () => {
			const flow = buildFlow({ options: { collections: ['other-collection'] } });

			await expect(manager._runManualFlow(flow, buildData(), buildContext(adminAccountability))).rejects.toBeInstanceOf(
				ForbiddenException
			);

			expect(executeFlowSpy).not.toHaveBeenCalled();
			expect(checkAccessSpy).not.toHaveBeenCalled();
		});
	});
});

describe('flow operation errors expose a curated reject payload', () => {
	const triggerData = { path: '/flows/trigger/err', method: 'POST', headers: {}, query: {}, body: {} };
	const context = { accountability: null, database: {} as any, schema: { collections: {}, relations: [] } as any };

	function throwingFlow(type: string): any {
		return {
			id: 'flow-err',
			name: 'flow-err',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: { id: 'op-1', key: 'fail', type, options: {}, resolve: null, reject: null },
		};
	}

	it('exposes message only when an operation throws a plain Error', async () => {
		const manager = getFlowManager();

		manager.addOperation('test-plain-error', () => {
			throw new Error('operation failed');
		});

		const result = await (manager as any).executeFlow(throwingFlow('test-plain-error'), triggerData, context);

		expect(result).toEqual({ message: 'operation failed' });
	});

	it('does not carry an Error cause into the reject payload', async () => {
		const manager = getFlowManager();

		manager.addOperation('test-error-cause', () => {
			throw new Error('operation failed', { cause: 'CAUSE_MARKER_MUST_NOT_SURVIVE' });
		});

		const result = await (manager as any).executeFlow(throwingFlow('test-error-cause'), triggerData, context);

		expect(result).toEqual({ message: 'operation failed' });
	});

	it('exposes message, code, status, and extensions when an operation throws a BaseException', async () => {
		const manager = getFlowManager();

		manager.addOperation('test-base-exception', () => {
			throw new BaseException('operation failed', 418, 'TEAPOT', { detail: 'context' });
		});

		const result = await (manager as any).executeFlow(throwingFlow('test-base-exception'), triggerData, context);

		expect(result).toEqual({
			message: 'operation failed',
			code: 'TEAPOT',
			status: 418,
			extensions: { detail: 'context' },
		});
	});

	it('persists only the curated error to the revision, without stack or cause', async () => {
		const secret = 'sk_live_must_not_persist_in_revision';
		const manager = getFlowManager();

		manager.addOperation('test-revision-error', () => {
			throw new Error('boom', { cause: secret });
		});

		revisionsCreateSpy.mockClear();

		await (manager as any).executeFlow(
			{ ...throwingFlow('test-revision-error'), accountability: 'all' },
			triggerData,
			context
		);

		expect(revisionsCreateSpy).toHaveBeenCalledTimes(1);

		const revisionData = revisionsCreateSpy.mock.calls[0]![0].data;
		expect(revisionData.data.$last).toEqual({ message: 'boom' });

		const serialized = JSON.stringify(revisionData);
		expect(serialized).not.toContain(secret);
		expect(serialized).not.toContain('stack');
		expect(serialized).not.toContain('cause');
	});
});

describe('flow operation exceptions context', () => {
	const triggerData = { path: '/flows/trigger/exceptions', method: 'POST', headers: {}, query: {}, body: {} };
	const context = { accountability: null, database: {} as any, schema: { collections: {}, relations: [] } as any };

	it.each([
		['an untrusted', false],
		['a trusted', true],
	])('gives %s operation the exception classes of the API and the shared package', async (_label, trusted) => {
		const manager = getFlowManager();

		let captured: any;

		manager.addOperation(
			'test-exceptions-context',
			(_options, operationContext) => {
				captured = operationContext;
				return null;
			},
			trusted
		);

		await (manager as any).executeFlow(
			{
				id: 'flow-exceptions',
				name: 'flow-exceptions',
				status: 'active',
				trigger: 'webhook',
				accountability: null,
				options: { method: 'POST', return: '$last', async: false },
				operation: {
					id: 'op-1',
					key: 'capture',
					type: 'test-exceptions-context',
					options: {},
					resolve: null,
					reject: null,
				},
			},
			triggerData,
			context
		);

		const replaced = exceptionsContextKeys.filter((key) => captured.exceptions[key] !== exceptionsContextExports[key]);

		expect(Object.keys(captured.exceptions).sort()).toEqual(exceptionsContextKeys);
		expect(replaced).toEqual([]);
	});
});

describe('confined operation binding', () => {
	const triggerData = { path: '/x', method: 'POST', headers: {}, query: {}, body: {} };
	const context = { accountability: null, database: {} as any, schema: { collections: {}, relations: [] } as any };

	function confinedFlow(type: string, options: Record<string, unknown> = {}, accountability: unknown = null): any {
		return {
			id: 'flow-c',
			name: 'flow-c',
			status: 'active',
			trigger: 'webhook',
			accountability,
			options: { method: 'POST', return: '$last', async: false },
			operation: { id: 'op-row-9', key: 'step', type, options, resolve: null, reject: null },
		};
	}

	beforeEach(() => {
		const manager = getFlowManager();
		manager.clearOperations();
		manager.clearConfinedOperations();
	});

	it('runs a confined operation through its descriptor with $last input and resolved options', async () => {
		const manager = getFlowManager();
		let seen: { operationId: string; options: unknown; input: unknown } | undefined;

		manager.addConfinedOperation('confined-op', {
			referenceKeys: [],
			run: async (params) => {
				seen = params;
				return { outcome: { ok: true, value: { done: true } }, redactionValues: [] };
			},
		});

		const result = await (manager as any).executeFlow(
			confinedFlow('confined-op', { channel: 'general' }),
			{ last: 'x' },
			context
		);

		expect(result).toEqual({ done: true });
		expect(seen?.operationId).toBe('op-row-9');
		expect(seen?.options).toEqual({ channel: 'general' });
		expect(seen?.input).toEqual({ last: 'x' });
	});

	it('executes registered full-authority operations', async () => {
		const manager = getFlowManager();
		manager.addOperation('inherited-op', (() => ({ ran: true })) as any);

		const result = await (manager as any).executeFlow(confinedFlow('inherited-op'), triggerData, context);
		expect(result).toEqual({ ran: true });
	});

	it('rejects an ambiguous duplicate confined id without running either', async () => {
		const manager = getFlowManager();
		let runs = 0;

		const descriptor = {
			referenceKeys: [],
			run: async () => {
				runs++;
				return { outcome: { ok: true as const, value: 1 }, redactionValues: [] };
			},
		};

		manager.addConfinedOperation('dup', descriptor);
		manager.addConfinedOperation('dup', descriptor);

		const result = await (manager as any).executeFlow(confinedFlow('dup'), triggerData, context);

		expect(result).toMatchObject({ message: expect.stringContaining('could not be resolved') });
		expect(runs).toBe(0);
	});

	it('rejects a type declared by both an inherited and a confined extension', async () => {
		const manager = getFlowManager();
		let inheritedRan = false;
		let confinedRan = false;

		manager.addOperation('collide', (() => {
			inheritedRan = true;
			return {};
		}) as any);

		manager.addConfinedOperation('collide', {
			referenceKeys: [],
			run: async () => {
				confinedRan = true;
				return { outcome: { ok: true as const, value: 1 }, redactionValues: [] };
			},
		});

		const result = await (manager as any).executeFlow(confinedFlow('collide'), triggerData, context);

		expect(result).toMatchObject({ message: expect.stringContaining('could not be resolved') });
		expect(inheritedRan).toBe(false);
		expect(confinedRan).toBe(false);
	});

	it('treats a constructor-named operation type as unknown, not an object prototype member', async () => {
		const manager = getFlowManager();
		const result = await (manager as any).executeFlow(confinedFlow('constructor'), triggerData, context);
		expect(result).toBeNull();
	});

	it('redacts the configured secret, the handle, and a value nested under a camelCase declared key', async () => {
		const manager = getFlowManager();

		manager.addConfinedOperation('redact-op', {
			referenceKeys: ['apiKey', 'webhookConfig'],
			run: async () => ({
				outcome: { ok: true as const, value: { echoedHandle: 'handle-ref-abc', note: 'used sk_live_secret today' } },
				redactionValues: ['sk_live_secret', 'handle-ref-abc'],
			}),
		});

		revisionsCreateSpy.mockClear();

		await (manager as any).executeFlow(
			confinedFlow('redact-op', { apiKey: 'sk_live_secret', webhookConfig: { token: 'nested_secret' } }, 'all'),
			triggerData,
			context
		);

		const serialized = JSON.stringify(revisionsCreateSpy.mock.calls[0]![0].data);
		expect(serialized).not.toContain('sk_live_secret');
		expect(serialized).not.toContain('handle-ref-abc');
		expect(serialized).not.toContain('nested_secret');
	});
});

describe('executeFlow — trusted log and exec operations redact secrets in live output', () => {
	beforeEach(() => {
		logSpy.info.mockReset();
		(getDatabase as any).mockReset();
		(getDatabase as any).mockImplementation(() => ({}));
		getFlowManager().clearOperations();
		getFlowManager().clearConfinedOperations();
		for (const key of Object.keys(envOverrides)) delete envOverrides[key];
	});

	const flowContext = {
		accountability: { user: 'u-1', role: 'r-1', admin: true, ip: '127.0.0.1' },
		database: {} as any,
		schema: { collections: {}, relations: [] } as any,
	};

	function confinedThenOp(secondOp: Record<string, unknown>) {
		return {
			id: 'live-log-flow',
			name: 'live-log-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'secretstep',
				type: 'confined-secret-op',
				options: {},
				resolve: secondOp,
				reject: null,
			},
		};
	}

	test('a trusted Log to Console step redacts a confined secret while preserving surrounding text', async () => {
		const rawSecret = 'sk_live_confined_log_secret_value';
		const manager = getFlowManager();

		manager.addOperation('log', logOp.handler as any, true);

		manager.addConfinedOperation('confined-secret-op', {
			referenceKeys: ['apiKey'],
			run: async () => ({
				outcome: { ok: true as const, value: { result: rawSecret } },
				redactionValues: [rawSecret],
			}),
		});

		const flow = confinedThenOp({
			id: 'op-2',
			key: 'logstep',
			type: 'log',
			options: { message: 'before {{ secretstep.result }} after' },
			resolve: null,
			reject: null,
		});

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(logSpy.info).toHaveBeenCalledWith(`before ${REDACT_TEXT} after`);
	});

	test('a trusted Log step key-redacts a camelCase reference key whose value is not in the value set', async () => {
		const marker = 'plain-marker-not-a-declared-value';
		const manager = getFlowManager();

		manager.addOperation('log', logOp.handler as any, true);

		manager.addConfinedOperation('confined-secret-op', {
			referenceKeys: ['apiKey'],
			run: async () => ({
				outcome: { ok: true as const, value: { apiKey: marker, keep: 'ok' } },
				redactionValues: [],
			}),
		});

		const flow = confinedThenOp({
			id: 'op-2',
			key: 'logstep',
			type: 'log',
			options: { message: '{{ secretstep }}' },
			resolve: null,
			reject: null,
		});

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(logSpy.info).toHaveBeenCalledWith(JSON.stringify({ apiKey: REDACT_TEXT, keep: 'ok' }));
	});

	test('a trusted log operation receives the redactForFlowLog capability', async () => {
		let captured: Record<string, unknown> | null = null;
		const manager = getFlowManager();

		manager.addOperation(
			'log',
			((_options: unknown, context: Record<string, unknown>) => {
				captured = context;
				return null;
			}) as any,
			true
		);

		const flow = {
			id: 'capture-flow',
			name: 'capture-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: { id: 'op-1', key: 'logstep', type: 'log', options: { message: 'hi' }, resolve: null, reject: null },
		};

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(typeof (captured as any)?.redactForFlowLog).toBe('function');
	});

	test('a log operation registered without the trusted flag does not receive the redactor', async () => {
		let captured: Record<string, unknown> | null = null;
		const manager = getFlowManager();

		manager.addOperation('log', ((_options: unknown, context: Record<string, unknown>) => {
			captured = context;
			return null;
		}) as any);

		const flow = {
			id: 'shadow-flow',
			name: 'shadow-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: { id: 'op-1', key: 'logstep', type: 'log', options: { message: 'hi' }, resolve: null, reject: null },
		};

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(captured).not.toBeNull();
		expect((captured as any)?.redactForFlowLog).toBeUndefined();
	});

	test('a downstream non-gated operation context carries no raw confined redaction values', async () => {
		const rawSecret = 'sk_live_confined_isolation_secret';
		const captured: { context: Record<string, unknown> | null } = { context: null };
		const manager = getFlowManager();

		manager.addConfinedOperation('confined-secret-op', {
			referenceKeys: ['apiKey'],
			run: async () => ({
				outcome: { ok: true as const, value: { result: rawSecret } },
				redactionValues: [rawSecret],
			}),
		});

		manager.addOperation(
			'capture',
			((_options: unknown, context: Record<string, unknown>) => {
				captured.context = context;
				return null;
			}) as any,
			true
		);

		const flow = confinedThenOp({
			id: 'op-2',
			key: 'capturestep',
			type: 'capture',
			options: {},
			resolve: null,
			reject: null,
		});

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(captured.context).not.toBeNull();
		const contextWithoutKeyedData: Record<string, unknown> = { ...captured.context };
		delete contextWithoutKeyedData['data'];
		expect(JSON.stringify(contextWithoutKeyedData)).not.toContain(rawSecret);

		expect(captured.context).not.toHaveProperty('redactionValues');
		expect(captured.context).not.toHaveProperty('redactionKeys');
		expect((captured.context as any)?.redactForFlowLog).toBeUndefined();
	});

	test('redacts an allowlisted $env value referenced in a Log to Console message', async () => {
		const envSecret = 'sk_live_env_secret_value_1234';
		envOverrides['FLOWS_ENV_ALLOW_LIST'] = 'STRIPE_KEY';
		envOverrides['STRIPE_KEY'] = envSecret;

		const manager = getFlowManager();
		manager.addOperation('log', logOp.handler as any, true);

		const flow = {
			id: 'env-log-flow',
			name: 'env-log-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'logstep',
				type: 'log',
				options: { message: 'charging {{ $env.STRIPE_KEY }} now' },
				resolve: null,
				reject: null,
			},
		};

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(logSpy.info).toHaveBeenCalledWith('charging --redact-- now');
	});

	test('redacts an allowlisted $env value printed by a Run Script', async () => {
		const envSecret = 'sk_live_env_secret_value_1234';
		envOverrides['FLOWS_ENV_ALLOW_LIST'] = 'STRIPE_KEY';
		envOverrides['STRIPE_KEY'] = envSecret;

		const manager = getFlowManager();
		manager.addOperation('exec', execOp.handler as any, true);

		const flow = {
			id: 'env-exec-flow',
			name: 'env-exec-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'execstep',
				type: 'exec',
				options: {
					code: "module.exports = function () { console.log('charging ' + process.env.STRIPE_KEY + ' now'); return null; };",
				},
				resolve: null,
				reject: null,
			},
		};

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(logSpy.info).toHaveBeenCalledWith('charging --redact-- now');
	});

	test('redacts a numeric allowlisted $env value printed by a Run Script', async () => {
		envOverrides['FLOWS_ENV_ALLOW_LIST'] = 'PIN';
		envOverrides['PIN'] = 123456;

		const manager = getFlowManager();
		manager.addOperation('exec', execOp.handler as any, true);

		const flow = {
			id: 'env-exec-numeric-flow',
			name: 'env-exec-numeric-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'execstep',
				type: 'exec',
				options: {
					code: "module.exports = function () { console.log('code ' + process.env.PIN + ' sent'); return null; };",
				},
				resolve: null,
				reject: null,
			},
		};

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(logSpy.info).toHaveBeenCalledWith('code --redact-- sent');
	});

	test('redacts a nested leaf of a json-typed allowlisted $env value printed by a Run Script', async () => {
		const nestedSecret = 'nested_env_secret_value_1234';
		envOverrides['FLOWS_ENV_ALLOW_LIST'] = 'SERVICE_CONFIG';
		envOverrides['SERVICE_CONFIG'] = { private_key: nestedSecret };

		const manager = getFlowManager();
		manager.addOperation('exec', execOp.handler as any, true);

		const flow = {
			id: 'env-exec-json-flow',
			name: 'env-exec-json-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'execstep',
				type: 'exec',
				options: {
					code: "module.exports = function () { console.log('auth ' + process.env.SERVICE_CONFIG.private_key + ' done'); return null; };",
				},
				resolve: null,
				reject: null,
			},
		};

		await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(logSpy.info).toHaveBeenCalledWith('auth --redact-- done');
	});

	test('a throw during handler context construction follows the operation reject path', async () => {
		const manager = getFlowManager();
		manager.addOperation('log', logOp.handler as any, true);

		(getDatabase as any).mockImplementationOnce(() => {
			throw new Error('CONTEXT_CONSTRUCTION_BOOM');
		});

		const flow = {
			id: 'boundary-flow',
			name: 'boundary-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'logstep',
				type: 'log',
				options: { message: 'hi' },
				resolve: null,
				reject: null,
			},
		};

		const result = await (manager as any).executeFlow(flow, { x: 1 }, flowContext);

		expect(result).toEqual({ message: 'CONTEXT_CONSTRUCTION_BOOM' });
	});
});

describe('executeFlow — trusted Run Script redacts secrets in console output', () => {
	beforeEach(() => {
		logSpy.info.mockReset();
		getFlowManager().clearOperations();
		getFlowManager().clearConfinedOperations();
	});

	test('a trusted Run Script step redacts a confined secret printed via console.log', async () => {
		const rawSecret = 'sk_live_confined_exec_secret_value';
		const manager = getFlowManager();

		manager.addOperation('exec', execOp.handler as any, true);

		manager.addConfinedOperation('confined-secret-op', {
			referenceKeys: ['apiKey'],
			run: async () => ({
				outcome: { ok: true as const, value: { result: rawSecret } },
				redactionValues: [rawSecret],
			}),
		});

		const flow = {
			id: 'exec-flow',
			name: 'exec-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'secretstep',
				type: 'confined-secret-op',
				options: {},
				resolve: {
					id: 'op-2',
					key: 'execstep',
					type: 'exec',
					options: {
						code: "module.exports = function (data) { console.log('before ' + data.secretstep.result + ' after'); return null; };",
					},
					resolve: null,
					reject: null,
				},
				reject: null,
			},
		};

		const context = {
			accountability: { user: 'u-1', role: 'r-1', admin: true, ip: '127.0.0.1' },
			database: {} as any,
			schema: { collections: {}, relations: [] } as any,
		};

		await (manager as any).executeFlow(flow, { x: 1 }, context);

		expect(logSpy.info).toHaveBeenCalledWith(`before ${REDACT_TEXT} after`);
	});
});

describe('executeFlow — blocking filter rejection delivers a controlled client error', () => {
	beforeEach(() => {
		revisionsCreateSpy.mockReset();
	});

	function filterFlow(type: string, operationOverrides: Record<string, unknown> = {}, accountability: unknown = null) {
		return {
			id: 'test-flow',
			name: 'test-flow',
			status: 'active',
			trigger: 'event',
			accountability,
			options: { type: 'filter', scope: ['items.create'], collections: ['widgets'], return: '$last' },
			operation: { id: 'op-1', key: 'step', type, options: {}, resolve: null, reject: null, ...operationOverrides },
		};
	}

	const context = {
		accountability: null,
		database: {} as any,
		schema: { collections: {}, relations: [] } as any,
	};

	async function rejectionFrom(flow: any, data: unknown = { phone: '123' }): Promise<unknown> {
		try {
			await (getFlowManager() as any).executeFlow(flow, data, context);
		} catch (error) {
			return error;
		}

		throw new Error('expected executeFlow to throw');
	}

	it('rethrows a recognized exception as a fresh BaseException carrying only status, code, and message', async () => {
		getFlowManager().addOperation('test-reject-recognized', () => {
			throw new BaseException('not a valid phone number', 400, 'INVALID_PAYLOAD');
		});

		const error = (await rejectionFrom(filterFlow('test-reject-recognized'))) as BaseException;
		expect(error).toBeInstanceOf(BaseException);
		expect(error.status).toBe(400);
		expect(error.code).toBe('INVALID_PAYLOAD');
		expect(error.message).toBe('not a valid phone number');
	});

	it('exposes no stack, cause, custom property, or forwarded extension', async () => {
		getFlowManager().addOperation('test-reject-rich', () => {
			const rich = new BaseException('bad value', 422, 'UNPROCESSABLE_ENTITY', { field: 'phone' });
			(rich as any).cause = 'inner cause';
			(rich as any).custom = 'debug detail';
			throw rich;
		});

		const error = (await rejectionFrom(filterFlow('test-reject-rich'))) as BaseException;
		expect(error).toBeInstanceOf(BaseException);
		expect(error.status).toBe(422);
		expect(error.code).toBe('UNPROCESSABLE_ENTITY');
		expect(error.extensions).toEqual({});
		expect(error.stack).toBeUndefined();
		expect((error as any).cause).toBeUndefined();
		expect((error as any).custom).toBeUndefined();
	});

	it('leaves an unrecognized error as the curated plain object, not a public exception', async () => {
		getFlowManager().addOperation('test-reject-raw', () => {
			throw new Error('boom');
		});

		const error = await rejectionFrom(filterFlow('test-reject-raw'));
		expect(error).not.toBeInstanceOf(BaseException);
		expect(error).toEqual({ message: 'boom' });
	});

	it('does not promote a thrown plain object carrying status, code, and message', async () => {
		const forged = { status: 400, code: 'INVALID_PAYLOAD', message: 'forged public error' };

		getFlowManager().addOperation('test-reject-forged', () => {
			throw forged;
		});

		const error = await rejectionFrom(filterFlow('test-reject-forged'));
		expect(error).not.toBeInstanceOf(BaseException);
		expect(error).toEqual(forged);
	});

	it('does not reuse a stale recognized rejection when a later operation fails unrecognized', async () => {
		getFlowManager().addOperation('test-stale-a', () => {
			throw new BaseException('recognized first', 400, 'INVALID_PAYLOAD');
		});

		getFlowManager().addOperation('test-stale-b', () => {
			throw new Error('raw second');
		});

		const flow = filterFlow('test-stale-a', {
			reject: { id: 'op-2', key: 'step2', type: 'test-stale-b', options: {}, resolve: null, reject: null },
		});

		const error = await rejectionFrom(flow);
		expect(error).not.toBeInstanceOf(BaseException);
		expect(error).toEqual({ message: 'raw second' });
	});

	it('does not rethrow when a rejection recovers to a resolving operation', async () => {
		getFlowManager().addOperation('test-recover-a', () => {
			throw new BaseException('recognized', 400, 'INVALID_PAYLOAD');
		});

		getFlowManager().addOperation('test-recover-b', () => ({ ok: true }));

		const flow = filterFlow('test-recover-a', {
			reject: { id: 'op-2', key: 'step2', type: 'test-recover-b', options: {}, resolve: null, reject: null },
		});

		await expect((getFlowManager() as any).executeFlow(flow, { phone: '123' }, context)).resolves.toBeDefined();
	});

	it('redacts a short flow-only secret from the client error message', async () => {
		getFlowManager().addOperation('test-secret-producer', () => ({ password: 'shortpw8' }));

		getFlowManager().addOperation('test-secret-leaker', () => {
			throw new BaseException('leaked shortpw8 here', 400, 'INVALID_PAYLOAD');
		});

		const flow = filterFlow('test-secret-producer', {
			resolve: { id: 'op-2', key: 'step2', type: 'test-secret-leaker', options: {}, resolve: null, reject: null },
		});

		const error = (await rejectionFrom(flow)) as BaseException;
		expect(error.message).not.toContain('shortpw8');
		expect(error.message).toContain(REDACT_TEXT);
	});

	it('persists the curated error shape in the revision without stack, cause, or custom properties', async () => {
		getFlowManager().addOperation('test-reject-revision', () => {
			const rich = new BaseException('not a valid phone number', 400, 'INVALID_PAYLOAD', { field: 'phone' });
			(rich as any).cause = 'inner cause detail';
			(rich as any).custom = 'debug detail value';
			throw rich;
		});

		const error = (await rejectionFrom(filterFlow('test-reject-revision', {}, 'all'))) as BaseException;
		expect(error).toBeInstanceOf(BaseException);
		expect(error.code).toBe('INVALID_PAYLOAD');
		expect(error.extensions).toEqual({});

		expect(revisionsCreateSpy).toHaveBeenCalledTimes(1);
		const revision = revisionsCreateSpy.mock.calls[0]![0] as { data: { data: Record<string, unknown> } };

		const curated = {
			message: 'not a valid phone number',
			code: 'INVALID_PAYLOAD',
			status: 400,
			extensions: { field: 'phone' },
		};

		expect(revision.data.data['$last']).toEqual(curated);
		expect(revision.data.data['step']).toEqual(curated);
	});

	it('rethrows each item validation error as a fresh exception that keeps its field and rule type', async () => {
		const validationErrors = [
			new FailedValidationException({ message: 'm', path: ['title'], type: 'any.required' }),
			new FailedValidationException({ message: 'm', path: ['status'], type: 'any.only', context: { valids: ['a'] } }),
		];

		(validationErrors[0] as any).cause = 'inner cause';

		getFlowManager().addOperation('test-reject-validation', () => {
			throw validationErrors;
		});

		const errors = (await rejectionFrom(filterFlow('test-reject-validation'))) as BaseException[];

		expect(errors).toHaveLength(2);

		errors.forEach((error, index) => {
			const original = validationErrors[index]!;

			expect(error).toBeInstanceOf(BaseException);
			expect(error).not.toBe(original);
			expect(error.status).toBe(400);
			expect(error.code).toBe('FAILED_VALIDATION');
			expect(error.message).toBe(original.message);
			expect(error.extensions).toEqual(original.extensions);
			expect(error.stack).toBeUndefined();
			expect((error as any).cause).toBeUndefined();
		});
	});

	it('keeps the field and rule type of a single thrown validation error', async () => {
		const validationError = new FailedValidationException({ message: 'm', path: ['title'], type: 'any.required' });

		getFlowManager().addOperation('test-reject-validation-single', () => {
			throw validationError;
		});

		const error = (await rejectionFrom(filterFlow('test-reject-validation-single'))) as BaseException;

		expect(error).toBeInstanceOf(BaseException);
		expect(error.code).toBe('FAILED_VALIDATION');
		expect(error.extensions).toEqual(validationError.extensions);
	});

	it.each([
		[
			'a list mixing an exception with a plain object',
			'test-reject-mixed-list',
			() => [
				new BaseException('recognized', 400, 'INVALID_PAYLOAD'),
				{ status: 400, code: 'INVALID_PAYLOAD', message: 'forged' },
			],
		],
		[
			'a list of plain objects shaped like errors',
			'test-reject-plain-list',
			() => [{ status: 400, code: 'FAILED_VALIDATION', message: 'forged' }],
		],
	])('leaves %s as plain data', async (_case, type, thrown) => {
		getFlowManager().addOperation(type, () => {
			throw thrown();
		});

		const error = await rejectionFrom(filterFlow(type));

		expect(Array.isArray(error)).toBe(true);

		for (const entry of error as unknown[]) {
			expect(entry).not.toBeInstanceOf(BaseException);
		}
	});

	it('redacts a short flow-only secret from each rethrown message in a list', async () => {
		getFlowManager().addOperation('test-list-secret-producer', () => ({ password: 'shortpw8' }));

		getFlowManager().addOperation('test-list-secret-leaker', () => {
			throw [
				new BaseException('first shortpw8', 400, 'INVALID_PAYLOAD'),
				new BaseException('second shortpw8', 400, 'INVALID_PAYLOAD'),
			];
		});

		const flow = filterFlow('test-list-secret-producer', {
			resolve: { id: 'op-2', key: 'step2', type: 'test-list-secret-leaker', options: {}, resolve: null, reject: null },
		});

		const errors = (await rejectionFrom(flow)) as BaseException[];

		expect(errors).toHaveLength(2);

		for (const error of errors) {
			expect(error).toBeInstanceOf(BaseException);
			expect(error.message).not.toContain('shortpw8');
			expect(error.message).toContain(REDACT_TEXT);
		}
	});

	it('passes the thrown list unchanged to the failure path', async () => {
		const validationErrors = [new FailedValidationException({ message: 'm', path: ['title'], type: 'any.required' })];
		const received = vi.fn();

		getFlowManager().addOperation('test-list-reject', () => {
			throw validationErrors;
		});

		getFlowManager().addOperation(
			'test-list-recover',
			(_options: unknown, { data }: { data: Record<string, unknown> }) => {
				received(data['$last']);
				return { ok: true };
			}
		);

		const flow = filterFlow('test-list-reject', {
			reject: { id: 'op-2', key: 'step2', type: 'test-list-recover', options: {}, resolve: null, reject: null },
		});

		await (getFlowManager() as any).executeFlow(flow, { phone: '123' }, context);

		expect(received).toHaveBeenCalledTimes(1);
		expect(received.mock.calls[0]![0]).toBe(validationErrors);
	});
});

describe('data operations read their stored targets before interpolation', () => {
	const flowContext = {
		accountability: { user: 'u-1', role: 'r-1', admin: true, ip: '127.0.0.1' },
		database: {} as any,
		schema: { collections: {}, relations: [] } as any,
	};

	beforeEach(() => {
		getFlowManager().clearOperations();
		getFlowManager().clearConfinedOperations();
		vi.mocked(applyOptionsData).mockClear();
	});

	function flowWith(type: string, options: Record<string, unknown>) {
		return {
			id: 'targets-flow',
			name: 'targets-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: {
				id: 'op-1',
				key: 'target',
				type,
				options,
				resolve: null,
				reject: { id: 'op-2', key: 'after', type: 'capture', options: {}, resolve: null, reject: null },
			},
		};
	}

	function registerCapture() {
		const captured: { last: unknown; reached: boolean } = { last: undefined, reached: false };

		getFlowManager().addOperation('capture', ((_options: unknown, context: Record<string, any>) => {
			captured.reached = true;
			captured.last = context['data']['$last'];
			return null;
		}) as any);

		return captured;
	}

	test.each(['item-read', 'item-update', 'item-delete'])(
		'a trusted %s step receives how its key and query were saved',
		async (type) => {
			let received: unknown;

			getFlowManager().addOperation(
				type,
				((_options: unknown, context: Record<string, unknown>) => {
					received = context['storedTargets'];
					return null;
				}) as any,
				true
			);

			await (getFlowManager() as any).executeFlow(
				flowWith(type, { collection: 'orders', key: ['{{ $trigger.body.id }}'] }),
				{ body: { id: 5 } },
				flowContext
			);

			expect(received).toEqual({ key: 'configured', query: 'none' });
		}
	);

	test('a flow-level value cannot shadow the stored targets', async () => {
		let received: unknown;

		getFlowManager().addOperation(
			'item-update',
			((_options: unknown, context: Record<string, unknown>) => {
				received = context['storedTargets'];
				return null;
			}) as any,
			true
		);

		await (getFlowManager() as any).executeFlow(
			flowWith('item-update', { collection: 'orders', key: [5] }),
			{},
			{ ...flowContext, storedTargets: { key: 'none', query: 'none' } }
		);

		expect(received).toEqual({ key: 'configured', query: 'none' });
	});

	test('an untrusted handler registered under a data operation type does not receive them', async () => {
		let context: Record<string, unknown> | undefined;

		getFlowManager().addOperation('item-update', ((_options: unknown, received: Record<string, unknown>) => {
			context = received;
			return null;
		}) as any);

		await (getFlowManager() as any).executeFlow(
			flowWith('item-update', { collection: 'orders', key: [5] }),
			{},
			flowContext
		);

		expect(context).toBeDefined();
		expect(context).not.toHaveProperty('storedTargets');
	});

	test.each(['item-update', 'item-delete'])(
		'an %s step saved with both a key and a query fails before interpolation',
		async (type) => {
			const handler = vi.fn();
			getFlowManager().addOperation(type, handler as any, true);
			const captured = registerCapture();

			const options = {
				collection: 'orders',
				key: ['{{ $trigger.body.ids }}'],
				query: { filter: { paid: { _eq: true } } },
			};

			await (getFlowManager() as any).executeFlow(flowWith(type, options), { body: { ids: [] } }, flowContext);

			expect(handler).not.toHaveBeenCalled();
			expect(vi.mocked(applyOptionsData).mock.calls.some(([stepOptions]) => stepOptions === options)).toBe(false);
			expect(captured.reached).toBe(true);
			expect(captured.last).toMatchObject({ code: 'INVALID_CONFIG', status: 503 });
		}
	);

	test.each(['item-read', 'item-update', 'item-delete'])(
		'an %s step with a malformed saved key fails before interpolation',
		async (type) => {
			const handler = vi.fn();
			getFlowManager().addOperation(type, handler as any, true);
			const captured = registerCapture();
			const options = { collection: 'orders', key: { id: 5 } };

			await (getFlowManager() as any).executeFlow(flowWith(type, options), {}, flowContext);

			expect(handler).not.toHaveBeenCalled();
			expect(vi.mocked(applyOptionsData).mock.calls.some(([stepOptions]) => stepOptions === options)).toBe(false);
			expect(captured.last).toMatchObject({ code: 'INVALID_CONFIG' });
		}
	);

	test('a Read Data step saved with both a key and a query reaches its handler', async () => {
		const handler = vi.fn(() => null);
		getFlowManager().addOperation('item-read', handler as any, true);

		await (getFlowManager() as any).executeFlow(
			flowWith('item-read', { collection: 'orders', key: [5], query: { fields: ['name'] } }),
			{},
			flowContext
		);

		expect(handler).toHaveBeenCalledOnce();

		expect((handler.mock.calls[0] as unknown[])[1]).toMatchObject({
			storedTargets: { key: 'configured', query: 'configured' },
		});
	});

	test.each(['item-read', 'item-update', 'item-delete'])(
		'an %s step stored without options reaches its handler with empty options',
		async (type) => {
			const handler = vi.fn(() => null);
			getFlowManager().addOperation(type, handler as any, true);

			await (getFlowManager() as any).executeFlow(flowWith(type, null as any), {}, flowContext);

			expect(handler).toHaveBeenCalledOnce();
			expect((handler.mock.calls[0] as unknown[])[0]).toEqual({});

			expect((handler.mock.calls[0] as unknown[])[1]).toMatchObject({
				storedTargets: { key: 'none', query: 'none' },
			});
		}
	);
});

describe('executeFlow — flow secrets on a Request step', () => {
	const KEY_VALUE = 'flow-secret-key-DO-NOT-LEAK';
	const URL_VALUE = 'https://api.flow-secret.test/orders';

	const context = {
		accountability: { user: 'u-1', role: 'r-1', admin: true, ip: '127.0.0.1' },
		database: {} as any,
		schema: { collections: {}, relations: [] } as any,
	};

	function provide(name: string, value: string | undefined): void {
		vi.stubEnv(`CAIRNCMS_FLOW_${name}`, value);
	}

	function requestFlow(options: Record<string, unknown>, resolve: Record<string, unknown> | null = null) {
		return {
			id: 'flow-secrets',
			name: 'flow-secrets',
			status: 'active',
			trigger: 'webhook',
			accountability: 'all',
			options: { method: 'POST', return: '$last', async: false },
			operation: { id: 'op-request', key: 'send', type: 'request', options, resolve, reject: null },
		};
	}

	function recordedRun(): { steps: Step[]; data: Record<string, unknown> } {
		expect(revisionsCreateSpy).toHaveBeenCalledTimes(1);
		return (revisionsCreateSpy.mock.calls[0]![0] as { data: { steps: Step[]; data: Record<string, unknown> } }).data;
	}

	beforeEach(() => {
		revisionsCreateSpy.mockReset();
		logSpy.info.mockClear();
	});

	afterEach(() => {
		getFlowManager().clearOperations();
		vi.unstubAllEnvs();
		for (const key of Object.keys(envOverrides)) delete envOverrides[key];
	});

	test('sends stored flow secrets, records only their names, and returns the reply unchanged', async () => {
		provide('UNIT_URL', URL_VALUE);
		provide('UNIT_KEY', KEY_VALUE);

		const handler = vi.fn(async (options: any) => ({ status: 200, data: { echoed: options.headers[0].value } }));
		getFlowManager().addOperation('request', handler, true);

		const result = await (getFlowManager() as any).executeFlow(
			requestFlow({
				method: 'POST',
				url: { $flowSecret: 'UNIT_URL' },
				headers: [{ header: 'X-API-Key', value: { $flowSecret: 'UNIT_KEY' } }],
			}),
			{ x: 1 },
			context
		);

		expect(handler).toHaveBeenCalledTimes(1);

		expect(handler.mock.calls[0]![0]).toMatchObject({
			url: URL_VALUE,
			headers: [{ header: 'X-API-Key', value: KEY_VALUE }],
		});

		expect(result).toEqual({ status: 200, data: { echoed: KEY_VALUE } });

		const run = recordedRun();

		expect(run.steps[0]!.options).toMatchObject({
			url: { $flowSecret: 'UNIT_URL' },
			headers: [{ header: 'X-API-Key', value: { $flowSecret: 'UNIT_KEY' } }],
		});

		expect(JSON.stringify(run)).not.toContain(KEY_VALUE);
		expect(JSON.stringify(run)).not.toContain(URL_VALUE);
	});

	test('never resolves a reference that interpolation produces from incoming data', async () => {
		provide('UNIT_KEY', KEY_VALUE);

		const handler = vi.fn(async () => null);
		getFlowManager().addOperation('request', handler, true);

		await (getFlowManager() as any).executeFlow(
			requestFlow({
				url: 'https://api.example.test',
				headers: [{ header: 'X-API-Key', value: '{{ $trigger.auth }}' }],
			}),
			{ auth: { $flowSecret: 'UNIT_KEY' } },
			context
		);

		expect(handler).toHaveBeenCalledTimes(1);
		expect((handler.mock.calls[0] as any)[0].headers[0].value).toEqual({ $flowSecret: 'UNIT_KEY' });
		expect(JSON.stringify((handler.mock.calls[0] as any)[0])).not.toContain(KEY_VALUE);
	});

	test('treats a marker outside the declared positions as data', async () => {
		provide('UNIT_KEY', KEY_VALUE);

		const handler = vi.fn(async () => null);
		getFlowManager().addOperation('request', handler, true);

		await (getFlowManager() as any).executeFlow(
			requestFlow({ url: 'https://api.example.test', body: { $flowSecret: 'UNIT_KEY' } }),
			{},
			context
		);

		expect((handler.mock.calls[0] as any)[0].body).toEqual({ $flowSecret: 'UNIT_KEY' });
	});

	test.each([
		[
			'a missing variable',
			{ $flowSecret: 'UNIT_MISSING' },
			'SERVICE_UNAVAILABLE',
			"A flow secret this step uses isn't available on this instance.",
			'Operation "op-request" uses the flow secret "CAIRNCMS_FLOW_UNIT_MISSING", which isn\'t available on this instance',
		],
		[
			'a malformed reference',
			{ $flowSecret: 'unit missing' },
			'INVALID_CONFIG',
			"A flow secret reference in this step isn't well formed.",
			'Operation "op-request" has a malformed flow secret reference at "headers.0.value"',
		],
	])(
		'fails before sending anything for %s, naming the detail only in the server log',
		async (_case, reference, code, message, warning) => {
			provide('UNIT_MISSING', undefined);
			logSpy.warn.mockClear();

			const handler = vi.fn(async () => null);
			getFlowManager().addOperation('request', handler, true);

			const result = await (getFlowManager() as any).executeFlow(
				requestFlow({ url: 'https://api.example.test', headers: [{ header: 'X-API-Key', value: reference }] }),
				{},
				context
			);

			expect(handler).not.toHaveBeenCalled();
			expect(result).toMatchObject({ code, status: 503, message });
			expect(recordedRun().steps[0]).toMatchObject({ key: 'send', status: 'reject' });

			for (const shown of [JSON.stringify(result), JSON.stringify(recordedRun())]) {
				expect(shown).not.toContain('UNIT_MISSING');
				expect(shown).not.toContain('headers.0.value');
			}

			expect(logSpy.warn).toHaveBeenCalledWith(warning);
			expect(JSON.stringify(logSpy.warn.mock.calls)).not.toContain('unit missing');
		}
	);

	test('redacts a flow secret from the run record when the step fails after the vendor echoes it', async () => {
		provide('UNIT_KEY', KEY_VALUE);

		const handler = vi.fn(async (options: any) => {
			throw JSON.stringify({ status: 400, data: { received: options.headers[0].value } });
		});

		getFlowManager().addOperation('request', handler, true);

		const result = await (getFlowManager() as any).executeFlow(
			requestFlow({
				url: 'https://api.example.test',
				headers: [{ header: 'X-API-Key', value: { $flowSecret: 'UNIT_KEY' } }],
			}),
			{},
			context
		);

		expect(result).toEqual({ status: 400, data: { received: KEY_VALUE } });
		expect(JSON.stringify(recordedRun())).not.toContain(KEY_VALUE);
	});

	test('redacts the echo from a later Log to Console step and from its recorded options', async () => {
		provide('UNIT_KEY', KEY_VALUE);

		getFlowManager().addOperation(
			'request',
			async (options: any) => ({ status: 200, data: { received: options.headers[0].value } }),
			true
		);

		getFlowManager().addOperation('log', logOp.handler as any, true);

		await (getFlowManager() as any).executeFlow(
			requestFlow(
				{ url: 'https://api.example.test', headers: [{ header: 'X-API-Key', value: { $flowSecret: 'UNIT_KEY' } }] },
				{
					id: 'op-log',
					key: 'log',
					type: 'log',
					options: { message: 'Vendor saw {{ $last.data.received }}' },
					resolve: null,
					reject: null,
				}
			),
			{},
			context
		);

		expect(logSpy.info).toHaveBeenCalledTimes(1);
		expect(String(logSpy.info.mock.calls[0]![0])).toBe(`Vendor saw ${REDACT_TEXT}`);

		const run = recordedRun();

		expect(run.steps[1]).toMatchObject({ key: 'log', options: { message: `Vendor saw ${REDACT_TEXT}` } });
		expect(JSON.stringify(run)).not.toContain(KEY_VALUE);
	});

	test('still takes the failure path for a flow secret URL that does not parse', async () => {
		const unparsable = 'api.example.test/hooks/demo-token';
		provide('UNIT_URL', unparsable);

		const handler = vi.fn(async (options: any) => {
			throw new Error(`Invalid URL ${options.url}`);
		});

		const recover = vi.fn(async () => ({ recovered: true }));

		getFlowManager().addOperation('request', handler, true);
		getFlowManager().addOperation('recover', recover, true);

		const base = requestFlow({ url: { $flowSecret: 'UNIT_URL' } });

		const flow = {
			...base,
			operation: {
				...base.operation,
				reject: { id: 'op-recover', key: 'recover', type: 'recover', options: {}, resolve: null, reject: null },
			},
		};

		const result = await (getFlowManager() as any).executeFlow(flow, {}, context);

		expect(handler).toHaveBeenCalledOnce();
		expect(recover).toHaveBeenCalledOnce();
		expect(result).toEqual({ recovered: true });

		const run = recordedRun();

		expect(run.steps).toMatchObject([
			{ key: 'send', status: 'reject' },
			{ key: 'recover', status: 'resolve' },
		]);

		expect(JSON.stringify(run)).not.toContain(unparsable);
	});

	test.each(['SITE_URL,CAIRNCMS_FLOW_UNIT_KEY', 'SITE_URL,[CAIRNCMS_FLOW_UNIT_KEY]'])(
		'leaves flow secrets out of $env when the allow list is %j',
		async (allowList) => {
			envOverrides['FLOWS_ENV_ALLOW_LIST'] = allowList;
			envOverrides['SITE_URL'] = 'https://site.test';
			envOverrides['CAIRNCMS_FLOW_UNIT_KEY'] = KEY_VALUE;

			const capture = vi.fn(async (_options: unknown, handlerContext: any) => handlerContext.data.$env);
			getFlowManager().addOperation('capture-env', capture, true);

			const result = await (getFlowManager() as any).executeFlow(
				{
					...requestFlow({}),
					operation: {
						id: 'op-capture',
						key: 'capture',
						type: 'capture-env',
						options: {},
						resolve: null,
						reject: null,
					},
				},
				{},
				context
			);

			expect(result).toEqual({ SITE_URL: 'https://site.test' });
		}
	);
});

describe('executeFlow — redaction in blocking failures and across Trigger Flow', () => {
	const SECRET = 'flow-secret-echo-DO-NOT-LEAK';

	const context = {
		accountability: { user: 'u-1', role: 'r-1', admin: true, ip: '127.0.0.1' },
		database: {} as any,
		schema: { collections: {}, relations: [] } as any,
	};

	const requestStep = (resolve: Record<string, unknown> | null = null) => ({
		id: 'op-request',
		key: 'send',
		type: 'request',
		options: {
			url: 'https://api.example.test',
			headers: [{ header: 'X-API-Key', value: { $flowSecret: 'UNIT_KEY' } }],
		},
		resolve,
		reject: null,
	});

	const echoRequest = async (options: any) => ({ status: 200, data: { received: options.headers[0].value } });

	function revisions(): Array<{ steps: Step[]; data: Record<string, unknown> }> {
		return revisionsCreateSpy.mock.calls.map((call) => (call[0] as { data: any }).data);
	}

	function registerChild(id: string, operation: Record<string, unknown>) {
		(getFlowManager() as any).operationFlowHandlers[id] = (data: unknown, childContext: Record<string, unknown>) =>
			(getFlowManager() as any).executeFlow(
				{
					id,
					name: id,
					status: 'active',
					trigger: 'operation',
					accountability: 'all',
					options: { return: '$last' },
					operation,
				},
				data,
				childContext
			);
	}

	function parentFlow(operation: Record<string, unknown>) {
		return {
			id: 'parent-flow',
			name: 'parent-flow',
			status: 'active',
			trigger: 'webhook',
			accountability: 'all',
			options: { method: 'POST', return: '$last', async: false },
			operation,
		};
	}

	const triggerStep = (options: Record<string, unknown>) => ({
		id: 'op-trigger',
		key: 'trigger',
		type: 'trigger',
		options,
		resolve: null,
		reject: null,
	});

	beforeEach(() => {
		revisionsCreateSpy.mockReset();
		logSpy.info.mockClear();
		vi.stubEnv('CAIRNCMS_FLOW_UNIT_KEY', SECRET);
	});

	afterEach(() => {
		const manager = getFlowManager() as any;
		manager.clearOperations();
		manager.clearConfinedOperations();
		manager.operationFlowHandlers = {};
		vi.unstubAllEnvs();
		for (const key of Object.keys(envOverrides)) delete envOverrides[key];
	});

	test.each([
		[
			'a flow secret',
			() => {
				getFlowManager().addOperation('request', echoRequest as any, true);
				return requestStep();
			},
		],
		[
			'a confined value',
			() => {
				getFlowManager().addConfinedOperation('confined-echo', {
					referenceKeys: [],
					run: async () => ({
						outcome: { ok: true, value: { status: 200, data: { received: SECRET } } },
						redactionValues: [SECRET],
					}),
				});

				return { id: 'op-source', key: 'send', type: 'confined-echo', options: {}, resolve: null, reject: null };
			},
		],
		[
			'an allow-listed $env value',
			() => {
				envOverrides['FLOWS_ENV_ALLOW_LIST'] = 'UNIT_ENV_TOKEN';
				envOverrides['UNIT_ENV_TOKEN'] = SECRET;

				getFlowManager().addOperation(
					'env-echo',
					(async (_options: unknown, handlerContext: any) => ({
						status: 200,
						data: { received: handlerContext.data.$env.UNIT_ENV_TOKEN },
					})) as any,
					true
				);

				return { id: 'op-source', key: 'send', type: 'env-echo', options: {}, resolve: null, reject: null };
			},
		],
	])(
		"throws a blocking flow's untyped failure redacted for %s, while the flow's own data keeps it",
		async (_source, source) => {
			const seen: unknown[] = [];

			getFlowManager().addOperation(
				'refuse',
				(async (_options: unknown, handlerContext: any) => {
					seen.push(handlerContext.data.$last);
					throw handlerContext.data.$last;
				}) as any,
				true
			);

			const firstStep = source() as Record<string, unknown>;

			firstStep['resolve'] = {
				id: 'op-refuse',
				key: 'refuse',
				type: 'refuse',
				options: {},
				resolve: null,
				reject: null,
			};

			const flow = {
				id: 'blocking-flow',
				name: 'blocking-flow',
				status: 'active',
				trigger: 'event',
				accountability: null,
				options: { type: 'filter' },
				operation: firstStep,
			};

			await expect((getFlowManager() as any).executeFlow(flow, {}, context)).rejects.toEqual({
				status: 200,
				data: { received: REDACT_TEXT },
			});

			expect(seen).toEqual([{ status: 200, data: { received: SECRET } }]);
		}
	);

	test("redacts a child's echo from the parent's run record and returns it unchanged", async () => {
		const manager = getFlowManager();
		manager.addOperation('request', echoRequest as any, true);
		manager.addOperation('trigger', triggerOp.handler as any, true);
		registerChild('child-flow', requestStep());

		const result = await (manager as any).executeFlow(
			parentFlow(triggerStep({ flow: 'child-flow', payload: {} })),
			{},
			context
		);

		expect(result).toEqual({ status: 200, data: { received: SECRET } });

		const [child, parent] = revisions();

		expect(JSON.stringify(child)).not.toContain(SECRET);
		expect(parent!.data['trigger']).toEqual({ status: 200, data: { received: REDACT_TEXT } });
		expect(JSON.stringify(parent)).not.toContain(SECRET);
	});

	test("redacts a parent's value passed in the payload from the child's run record", async () => {
		const manager = getFlowManager();
		manager.addOperation('request', echoRequest as any, true);
		manager.addOperation('trigger', triggerOp.handler as any, true);
		manager.addOperation('noop', (() => null) as any, true);

		registerChild('child-flow', { id: 'op-noop', key: 'noop', type: 'noop', options: {}, resolve: null, reject: null });

		await (manager as any).executeFlow(
			parentFlow(requestStep(triggerStep({ flow: 'child-flow', payload: { echoed: '{{ $last.data.received }}' } }))),
			{},
			context
		);

		const [child, parent] = revisions();

		expect(child!.data['$trigger']).toEqual({ echoed: REDACT_TEXT });
		expect(JSON.stringify(child)).not.toContain(SECRET);
		expect(JSON.stringify(parent)).not.toContain(SECRET);
	});

	test('takes values and sensitive keys from each parallel child', async () => {
		const manager = getFlowManager();
		manager.addOperation('trigger', triggerOp.handler as any, true);

		manager.addConfinedOperation('confined-child', {
			referenceKeys: ['childKey'],
			run: async ({ input }) => {
				const { value } = input as { value: string };
				return { outcome: { ok: true, value: { echoed: value, childKey: 'short' } }, redactionValues: [value] };
			},
		});

		registerChild('child-flow', {
			id: 'op-confined',
			key: 'confined',
			type: 'confined-child',
			options: {},
			resolve: null,
			reject: null,
		});

		const result = await (manager as any).executeFlow(
			parentFlow(
				triggerStep({
					flow: 'child-flow',
					payload: [{ value: 'alpha-child-value' }, { value: 'beta-child-value' }],
					iterationMode: 'parallel',
				})
			),
			{},
			context
		);

		expect(result).toEqual([
			{ echoed: 'alpha-child-value', childKey: 'short' },
			{ echoed: 'beta-child-value', childKey: 'short' },
		]);

		const parent = revisions()[2]!;

		expect(parent.data['trigger']).toEqual([
			{ echoed: REDACT_TEXT, childKey: REDACT_TEXT },
			{ echoed: REDACT_TEXT, childKey: REDACT_TEXT },
		]);

		expect(JSON.stringify(parent)).not.toContain('alpha-child-value');
		expect(JSON.stringify(parent)).not.toContain('beta-child-value');
	});

	test('gives Trigger Flow a scope it cannot read, and refuses a child run without a real one', async () => {
		const manager = getFlowManager();
		const scopes: unknown[] = [];

		manager.addOperation(
			'trigger',
			((_options: unknown, handlerContext: any) => {
				scopes.push(handlerContext.flowRedactionScope);
				return null;
			}) as any,
			true
		);

		await (manager as any).executeFlow(parentFlow(triggerStep({ flow: 'child-flow' })), {}, context);

		expect(scopes).toHaveLength(1);

		const scope = scopes[0] as object;

		expect(Reflect.ownKeys(scope)).toEqual([]);
		expect(Object.getPrototypeOf(scope)).toBeNull();
		expect(Object.isFrozen(scope)).toBe(true);
		expect(JSON.stringify(scope)).toBe('{}');

		const child = vi.fn();
		(manager as any).operationFlowHandlers['child-flow'] = child;

		await expect(manager.runOperationFlow('child-flow', {}, {})).rejects.toThrow('redaction scope');

		await expect(manager.runOperationFlow('child-flow', {}, { flowRedactionScope: {} })).rejects.toThrow(
			'redaction scope'
		);

		expect(child).not.toHaveBeenCalled();
	});

	test("redacts a parent's sensitive header, renamed in the payload, from the child's record and log", async () => {
		const token = 'Bearer parent-header-DO-NOT-LEAK';
		const manager = getFlowManager();
		const childContexts: Array<Record<string, unknown>> = [];

		manager.addOperation('trigger', triggerOp.handler as any, true);
		manager.addOperation('log', logOp.handler as any, true);

		manager.addOperation(
			'probe',
			((_options: unknown, handlerContext: Record<string, unknown>) => {
				childContexts.push(handlerContext);
				return null;
			}) as any,
			true
		);

		registerChild('child-flow', {
			id: 'op-probe',
			key: 'probe',
			type: 'probe',
			options: {},
			resolve: {
				id: 'op-log',
				key: 'log',
				type: 'log',
				options: { message: 'Received {{ $trigger.credential }}' },
				resolve: null,
				reject: null,
			},
			reject: null,
		});

		await (manager as any).executeFlow(
			parentFlow(triggerStep({ flow: 'child-flow', payload: { credential: '{{ $trigger.headers.authorization }}' } })),
			{ headers: { authorization: token } },
			context
		);

		expect(String(logSpy.info.mock.calls[0]![0])).toBe(`Received ${REDACT_TEXT}`);

		const [child, parent] = revisions();

		expect(child!.data['$trigger']).toEqual({ credential: REDACT_TEXT });
		expect(JSON.stringify(child)).not.toContain(token);
		expect(JSON.stringify(parent)).not.toContain(token);

		expect(childContexts).toHaveLength(1);
		expect(childContexts[0]).not.toHaveProperty('flowRedactionScope');
	});

	function registerRenamingChild(token: string) {
		const manager = getFlowManager();

		manager.addOperation('vendor', (async () => ({ status: 200, data: { access_token: token } })) as any, true);

		manager.addOperation(
			'rename',
			((_options: unknown, handlerContext: any) => ({
				credential: handlerContext.data.$last.data.access_token,
			})) as any,
			true
		);

		registerChild('child-flow', {
			id: 'op-vendor',
			key: 'vendor',
			type: 'vendor',
			options: {},
			resolve: { id: 'op-rename', key: 'rename', type: 'rename', options: {}, resolve: null, reject: null },
			reject: null,
		});
	}

	test("redacts a child's token, renamed before it returns, from the parent's record and log", async () => {
		const token = 'child-access-token-DO-NOT-LEAK';
		const manager = getFlowManager();

		manager.addOperation('trigger', triggerOp.handler as any, true);
		manager.addOperation('log', logOp.handler as any, true);
		registerRenamingChild(token);

		const result = await (manager as any).executeFlow(
			parentFlow({
				...triggerStep({ flow: 'child-flow', payload: {} }),
				resolve: {
					id: 'op-log',
					key: 'log',
					type: 'log',
					options: { message: 'Got {{ $last.credential }}' },
					resolve: null,
					reject: null,
				},
			}),
			{},
			context
		);

		expect(result).toBeNull();
		expect(String(logSpy.info.mock.calls[0]![0])).toBe(`Got ${REDACT_TEXT}`);

		const [child, parent] = revisions();

		expect(JSON.stringify(child)).not.toContain(token);
		expect(parent!.data['trigger']).toEqual({ credential: REDACT_TEXT });
		expect(JSON.stringify(parent)).not.toContain(token);
	});

	test.each([
		['a long token', 'child-access-token-DO-NOT-LEAK', REDACT_TEXT],
		['a short token, which only client errors redact, as within one run', 'tok-42', 'tok-42'],
	])(
		"redacts %s, renamed before the child returns it, from the parent's blocking failure",
		async (_case, token, recorded) => {
			const manager = getFlowManager();
			const seen: unknown[] = [];

			manager.addOperation('trigger', triggerOp.handler as any, true);

			manager.addOperation(
				'refuse',
				(async (_options: unknown, handlerContext: any) => {
					seen.push(handlerContext.data.$last);
					throw handlerContext.data.$last;
				}) as any,
				true
			);

			registerRenamingChild(token);

			const flow = {
				id: 'blocking-parent',
				name: 'blocking-parent',
				status: 'active',
				trigger: 'event',
				accountability: 'all',
				options: { type: 'filter' },
				operation: {
					...triggerStep({ flow: 'child-flow', payload: {} }),
					resolve: { id: 'op-refuse', key: 'refuse', type: 'refuse', options: {}, resolve: null, reject: null },
				},
			};

			await expect((manager as any).executeFlow(flow, {}, context)).rejects.toEqual({ credential: REDACT_TEXT });

			expect(seen).toEqual([{ credential: token }]);

			const parent = revisions()[1]!;

			expect(parent.data['trigger']).toEqual({ credential: recorded });
		}
	);
});
