import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const { envState, confinedRuntime } = vi.hoisted(() => ({
	envState: { EXTENSIONS_PATH: './extensions', SERVE_APP: false, EXTENSIONS_AUTO_RELOAD: false } as Record<
		string,
		unknown
	>,
	// The manager resolves the confined runtime at load. The real resolver detects
	// host hardening by spawning probes, so the whole suite drives it through this
	// controllable stub: a baseline success by default, overridable per test.
	confinedRuntime: { resolve: undefined as undefined | (() => Promise<unknown>) },
}));

vi.mock('../env.js', () => ({ default: envState, getEnv: () => envState, refreshEnv: () => undefined }));

// registerEndpoint and its siblings build their register context eagerly, and the
// real getDatabase exits the process when the test env declares no database.
vi.mock('../database/index.js', () => ({ default: () => ({}) }));

const scheduleCapture = vi.hoisted(() => ({
	ids: [] as string[],
	enabled: [] as Array<(() => boolean) | undefined>,
}));

vi.mock('../utils/schedule.js', () => ({
	scheduleSynchronizedJob: (id: string, rule: string, _cb: unknown, enabled?: () => boolean) => {
		scheduleCapture.ids.push(id);
		scheduleCapture.enabled.push(enabled);
		if (rule === 'INVALID') return null;
		return { stop: () => Promise.resolve() };
	},
}));

vi.mock('./confined/supervisor.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./confined/supervisor.js')>();

	const runtime = {
		wallClockMs: 5000,
		cpuTimeoutMs: 2000,
		memoryBytes: 64 * 1024 * 1024,
		stackBytes: 512 * 1024,
		acquireTimeoutMs: 0,
		hostCallTimeoutMs: 5000,
		maxHostCalls: 1000,
		maxInFlightHostCalls: 16,
	};

	const baseline = async () => ({
		ok: true,
		supervisor: {
			probeLoad: async () => ({ loadable: true }),
			// Echoes the shaped input per contract so binding tests can assert what
			// reached the child.
			invoke: async (invocation: { activation?: string; input: unknown }) => {
				if (invocation.activation === 'event-filter') {
					return { ok: true, value: { unchanged: false, payload: { echoed: invocation.input } } };
				}

				if (invocation.activation === 'event-action') {
					return { ok: true, value: { done: true } };
				}

				return { ok: true, value: { status: 200, body: { echoed: invocation.input } } };
			},
		},
		config: { sandbox: { maxArtifactBytes: 8 * 1024 * 1024 }, runtime },
		posture: {
			mode: 'auto',
			applied: [],
			missing: ['network-namespace', 'permission-model', 'cgroup-memory'],
			coreSatisfied: false,
			decision: 'run',
			cgroupMechanic: null,
		},
		layersNotRetained: [],
	});

	return { ...actual, resolveConfinedRuntime: () => (confinedRuntime.resolve ?? baseline)() };
});

// The internal-operations loop reads its directory with a template-literal dynamic
// import that the test bundler cannot resolve. Skipping that read lets the test
// exercise the extension-operations lane, which is the path under test.
vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	return { ...actual, readdir: async () => [] };
});

import type { Extension } from '@cairncms/types';
import { ExtensionManager } from '../extensions.js';
import { getFlowManager } from '../flows.js';
import logger from '../logger.js';
import { exceptionsContextExports, exceptionsContextKeys } from '../__utils__/exceptions-context-fixtures.js';
import {
	bundleExtension,
	cleanupExtensionFixtures,
	createExtensionFixtures,
	endpointExtension,
	hookExtension,
	manager,
	operationExtension,
} from '../__utils__/extensions-fixtures.js';

let root: string;

beforeAll(() => {
	root = createExtensionFixtures();
	envState['EXTENSIONS_PATH'] = root;
});

afterAll(() => {
	cleanupExtensionFixtures();
});

describe('a confined server extension never reaches the full-authority import path', () => {
	it('registerEndpoints imports a plain endpoint but never a confined one', async () => {
		const instance = manager([
			endpointExtension('confined-endpoint', 'confined-endpoint', true),
			endpointExtension('control-endpoint', 'control-endpoint', false),
		]);

		await (instance as any).registerEndpoints();

		const diagnostics = (instance as any).getDiagnostics();

		expect(diagnostics.find((entry: any) => entry.name === 'control-endpoint')?.status).toBe('failed');
		// A full-authority extension carries no runtime marker.
		expect(diagnostics.find((entry: any) => entry.name === 'control-endpoint')?.runtime).toBeUndefined();
		expect(diagnostics.map((entry: any) => entry.name)).not.toContain('confined-endpoint');
	});

	it('registerHooks imports a plain hook but never a confined one', async () => {
		const instance = manager([
			hookExtension('confined-hook', 'confined-hook', true),
			hookExtension('control-hook', 'control-hook', false),
		]);

		await (instance as any).registerHooks();

		const diagnostics = (instance as any).getDiagnostics();

		expect(diagnostics.find((entry: any) => entry.name === 'control-hook')?.status).toBe('failed');
		expect(diagnostics.map((entry: any) => entry.name)).not.toContain('confined-hook');
	});

	it('registerOperations imports a plain operation but never a confined one', async () => {
		const instance = manager([
			operationExtension('confined-operation', 'confined-operation', true),
			operationExtension('control-operation', 'control-operation', false),
		]);

		await (instance as any).registerOperations();

		const diagnostics = (instance as any).getDiagnostics();

		expect(diagnostics.find((entry: any) => entry.name === 'control-operation')?.status).toBe('failed');
		expect(diagnostics.map((entry: any) => entry.name)).not.toContain('confined-operation');
	});

	it('registerBundles imports a plain bundle but never a confined one', async () => {
		const instance = manager([
			bundleExtension('confined-bundle', 'confined-bundle', true),
			bundleExtension('control-bundle', 'control-bundle', false),
		]);

		await (instance as any).registerBundles();

		const diagnostics = (instance as any).getDiagnostics();

		expect(diagnostics.find((entry: any) => entry.name === 'control-bundle')?.status).toBe('failed');
		expect(diagnostics.map((entry: any) => entry.name)).not.toContain('confined-bundle');
	});

	it('load computes the confined lane itself before registration', async () => {
		const instance = new ExtensionManager();
		const confined = endpointExtension('confined-endpoint', 'confined-endpoint', true);

		(instance as any).getExtensions = async () => [
			confined,
			endpointExtension('control-endpoint', 'control-endpoint', false),
		];

		await (instance as any).load();

		const diagnostics = (instance as any).getDiagnostics();

		expect(diagnostics.find((entry: any) => entry.name === 'control-endpoint')?.status).toBe('failed');
		expect(diagnostics.find((entry: any) => entry.name === 'confined-endpoint')?.status).toBe('loaded');
		expect((instance as any).confinedEligible.has(confined)).toBe(true);
	});
});

describe('full-authority extension settings threading', () => {
	const SUBJECT = 'cairncms-extension-threaded';
	const CONFIG_VAR = 'CAIRNCMS_EXT_THREADED_BILLING_KEY';
	const BUNDLE_SUBJECT = 'cairncms-extension-fa-bundle';
	const BUNDLE_CONFIG_VAR = 'CAIRNCMS_EXT_FA_BUNDLE_BILLING_KEY';

	const configDecl = { billing_key: { type: 'string', scope: 'global', secret: { source: 'config' } } } as any;

	function seedOwner(instance: ExtensionManager, subject: string) {
		(instance as any).settingsEligible = new Set([{ name: subject, settings: configDecl }]);
	}

	afterEach(() => {
		delete process.env[CONFIG_VAR];
		delete process.env[BUNDLE_CONFIG_VAR];
		delete (globalThis as any).__faBundleHookContext;
		delete (globalThis as any).__faBundleEndpointContext;
		delete (globalThis as any).__faBundleOperationContext;
		getFlowManager().clearOperations();
		vi.restoreAllMocks();
	});

	it('binds a hook context reader to the registering subject', async () => {
		process.env[CONFIG_VAR] = 'hook-secret';
		const instance = new ExtensionManager();
		seedOwner(instance, SUBJECT);

		let captured: any;

		(instance as any).registerHook((_register: any, context: any) => {
			captured = context;
		}, SUBJECT);

		expect(await captured.extensionSettings.get('billing_key')).toBe('hook-secret');
		expect(await captured.extensionSettings.get('undeclared')).toBeNull();
	});

	it('exposes a constructible WebSocketService through context.services while realtime is inactive', () => {
		const instance = new ExtensionManager();
		seedOwner(instance, SUBJECT);

		let ServiceClass: any;
		let created: unknown;
		let threw = false;

		(instance as any).registerHook((_register: any, context: any) => {
			ServiceClass = context.services.WebSocketService;

			try {
				created = new context.services.WebSocketService();
			} catch {
				threw = true;
			}
		}, SUBJECT);

		expect(ServiceClass).toBeTypeOf('function');
		expect(threw).toBe(false);
		expect(created).toBeInstanceOf(ServiceClass);
	});

	it('gives each schedule registration a distinct id derived from the schedule key', async () => {
		const instance = new ExtensionManager();
		seedOwner(instance, SUBJECT);
		scheduleCapture.ids.length = 0;

		(instance as any).registerHook(
			(register: any) => {
				register.schedule('* * * * *', async () => undefined);
				register.schedule('0 0 * * *', async () => undefined);
			},
			SUBJECT,
			'bundle-x:hook-a'
		);

		expect(scheduleCapture.ids).toEqual(['bundle-x:hook-a:0', 'bundle-x:hook-a:1']);
	});

	it('threads the live schedule-enabled gate into each registration, tracking the manager option without re-registering', () => {
		const instance = new ExtensionManager();
		(instance as any).options = { ...(instance as any).options, schedule: false };
		seedOwner(instance, SUBJECT);
		scheduleCapture.ids.length = 0;
		scheduleCapture.enabled.length = 0;

		(instance as any).registerHook(
			(register: any) => {
				register.schedule('* * * * *', async () => undefined);
			},
			SUBJECT,
			'bundle-x:hook-gate'
		);

		const gate = scheduleCapture.enabled[0];
		expect(typeof gate).toBe('function');
		expect(gate!()).toBe(false);

		(instance as any).options.schedule = true;
		expect(gate!()).toBe(true);
	});

	it('advances the schedule index even when a registration is invalid, so a correction does not renumber later hooks', async () => {
		const instance = new ExtensionManager();
		seedOwner(instance, SUBJECT);
		scheduleCapture.ids.length = 0;

		(instance as any).registerHook(
			(register: any) => {
				register.schedule('INVALID', async () => undefined);
				register.schedule('0 0 * * *', async () => undefined);
			},
			SUBJECT,
			'bundle-x:hook-a'
		);

		expect(scheduleCapture.ids).toEqual(['bundle-x:hook-a:0', 'bundle-x:hook-a:1']);
	});

	it('derives a qualified schedule identity for a bundle hook through registerBundles', async () => {
		const dir = path.join(root, 'schedule-bundle');
		mkdirSync(dir, { recursive: true });

		writeFileSync(
			path.join(dir, 'api.js'),
			"export default { hooks: [{ name: 'ticker', config: (register) => { register.schedule('* * * * *', async () => undefined); } }], endpoints: [], operations: [] };\n"
		);

		scheduleCapture.ids.length = 0;

		const bundle = bundleExtension('schedule-bundle', 'cairncms-schedule-bundle', false);
		const instance = manager([bundle]);

		await (instance as any).registerBundles();

		expect(scheduleCapture.ids).toEqual(['cairncms-schedule-bundle:ticker:0']);
	});

	it('rejects a bundle with two hook entries sharing a name, registering neither schedule', async () => {
		const dir = path.join(root, 'dup-hook-bundle');
		mkdirSync(dir, { recursive: true });

		writeFileSync(
			path.join(dir, 'api.js'),
			'export default { hooks: [' +
				"{ name: 'ticker', config: (register) => { register.schedule('* * * * *', async () => undefined); } }, " +
				"{ name: 'ticker', config: (register) => { register.schedule('0 0 * * *', async () => undefined); } }" +
				'], endpoints: [], operations: [] };\n'
		);

		scheduleCapture.ids.length = 0;

		const bundle = bundleExtension('dup-hook-bundle', 'cairncms-dup-hook-bundle', false);
		const instance = manager([bundle]);

		await (instance as any).registerBundles();

		expect(scheduleCapture.ids).toEqual([]);

		expect(
			(instance as any).getDiagnostics().find((entry: any) => entry.name === 'cairncms-dup-hook-bundle')?.status
		).toBe('failed');
	});

	it('binds an endpoint context reader to the registering subject', async () => {
		process.env[CONFIG_VAR] = 'endpoint-secret';
		const instance = new ExtensionManager();
		seedOwner(instance, SUBJECT);

		let captured: any;

		(instance as any).registerEndpoint(
			(_router: any, context: any) => {
				captured = context;
			},
			'threaded-endpoint',
			SUBJECT
		);

		expect(await captured.extensionSettings.get('billing_key')).toBe('endpoint-secret');
	});

	it('wraps an extension operation handler with a bound reader and leaves an internal one unwrapped', async () => {
		const flowManager = getFlowManager();
		const spy = vi.spyOn(flowManager, 'addOperation');
		const instance = new ExtensionManager();
		seedOwner(instance, SUBJECT);

		let captured: any;

		const handler = (_options: any, context: any) => {
			captured = context;
			return null;
		};

		(instance as any).registerOperation({ id: 'threaded-op-16-7', handler }, SUBJECT);

		const wrapped = spy.mock.calls.at(-1)![1] as any;
		expect(wrapped).not.toBe(handler);

		process.env[CONFIG_VAR] = 'operation-secret';
		await wrapped({}, { data: { fed: true }, accountability: null });

		expect(captured.data).toEqual({ fed: true });
		expect(await captured.extensionSettings.get('billing_key')).toBe('operation-secret');

		(instance as any).registerOperation({ id: 'internal-op-16-7', handler });
		expect(spy.mock.calls.at(-1)![1]).toBe(handler);
	});

	it('registers internal operations trusted and extension operations untrusted', () => {
		const flowManager = getFlowManager();
		const spy = vi.spyOn(flowManager, 'addOperation');
		const instance = new ExtensionManager();
		seedOwner(instance, SUBJECT);

		const handler = () => null;

		(instance as any).registerOperation({ id: 'trust-internal-16-7', handler });
		expect(spy.mock.calls.at(-1)![2]).toBe(true);

		(instance as any).registerOperation({ id: 'trust-extension-16-7', handler }, SUBJECT);
		expect(spy.mock.calls.at(-1)![2]).toBeFalsy();
	});

	it('binds bundle entry contexts to the bundle subject, not the entry name', async () => {
		process.env[BUNDLE_CONFIG_VAR] = 'bundle-secret';

		const dir = path.join(root, 'fa-bundle');
		mkdirSync(dir, { recursive: true });

		writeFileSync(
			path.join(dir, 'api.js'),
			'export default { hooks: [{ config: (_register, context) => { globalThis.__faBundleHookContext = context; } }], ' +
				"endpoints: [{ name: 'inner-endpoint', config: (_router, context) => { globalThis.__faBundleEndpointContext = context; } }], " +
				"operations: [{ config: { id: 'fa-bundle-op-16-7', handler: (_options, context) => { globalThis.__faBundleOperationContext = context; return null; } } }] };\n"
		);

		const flowManager = getFlowManager();
		const spy = vi.spyOn(flowManager, 'addOperation');

		const bundle = bundleExtension('fa-bundle', BUNDLE_SUBJECT, false);
		const instance = manager([bundle]);
		seedOwner(instance, BUNDLE_SUBJECT);

		await (instance as any).registerBundles();

		const hookContext = (globalThis as any).__faBundleHookContext;
		const endpointContext = (globalThis as any).__faBundleEndpointContext;

		expect(await hookContext.extensionSettings.get('billing_key')).toBe('bundle-secret');
		expect(await endpointContext.extensionSettings.get('billing_key')).toBe('bundle-secret');

		const registered = spy.mock.calls.find(([id]) => id === 'fa-bundle-op-16-7');
		expect(registered).toBeDefined();

		await (registered![1] as any)({}, { data: {}, accountability: null });

		const operationContext = (globalThis as any).__faBundleOperationContext;
		expect(await operationContext.extensionSettings.get('billing_key')).toBe('bundle-secret');
	});
});

describe('full-authority extension exceptions context', () => {
	const SUBJECT = 'cairncms-extension-exceptions';

	it('gives a hook the exception classes of the API and the shared package', () => {
		const instance = new ExtensionManager();

		let captured: any;

		(instance as any).registerHook((_register: any, context: any) => {
			captured = context;
		}, SUBJECT);

		const replaced = exceptionsContextKeys.filter((key) => captured.exceptions[key] !== exceptionsContextExports[key]);

		expect(Object.keys(captured.exceptions).sort()).toEqual(exceptionsContextKeys);
		expect(replaced).toEqual([]);
	});

	it('gives an endpoint the exception classes of the API and the shared package', () => {
		const instance = new ExtensionManager();

		let captured: any;

		(instance as any).registerEndpoint(
			(_router: any, context: any) => {
				captured = context;
			},
			'exceptions-endpoint',
			SUBJECT
		);

		const replaced = exceptionsContextKeys.filter((key) => captured.exceptions[key] !== exceptionsContextExports[key]);

		expect(Object.keys(captured.exceptions).sort()).toEqual(exceptionsContextKeys);
		expect(replaced).toEqual([]);
	});
});

describe('an extension operation that claims a built-in id', () => {
	const reserved = { code: 'OPERATION_RESERVED', detail: 'the operation id "log" belongs to a built-in operation' };

	afterEach(() => {
		getFlowManager().clearOperations();
		getFlowManager().clearConfinedOperations();
		vi.restoreAllMocks();
	});

	function writeOperation(dir: string, id: string, commonjs = false): void {
		const full = path.join(root, dir);
		mkdirSync(full, { recursive: true });
		if (commonjs) writeFileSync(path.join(full, 'package.json'), JSON.stringify({ type: 'commonjs' }));
		const config = `{ id: ${JSON.stringify(id)}, handler: () => ({ ran: ${JSON.stringify(dir)} }) }`;

		writeFileSync(
			path.join(full, 'api.js'),
			commonjs ? `module.exports = ${config};\n` : `export default ${config};\n`
		);
	}

	function writeBundle(dir: string, operations: { name: string; id: string }[], extras = ''): void {
		const full = path.join(root, dir);
		mkdirSync(full, { recursive: true });

		const entries = operations
			.map(({ name, id }) => {
				const [entry, operation] = [JSON.stringify(name), JSON.stringify(id)];
				return `{ name: ${entry}, config: { id: ${operation}, handler: () => ({ ran: ${entry} }) } }`;
			})
			.join(', ');

		writeFileSync(
			path.join(full, 'api.js'),
			`export default { hooks: [], endpoints: [], ${extras} operations: [${entries}] };\n`
		);
	}

	function bundle(dir: string, entries: { type: string; name: string }[]): Extension {
		return {
			path: path.join(root, dir),
			name: dir,
			type: 'bundle',
			entrypoint: { app: 'app.js', api: 'api.js' },
			entries,
			local: true,
		} as Extension;
	}

	// The mocked readdir skips built-in operation discovery.
	async function loadedManager(extensions: Extension[]): Promise<ExtensionManager> {
		const instance = new ExtensionManager();
		(instance as any).getExtensions = async () => extensions;
		const registerOperations = (instance as any).registerOperations.bind(instance);

		(instance as any).registerOperations = async () => {
			getFlowManager().addOperation('log', () => ({ ran: 'built-in' }), true);
			await registerOperations();
		};

		await (instance as any).load();
		return instance;
	}

	function runStep(type: string): Promise<unknown> {
		const flow = {
			id: 'f',
			name: 'f',
			status: 'active',
			trigger: 'webhook',
			accountability: null,
			options: { method: 'POST', return: '$last', async: false },
			operation: { id: 'op-x', key: 'step', type, options: {}, resolve: null, reject: null },
		};

		return (getFlowManager() as any).executeFlow(
			flow,
			{},
			{ accountability: null, database: {}, schema: { collections: {}, relations: [] } }
		);
	}

	const rowFor = (instance: ExtensionManager, name: string) =>
		(instance as any).getDiagnostics().find((row: any) => row.name === name);

	it('refuses a standalone operation with a built-in id, keeps the built-in, and registers one with its own id', async () => {
		writeOperation('claim-log', 'log');
		writeOperation('own-op', 'own-op-id');
		const warn = vi.spyOn(logger, 'warn');

		const instance = await loadedManager([
			operationExtension('claim-log', 'claim-log', false),
			operationExtension('own-op', 'own-op', false),
		]);

		expect(rowFor(instance, 'claim-log')).toMatchObject({ status: 'failed', reason: reserved });
		expect(rowFor(instance, 'own-op').status).toBe('loaded');

		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('Couldn\'t register operation "claim-log": OPERATION_RESERVED')
		);

		expect(getFlowManager().hasBuiltinOperation('log')).toBe(true);
		expect(getFlowManager().hasBuiltinOperation('own-op-id')).toBe(false);
		expect(await runStep('log')).toEqual({ ran: 'built-in' });
		expect(await runStep('own-op-id')).toEqual({ ran: 'own-op' });
	});

	it('refuses only the bundle operation entry that claims a built-in id, while its siblings register', async () => {
		writeBundle(
			'mixed-bundle',
			[
				{ name: 'mixed-own', id: 'mixed-own-id' },
				{ name: 'mixed-claim', id: 'log' },
			],
			"hooks: [{ name: 'mixed-hook', config: () => undefined }], endpoints: [{ name: 'mixed-endpoint', config: () => undefined }],"
		);

		const instance = await loadedManager([
			bundle('mixed-bundle', [
				{ type: 'hook', name: 'mixed-hook' },
				{ type: 'endpoint', name: 'mixed-endpoint' },
				{ type: 'operation', name: 'mixed-own' },
				{ type: 'operation', name: 'mixed-claim' },
			]),
		]);

		expect(rowFor(instance, 'mixed-bundle')).toMatchObject({
			status: 'partial',
			entries: [
				{ name: 'mixed-hook', type: 'hook', status: 'loaded' },
				{ name: 'mixed-endpoint', type: 'endpoint', status: 'loaded' },
				{ name: 'mixed-own', type: 'operation', status: 'loaded' },
				{ name: 'mixed-claim', type: 'operation', status: 'failed', reason: reserved },
			],
		});

		expect((instance as any).registeredEndpointRoutes.has('mixed-endpoint')).toBe(true);
		expect(await runStep('log')).toEqual({ ran: 'built-in' });
		expect(await runStep('mixed-own-id')).toEqual({ ran: 'mixed-own' });
	});

	it('keeps every manifest entry when the only server entry is refused, naming the id an entry claimed', async () => {
		writeBundle('panel-bundle', [{ name: 'audit-log', id: 'log' }]);

		const instance = await loadedManager([
			bundle('panel-bundle', [
				{ type: 'interface', name: 'audit-panel' },
				{ type: 'operation', name: 'audit-log' },
			]),
		]);

		const row = rowFor(instance, 'panel-bundle');

		expect(row.status).toBe('failed');
		expect(row.reason).toBeUndefined();

		expect(row.entries).toEqual([
			{ name: 'audit-panel', type: 'interface' },
			{ name: 'audit-log', type: 'operation', status: 'failed', reason: reserved },
		]);
	});

	it('records a bundle whose entries all register as it did before', async () => {
		writeBundle('clean-bundle', [{ name: 'clean-op', id: 'clean-op-id' }]);

		const instance = await loadedManager([
			bundle('clean-bundle', [
				{ type: 'interface', name: 'clean-panel' },
				{ type: 'operation', name: 'clean-op' },
			]),
		]);

		expect(rowFor(instance, 'clean-bundle')).toEqual({
			name: 'clean-bundle',
			type: 'bundle',
			local: true,
			status: 'loaded',
			entries: [
				{ name: 'clean-panel', type: 'interface' },
				{ name: 'clean-op', type: 'operation' },
			],
		});
	});

	it('records both registrations when two operations share an entry name, and runs the permitted one', async () => {
		writeBundle('twin-bundle', [
			{ name: 'report', id: 'report-id' },
			{ name: 'report', id: 'log' },
		]);

		const instance = await loadedManager([bundle('twin-bundle', [{ type: 'operation', name: 'report' }])]);

		expect(rowFor(instance, 'twin-bundle')).toMatchObject({
			status: 'partial',
			entries: [
				{ name: 'report', type: 'operation', status: 'loaded' },
				{ name: 'report', type: 'operation', status: 'failed', reason: reserved },
			],
		});

		expect(await runStep('report-id')).toEqual({ ran: 'report' });
		expect(await runStep('log')).toEqual({ ran: 'built-in' });
	});

	it('never reports a manifest entry that the built artifact does not register', async () => {
		writeBundle('stale-bundle', [{ name: 'audit-log', id: 'log' }]);

		const instance = await loadedManager([
			bundle('stale-bundle', [
				{ type: 'endpoint', name: 'stale-endpoint' },
				{ type: 'operation', name: 'audit-log' },
			]),
		]);

		expect(rowFor(instance, 'stale-bundle')).toMatchObject({
			status: 'failed',
			entries: [
				{ name: 'stale-endpoint', type: 'endpoint' },
				{ name: 'audit-log', type: 'operation', status: 'failed', reason: reserved },
			],
		});

		expect(rowFor(instance, 'stale-bundle').entries[0]).not.toHaveProperty('status');
	});

	it('names a refused bundle operation without an entry name by its operation id', async () => {
		const full = path.join(root, 'unnamed-bundle');
		mkdirSync(full, { recursive: true });

		writeFileSync(
			path.join(full, 'api.js'),
			"export default { hooks: [], endpoints: [], operations: [{ config: { id: 'log', handler: () => ({ ran: 'unnamed' }) } }] };\n"
		);

		const warn = vi.spyOn(logger, 'warn');
		const instance = await loadedManager([bundle('unnamed-bundle', [{ type: 'operation', name: 'log' }])]);

		expect(rowFor(instance, 'unnamed-bundle')).toMatchObject({
			status: 'failed',
			entries: [{ name: 'log', type: 'operation', status: 'failed', reason: reserved }],
		});

		expect(rowFor(instance, 'unnamed-bundle').entries).toHaveLength(1);

		expect(warn).toHaveBeenCalledWith(
			'Couldn\'t register operation "log" of bundle "unnamed-bundle": OPERATION_RESERVED the operation id "log" belongs to a built-in operation'
		);

		expect(await runStep('log')).toEqual({ ran: 'built-in' });
	});

	it('keeps an extension-provided entry name from adding lines to the refusal warning', async () => {
		writeBundle('noisy-bundle', [{ name: 'audit\nlog', id: 'log' }]);
		const warn = vi.spyOn(logger, 'warn');

		await loadedManager([bundle('noisy-bundle', [{ type: 'operation', name: 'audit\nlog' }])]);

		const refusals = warn.mock.calls
			.map(([message]) => String(message))
			.filter((message) => message.includes('noisy-bundle'));

		expect(refusals).toEqual([
			'Couldn\'t register operation "audit?log" of bundle "noisy-bundle": OPERATION_RESERVED the operation id "log" belongs to a built-in operation',
		]);
	});

	it('refuses the claim again after a reload and keeps running the built-in', async () => {
		writeOperation('reload-claim', 'log');
		const instance = await loadedManager([operationExtension('reload-claim', 'reload-claim', false)]);

		await (instance as any).unload();
		await (instance as any).load();

		expect(rowFor(instance, 'reload-claim')).toMatchObject({ status: 'failed', reason: reserved });
		expect(await runStep('log')).toEqual({ ran: 'built-in' });
	});

	// Vitest bypasses Node's CommonJS cache for this fixture.
	it("tracks a refused operation's file, so the unload can evict it", async () => {
		writeOperation('cjs-claim', 'log', true);
		const instance = await loadedManager([operationExtension('cjs-claim', 'cjs-claim', false)]);

		expect(rowFor(instance, 'cjs-claim')).toMatchObject({ status: 'failed', reason: reserved });

		expect((instance as any).apiExtensions).toContainEqual({
			path: path.join(root, 'cjs-claim', 'api.js'),
		});
	});
});
