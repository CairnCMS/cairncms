import type {
	Accountability,
	ActionHandler,
	FilterHandler,
	Flow,
	Operation,
	OperationHandler,
	SchemaOverview,
} from '@cairncms/types';
import {
	Action,
	acceptsFlowSecrets,
	CORE_OPERATIONS,
	extensionOperationMetadata,
	readStoredFlowSecrets,
	type OperationMetadata,
	type StoredFlowSecrets,
} from '@cairncms/constants';
import { applyOptionsData, isValidJSON, parseJSON, toArray } from '@cairncms/utils';
import type { Knex } from 'knex';
import { isPlainObject, omit, pick } from 'lodash-es';
import { get } from 'micromustache';
import { scheduleSynchronizedJob } from './utils/schedule.js';
import getDatabase from './database/index.js';
import emitter from './emitter.js';
import env from './env.js';
import { createExtensionExceptions } from './extensions/exceptions-context.js';
import { EMPTY_EXTENSION_SETTINGS_READER } from './extensions/extension-settings-reader.js';
import { BaseException, FailedValidationException, ForbiddenException } from '@cairncms/exceptions';
import logger from './logger.js';
import { getMessenger } from './messenger.js';
import { ActivityService } from './services/activity.js';
import { AuthorizationService } from './services/authorization.js';
import * as services from './services/index.js';
import { FlowsService } from './services/flows.js';
import { decryptOperationOptions, findUnencryptedSecretOptions } from './services/operation-option-secrets.js';
import {
	classifyStoredQueryColumn,
	readStoredTargets,
	type StoredQuery,
	type StoredTargets,
} from './utils/operation-targets.js';
import {
	classifyStoredFlowSecretsColumn,
	flowSecretSentForms,
	omitFlowSecrets,
	resolveFlowSecrets,
	withFlowSecretValues,
	type ResolvedFlowSecret,
} from './utils/flow-secrets.js';
import { safeLogFragment } from './utils/safe-log-fragment.js';
import { RevisionsService } from './services/revisions.js';
import type { EventHandler } from './types/index.js';
import { constructFlowTree } from './utils/construct-flow-tree.js';
import { getSchema } from './utils/get-schema.js';
import { JobQueue } from './utils/job-queue.js';
import { mapValuesDeep } from './utils/map-values-deep.js';
import { collectSensitiveValues, collectSensitiveValuesExhaustive, redactSensitive } from './utils/redact-sensitive.js';
import type { ConfinedOperationResult } from './extensions/confined/operation.js';

/**
 * Confined execution returns redaction values alongside its outcome. Declared
 * reference keys also redact malformed or nested secret values from revisions.
 */
export interface ConfinedOperationDescriptor {
	run: (params: {
		operationId: string;
		options: Record<string, unknown>;
		input: unknown;
		accountability: Accountability | null;
		/** The run's redactor, for the host to apply to each log entry the step writes. */
		redactLog: (value: unknown) => unknown;
	}) => Promise<ConfinedOperationResult>;
	referenceKeys: string[];
}

let flowManager: FlowManager | undefined;

export type Step = {
	operation: string;
	key: string;
	status: 'resolve' | 'reject' | 'unknown';
	options: Record<string, any> | null;
};

export function buildRevisionData(
	steps: ReadonlyArray<Step>,
	keyedData: Record<string, unknown>,
	extraSensitiveValues: ReadonlyArray<string> = [],
	extraSensitiveKeys: ReadonlySet<string> = new Set()
): { steps: ReadonlyArray<Step>; data: Record<string, unknown> } {
	const revisionData = omit(keyedData, '$accountability.permissions');
	const sensitiveValues = collectSensitiveValues(revisionData);

	for (const value of extraSensitiveValues) sensitiveValues.add(value);
	for (const value of collectEnvValues(keyedData)) sensitiveValues.add(value);

	// The redactor expects lowercase keys, including camelCase extension option names.
	const sensitiveKeys = new Set([...extraSensitiveKeys].map((key) => key.toLowerCase()));

	return {
		steps: redactSensitive(steps, sensitiveValues, sensitiveKeys),
		data: redactSensitive(revisionData, sensitiveValues, sensitiveKeys) as Record<string, unknown>,
	};
}

export function getFlowManager(): FlowManager {
	if (flowManager) {
		return flowManager;
	}

	flowManager = new FlowManager();

	return flowManager;
}

const REDACTING_BUILTIN_OPERATION_TYPES = new Set(['log', 'exec']);

const TARGETING_BUILTIN_OPERATION_TYPES = new Set(['item-read', 'item-update', 'item-delete']);

const CORE_OPERATION_METADATA = new Map(CORE_OPERATIONS.map((entry) => [entry.id, entry]));

const FLOW_SECRET_BUILTIN_OPERATION_METADATA = new Map(
	CORE_OPERATIONS.filter(acceptsFlowSecrets).map((entry) => [entry.id, entry])
);

const CHILD_FLOW_BUILTIN_OPERATION_TYPES = new Set(['trigger']);

const REDACTION_SCOPE_KEY = 'flowRedactionScope';

/** `clientErrorValues` holds short values learned from sensitive keys, which only client errors redact. */
type RunRedaction = {
	values: readonly string[];
	keys: ReadonlySet<string>;
	clientErrorValues: ReadonlySet<string>;
};

type StepRedaction = { values: string[]; keys: string[]; clientErrorValues?: string[] };

type RedactionScopeContents = {
	inherited: RunRedaction;
	returned: { values: Set<string>; keys: Set<string>; clientErrorValues: Set<string> };
};

// Module-private, so a handler holding a scope can pass it to a child run but never read it.
const redactionScopes = new WeakMap<object, RedactionScopeContents>();

/** A run's own sinks learn values by key name, but the other run may hold them under any name. */
function withValuesLearnedByKey(keyedData: Record<string, unknown>, run: RunRedaction): RunRedaction {
	return {
		values: [...run.values, ...collectSensitiveValues(keyedData)],
		keys: new Set(run.keys),
		clientErrorValues: new Set([...run.clientErrorValues, ...collectSensitiveValuesExhaustive(keyedData)]),
	};
}

function createRedactionScope(keyedData: Record<string, unknown>, run: RunRedaction): object {
	const scope = Object.freeze(Object.create(null) as object);

	redactionScopes.set(scope, {
		inherited: withValuesLearnedByKey(keyedData, run),
		returned: { values: new Set(), keys: new Set(), clientErrorValues: new Set() },
	});

	return scope;
}

function readRedactionScope(context: Record<string, unknown>): RedactionScopeContents | undefined {
	const scope = context[REDACTION_SCOPE_KEY];
	return typeof scope === 'object' && scope !== null ? redactionScopes.get(scope) : undefined;
}

function returnToParentScope(
	parentScope: RedactionScopeContents,
	keyedData: Record<string, unknown>,
	run: RunRedaction
): void {
	const learned = withValuesLearnedByKey(keyedData, run);

	for (const value of learned.values) parentScope.returned.values.add(value);
	for (const key of learned.keys) parentScope.returned.keys.add(key);
	for (const value of learned.clientErrorValues) parentScope.returned.clientErrorValues.add(value);
}

function toStepRedaction(
	flowSecretValues: readonly string[],
	childScope: object | undefined
): { redaction?: StepRedaction } {
	const returned = childScope === undefined ? undefined : redactionScopes.get(childScope)?.returned;
	const values = [...flowSecretValues, ...(returned?.values ?? [])];
	const keys = [...(returned?.keys ?? [])];
	const clientErrorValues = [...(returned?.clientErrorValues ?? [])];

	if (values.length === 0 && keys.length === 0 && clientErrorValues.length === 0) return {};

	return { redaction: { values, keys, clientErrorValues } };
}

type Rejection = { status: number; code: string; message: string; extensions?: Record<string, unknown> };

type StepFailure = { data: unknown; rejection?: Rejection[] };

function toRejection(error: BaseException): Rejection {
	const rejection: Rejection = { status: error.status, code: error.code, message: error.message };

	// Validation details name only the field and rule type, never the submitted value.
	if (error instanceof FailedValidationException) {
		const { field, type } = error.extensions;
		rejection.extensions = type === undefined ? { field } : { field, type };
	}

	return rejection;
}

/** Only thrown BaseExceptions supply the status and code forwarded by a blocking flow. */
function toStepFailure(error: unknown): StepFailure {
	if (error instanceof BaseException) {
		return {
			data: { message: error.message, code: error.code, extensions: error.extensions, status: error.status },
			rejection: [toRejection(error)],
		};
	}

	// Item validation throws its failures as an array.
	if (Array.isArray(error) && error.length > 0 && error.every((entry) => entry instanceof BaseException)) {
		return { data: error, rejection: error.map(toRejection) };
	}

	if (error instanceof Error) return { data: { message: error.message } };
	if (typeof error === 'string') return { data: isValidJSON(error) ? parseJSON(error) : error };
	return { data: error ?? null };
}

function collectLeafValues(value: unknown, out: string[], seen: WeakSet<object>): void {
	if (typeof value === 'string') {
		if (value.trim().length > 0) out.push(value);
		return;
	}

	if (typeof value === 'number') {
		out.push(String(value));
		return;
	}

	if (value === null || typeof value !== 'object' || seen.has(value)) return;

	seen.add(value);

	if (Array.isArray(value)) {
		for (const item of value) collectLeafValues(item, out, seen);
	} else if (isPlainObject(value)) {
		for (const item of Object.values(value as Record<string, unknown>)) collectLeafValues(item, out, seen);
	}
}

// Only JSON-compatible containers contribute leaves. A JavaScript config may expose cyclic or
// non-data objects.
function collectEnvValues(keyedData: Record<string, unknown>): string[] {
	const flowEnv = keyedData['$env'];
	if (!isPlainObject(flowEnv)) return [];

	const values: string[] = [];
	const seen = new WeakSet<object>();
	for (const value of Object.values(flowEnv as Record<string, unknown>)) collectLeafValues(value, values, seen);
	return values;
}

function buildFlowLogRedactor(
	keyedData: Record<string, unknown>,
	accumulatedRedaction: RunRedaction
): (value: unknown) => unknown {
	const sensitiveValues = new Set([
		...collectSensitiveValues(keyedData),
		...collectEnvValues(keyedData),
		...accumulatedRedaction.values,
	]);

	const sensitiveKeys = new Set([...accumulatedRedaction.keys].map((key) => key.toLowerCase()));

	return (value) => redactSensitive(value, sensitiveValues, sensitiveKeys);
}

// HTTP middleware cannot see flow-only secrets, including short values under sensitive keys.
function buildClientErrorRedactor(
	keyedData: Record<string, unknown>,
	accumulatedRedaction: RunRedaction
): (value: unknown) => unknown {
	const sensitiveValues = new Set([
		...collectSensitiveValuesExhaustive(keyedData),
		...collectEnvValues(keyedData),
		...accumulatedRedaction.values,
		...accumulatedRedaction.clientErrorValues,
	]);

	const sensitiveKeys = new Set([...accumulatedRedaction.keys].map((key) => key.toLowerCase()));

	return (value) => redactSensitive(value, sensitiveValues, sensitiveKeys);
}

type TriggerHandler = {
	id: string;
	events: EventHandler[];
};

const TRIGGER_KEY = '$trigger';
const ACCOUNTABILITY_KEY = '$accountability';
const LAST_KEY = '$last';
const ENV_KEY = '$env';

class FlowManager {
	private isLoaded = false;

	// A Map, not a plain object, so an operation type that collides with an inherited
	// object key (constructor, __proto__) cannot be misread as a registered handler.
	private operations: Map<string, { handler: OperationHandler; trusted: boolean }> = new Map();

	// Confined operation descriptors, keyed by operation type. A null value marks an
	// ambiguous type declared by more than one confined operation, which runs neither.
	private confinedOperations: Map<string, ConfinedOperationDescriptor | null> = new Map();

	// Keyed by the loaded tree node, so a run that started before a reload keeps its own definition's answer.
	private savedQueries: WeakMap<Operation, StoredQuery> = new WeakMap();
	private savedFlowSecrets: WeakMap<Operation, StoredFlowSecrets> = new WeakMap();

	private triggerHandlers: TriggerHandler[] = [];
	private operationFlowHandlers: Record<string, any> = {};
	private webhookFlowHandlers: Record<string, any> = {};

	private reloadQueue: JobQueue;

	constructor() {
		this.reloadQueue = new JobQueue();

		const messenger = getMessenger();

		messenger.subscribe('flows', (event) => {
			if (event['type'] === 'reload') {
				this.reloadQueue.enqueue(async () => {
					if (this.isLoaded) {
						await this.unload();
						await this.load();
					} else {
						logger.warn('Flows have to be loaded before they can be reloaded');
					}
				});
			}
		});
	}

	public async initialize(): Promise<void> {
		if (!this.isLoaded) {
			await this.load();
		}
	}

	public async reload(): Promise<void> {
		const messenger = getMessenger();

		messenger.publish('flows', { type: 'reload' });
	}

	public addOperation(id: string, operation: OperationHandler, trusted = false): void {
		this.operations.set(id, { handler: operation, trusted });
	}

	public clearOperations(): void {
		this.operations.clear();
	}

	public addConfinedOperation(id: string, descriptor: ConfinedOperationDescriptor): void {
		// A second descriptor for the same id is ambiguous: the type runs neither, so an
		// operator can never be silently routed to one of two operations sharing an id.
		this.confinedOperations.set(id, this.confinedOperations.has(id) ? null : descriptor);
	}

	public markConfinedOperationAmbiguous(id: string): void {
		// The loader resolved a duplicate id and registered none of its descriptors, so
		// the id is recorded ambiguous here too. A flow referencing it then takes the
		// sanitized reject path rather than the missing-operation unknown path.
		this.confinedOperations.set(id, null);
	}

	public hasConfinedOperation(id: string): boolean {
		return this.confinedOperations.has(id);
	}

	public hasOperation(id: string): boolean {
		return this.operations.has(id);
	}

	/** Only the built-in loader registers handlers as trusted. */
	public hasBuiltinOperation(id: string): boolean {
		return this.operations.get(id)?.trusted === true;
	}

	/** Resolves in the same order as `executeOperation`, so the metadata describes the handler a step would run. */
	public getOperationMetadata(id: string): OperationMetadata | undefined {
		const entry = this.operations.get(id);

		if (this.confinedOperations.has(id)) {
			const descriptor = this.confinedOperations.get(id);
			if (entry !== undefined || !descriptor) return undefined;
			return extensionOperationMetadata(id, descriptor.referenceKeys);
		}

		if (entry === undefined) return undefined;
		if (!entry.trusted) return extensionOperationMetadata(id);

		const core = CORE_OPERATION_METADATA.get(id);

		// Entries share input objects, so a caller's edit would otherwise reach every later lookup.
		return core ? structuredClone(core) : { ...extensionOperationMetadata(id), source: 'core' };
	}

	public listOperationMetadata(): OperationMetadata[] {
		const ids = new Set([...this.operations.keys(), ...this.confinedOperations.keys()]);

		return [...ids]
			.sort()
			.map((id) => this.getOperationMetadata(id))
			.filter((metadata): metadata is OperationMetadata => metadata !== undefined);
	}

	public clearConfinedOperations(): void {
		this.confinedOperations.clear();
	}

	public async runOperationFlow(id: string, data: unknown, context: Record<string, unknown>): Promise<unknown> {
		if (readRedactionScope(context) === undefined) {
			throw new Error("A flow started by Trigger Flow needs its parent run's redaction scope.");
		}

		if (!(id in this.operationFlowHandlers)) {
			logger.warn(`Couldn't find operation triggered flow with id "${id}"`);
			return null;
		}

		const handler = this.operationFlowHandlers[id];

		return handler(data, context);
	}

	public async runWebhookFlow(
		id: string,
		data: unknown,
		context: Record<string, unknown>
	): Promise<{ result: unknown; cacheEnabled: boolean }> {
		if (!(id in this.webhookFlowHandlers)) {
			logger.warn(`Couldn't find webhook or manual triggered flow with id "${id}"`);
			throw new ForbiddenException();
		}

		const handler = this.webhookFlowHandlers[id];

		return handler(data, context);
	}

	private bindSavedClassifications(
		root: Operation | null,
		queries: ReadonlyMap<string, StoredQuery>,
		flowSecrets: ReadonlyMap<string, StoredFlowSecrets>
	): void {
		const pending = root ? [root] : [];
		const seen = new Set<Operation>();

		while (pending.length > 0) {
			const node = pending.pop()!;
			if (seen.has(node)) continue;
			seen.add(node);

			const savedQuery = queries.get(node.id);
			if (savedQuery !== undefined) this.savedQueries.set(node, savedQuery);

			const savedFlowSecrets = flowSecrets.get(node.id);
			if (savedFlowSecrets !== undefined) this.savedFlowSecrets.set(node, savedFlowSecrets);

			if (node.resolve) pending.push(node.resolve);
			if (node.reject) pending.push(node.reject);
		}
	}

	private async load(): Promise<void> {
		const database = getDatabase();
		const flowsService = new FlowsService({ knex: database, schema: await getSchema() });

		const flows = await flowsService.readByQuery({
			filter: { status: { _eq: 'active' } },
			fields: ['*', 'operations.*'],
			limit: -1,
		});

		// The generic read masks secret operation options, so the runtime restores them
		// through this internal load, the only reveal path. Envelopes stay encrypted in
		// memory until the confined execution decrypts its declared keys.
		const storedOptions = new Map<string, unknown>();
		const savedQueries = new Map<string, StoredQuery>();
		const savedFlowSecrets = new Map<string, StoredFlowSecrets>();

		for (const row of await database.select('id', 'type', 'options').from('directus_operations')) {
			let options: unknown;

			try {
				options = typeof row.options === 'string' ? parseJSON(row.options) : row.options;
			} catch {
				// Keep the masked read value if the stored options cannot be parsed.
				continue;
			}

			storedOptions.set(row.id, options);

			if (TARGETING_BUILTIN_OPERATION_TYPES.has(row.type))
				savedQueries.set(row.id, classifyStoredQueryColumn(row.options));

			const flowSecretMetadata = FLOW_SECRET_BUILTIN_OPERATION_METADATA.get(row.type);

			if (flowSecretMetadata !== undefined)
				savedFlowSecrets.set(row.id, classifyStoredFlowSecretsColumn(flowSecretMetadata, row.options));

			for (const key of findUnencryptedSecretOptions(row.type, options)) {
				logger.warn(
					`Operation "${safeLogFragment(
						row.id
					)}" holds an unencrypted value under its declared secret option "${safeLogFragment(
						key
					)}"; it will not run until the option is saved again`
				);
			}
		}

		for (const flow of flows) {
			for (const operation of flow['operations'] ?? []) {
				if (storedOptions.has(operation.id)) {
					operation.options = storedOptions.get(operation.id) as Record<string, any>;
				}
			}
		}

		const flowTrees = flows.map((flow) => constructFlowTree(flow));

		for (const flow of flowTrees) this.bindSavedClassifications(flow.operation, savedQueries, savedFlowSecrets);

		for (const flow of flowTrees) {
			if (flow.trigger === 'event') {
				let events: string[] = [];

				if (flow.options?.['scope']) {
					events = toArray(flow.options['scope'])
						.map((scope: string) => {
							if (['items.create', 'items.update', 'items.delete'].includes(scope)) {
								if (!flow.options?.['collections']) return [];

								return toArray(flow.options['collections']).map((collection: string) => {
									if (collection.startsWith('directus_')) {
										const action = scope.split('.')[1];
										return collection.substring(9) + '.' + action;
									}

									return `${collection}.${scope}`;
								});
							}

							return scope;
						})
						.flat();
				}

				if (flow.options['type'] === 'filter') {
					const handler: FilterHandler = (payload, meta, context) =>
						this.executeFlow(
							flow,
							{ payload, ...meta },
							{
								accountability: context['accountability'],
								database: context['database'],
								getSchema: context['schema'] ? () => context['schema'] : getSchema,
							}
						);

					events.forEach((event) => emitter.onFilter(event, handler));

					this.triggerHandlers.push({
						id: flow.id,
						events: events.map((event) => ({ type: 'filter', name: event, handler })),
					});
				} else if (flow.options['type'] === 'action') {
					const handler: ActionHandler = (meta, context) =>
						this.executeFlow(flow, meta, {
							accountability: context['accountability'],
							database: getDatabase(),
							getSchema: context['schema'] ? () => context['schema'] : getSchema,
						});

					events.forEach((event) => emitter.onAction(event, handler));

					this.triggerHandlers.push({
						id: flow.id,
						events: events.map((event) => ({ type: 'action', name: event, handler })),
					});
				}
			} else if (flow.trigger === 'schedule') {
				const job = scheduleSynchronizedJob(flow.id, flow.options['cron'], async () => {
					await this.executeFlow(flow);
				});

				if (job) {
					this.triggerHandlers.push({ id: flow.id, events: [{ type: flow.trigger, job }] });
				}
			} else if (flow.trigger === 'operation') {
				const handler = (data: unknown, context: Record<string, unknown>) => this.executeFlow(flow, data, context);

				this.operationFlowHandlers[flow.id] = handler;
			} else if (flow.trigger === 'webhook') {
				const method = flow.options?.['method'] ?? 'GET';

				const handler = async (data: unknown, context: Record<string, unknown>) => {
					let cacheEnabled = true;

					if (method === 'GET') {
						cacheEnabled = flow.options['cacheEnabled'] !== false;
					}

					if (flow.options['async']) {
						this.executeFlow(flow, data, context);
						return { result: undefined, cacheEnabled };
					} else {
						return { result: await this.executeFlow(flow, data, context), cacheEnabled };
					}
				};

				flow.options['return'] = flow.options['return'] ?? '$last';

				this.webhookFlowHandlers[`${method}-${flow.id}`] = handler;
			} else if (flow.trigger === 'manual') {
				const handler = async (data: unknown, context: Record<string, unknown>) => ({
					result: await this._runManualFlow(flow, data, context),
					cacheEnabled: true,
				});

				flow.options['return'] = '$last';

				this.webhookFlowHandlers[`POST-${flow.id}`] = handler;
			}
		}

		this.isLoaded = true;
	}

	private async unload(): Promise<void> {
		for (const trigger of this.triggerHandlers) {
			for (const event of trigger.events) {
				switch (event.type) {
					case 'filter':
						emitter.offFilter(event.name, event.handler);
						break;
					case 'action':
						emitter.offAction(event.name, event.handler);
						break;
					case 'schedule':
						await event.job.stop();
						break;
				}
			}
		}

		this.triggerHandlers = [];
		this.operationFlowHandlers = {};
		this.webhookFlowHandlers = {};

		this.isLoaded = false;
	}

	private async _runManualFlow(flow: Flow, data: unknown, context: Record<string, unknown>): Promise<unknown> {
		const accountability = context['accountability'] as Accountability | null | undefined;
		const schema = context['schema'] as SchemaOverview;

		if (!accountability || !accountability.user) {
			throw new ForbiddenException();
		}

		const enabledCollections = (flow.options?.['collections'] as string[] | undefined) ?? [];
		const body = ((data as Record<string, any> | undefined)?.['body'] ?? {}) as Record<string, any>;
		const targetCollection = body['collection'] as string | undefined;
		const keys = body['keys'];

		if (!targetCollection) {
			logger.warn(`Manual trigger requires "collection" to be specified in the payload`);
			throw new ForbiddenException();
		}

		if (enabledCollections.length === 0) {
			logger.warn(`There is no collections configured for this manual trigger`);
			throw new ForbiddenException();
		}

		if (!enabledCollections.includes(targetCollection)) {
			logger.warn(`Specified collection must be one of: ${enabledCollections.join(', ')}.`);
			throw new ForbiddenException();
		}

		const authorizationService = new AuthorizationService({ accountability, knex: getDatabase(), schema });

		if (Array.isArray(keys) && keys.length > 0) {
			await authorizationService.checkAccess('read', targetCollection, keys);
		} else if (flow.options?.['requireSelection'] === false) {
			if (accountability.admin !== true) {
				const hasCollectionRead = accountability.permissions?.some(
					(perm) => perm.collection === targetCollection && perm.action === 'read'
				);

				if (!hasCollectionRead) throw new ForbiddenException();
			}
		} else {
			throw new ForbiddenException();
		}

		if (flow.options['async']) {
			this.executeFlow(flow, data, context);
			return undefined;
		}

		return this.executeFlow(flow, data, context);
	}

	private async executeFlow(flow: Flow, data: unknown = null, context: Record<string, unknown> = {}): Promise<unknown> {
		const database = (context['database'] as Knex) ?? getDatabase();
		const schema = (context['schema'] as SchemaOverview) ?? (await getSchema({ database }));

		const keyedData: Record<string, unknown> = {
			[TRIGGER_KEY]: data,
			[LAST_KEY]: data,
			[ACCOUNTABILITY_KEY]: context?.['accountability'] ?? null,
			[ENV_KEY]: omitFlowSecrets(pick(env, env['FLOWS_ENV_ALLOW_LIST'] ? toArray(env['FLOWS_ENV_ALLOW_LIST']) : [])),
		};

		let nextOperation = flow.operation;
		let lastOperationStatus: 'resolve' | 'reject' | 'unknown' = 'unknown';
		let lastRejection: Rejection[] | undefined;

		const steps: Step[] = [];
		const parentScope = readRedactionScope(context);
		const stepContext = omit(context, REDACTION_SCOPE_KEY);
		const runRedactionValues: string[] = [...(parentScope?.inherited.values ?? [])];
		const runRedactionKeys = new Set<string>(parentScope?.inherited.keys);
		const runClientErrorValues = new Set<string>(parentScope?.inherited.clientErrorValues);

		const runRedaction: RunRedaction = {
			values: runRedactionValues,
			keys: runRedactionKeys,
			clientErrorValues: runClientErrorValues,
		};

		while (nextOperation !== null) {
			const { successor, data, status, options, redaction, rejection } = await this.executeOperation(
				nextOperation,
				keyedData,
				stepContext,
				runRedaction
			);

			keyedData[nextOperation.key] = data;
			keyedData[LAST_KEY] = data;
			lastOperationStatus = status;
			lastRejection = rejection;
			steps.push({ operation: nextOperation!.id, key: nextOperation.key, status, options });

			if (redaction !== undefined) {
				runRedactionValues.push(...redaction.values);
				for (const key of redaction.keys) runRedactionKeys.add(key);
				for (const value of redaction.clientErrorValues ?? []) runClientErrorValues.add(value);
			}

			nextOperation = successor;
		}

		if (parentScope !== undefined) returnToParentScope(parentScope, keyedData, runRedaction);

		if (flow.accountability !== null) {
			const activityService = new ActivityService({
				knex: database,
				schema: schema,
			});

			const accountability = context?.['accountability'] as Accountability | undefined;

			const activity = await activityService.createOne({
				action: Action.RUN,
				user: accountability?.user ?? null,
				collection: 'directus_flows',
				ip: accountability?.ip ?? null,
				user_agent: accountability?.userAgent ?? null,
				origin: accountability?.origin ?? null,
				item: flow.id,
			});

			if (flow.accountability === 'all') {
				const revisionsService = new RevisionsService({
					knex: database,
					schema: schema,
				});

				await revisionsService.createOne({
					activity: activity,
					collection: 'directus_flows',
					item: flow.id,
					data: buildRevisionData(steps, keyedData, runRedactionValues, runRedactionKeys),
				});
			}
		}

		if (flow.trigger === 'event' && flow.options['type'] === 'filter' && lastOperationStatus === 'reject') {
			const redactForClient = buildClientErrorRedactor(keyedData, runRedaction);

			if (lastRejection !== undefined) {
				// Forwarding the original exceptions would expose their causes and custom properties to logging.
				// Drop the new stacks too: middleware logs them and may return them in development.
				const clientErrors = lastRejection.map(({ status, code, message, extensions }) => {
					const clientError = new BaseException(
						String(redactForClient(message)),
						status,
						code,
						extensions === undefined ? undefined : (redactForClient(extensions) as Record<string, unknown>)
					);

					delete (clientError as { stack?: string }).stack;
					return clientError;
				});

				// eslint-disable-next-line @typescript-eslint/only-throw-error -- The error handler reports each error in the array.
				if (clientErrors.length > 1) throw clientErrors;

				throw clientErrors[0]!;
			}

			throw redactForClient(keyedData[LAST_KEY]);
		}

		if (flow.options['return'] === '$all') {
			return keyedData;
		} else if (flow.options['return']) {
			return get(keyedData, flow.options['return']);
		}

		return undefined;
	}

	private async executeOperation(
		operation: Operation,
		keyedData: Record<string, unknown>,
		context: Record<string, unknown>,
		accumulatedRedaction: RunRedaction
	): Promise<{
		successor: Operation | null;
		status: 'resolve' | 'reject' | 'unknown';
		data: unknown;
		options: Record<string, any> | null;
		redaction?: StepRedaction;
		rejection?: Rejection[];
	}> {
		const entry = this.operations.get(operation.type);
		const handler = entry?.handler;
		const isConfined = this.confinedOperations.has(operation.type);

		// An ambiguous type must reject instead of silently choosing one registry's handler.
		if (handler !== undefined && isConfined) {
			logger.warn(`Operation type "${operation.type}" is declared by both an inherited and a confined extension`);
			return {
				successor: operation.reject,
				status: 'reject',
				data: { message: 'the operation could not be resolved' },
				options: null,
			};
		}

		if (isConfined) {
			const descriptor = this.confinedOperations.get(operation.type);

			if (!descriptor) {
				logger.warn(`Confined operation type "${operation.type}" is ambiguous`);
				return {
					successor: operation.reject,
					status: 'reject',
					data: { message: 'the operation could not be resolved' },
					options: null,
				};
			}

			return this.executeConfinedOperation(operation, descriptor, keyedData, context, accumulatedRedaction);
		}

		if (handler === undefined) {
			logger.warn(`Couldn't find operation ${operation.type}`);
			return { successor: null, status: 'unknown', data: null, options: null };
		}

		let storedOptions = operation.options;
		let storedTargets: StoredTargets | undefined;

		// After interpolation, a Key expression that yields an empty list looks like a cleared Key.
		if (entry?.trusted && TARGETING_BUILTIN_OPERATION_TYPES.has(operation.type)) {
			storedOptions = operation.options ?? {};

			try {
				storedTargets = readStoredTargets(operation.type, storedOptions, this.savedQueries.get(operation));
			} catch (error) {
				return { successor: operation.reject, status: 'reject', options: null, ...toStepFailure(error) };
			}
		}

		let flowSecrets: ResolvedFlowSecret[] = [];

		if (entry?.trusted) {
			try {
				flowSecrets = resolveFlowSecrets(
					this.savedFlowSecrets.get(operation) ??
						readStoredFlowSecrets(CORE_OPERATION_METADATA.get(operation.type), operation.options),
					operation.id
				);
			} catch (error) {
				return { successor: operation.reject, status: 'reject', options: null, ...toStepFailure(error) };
			}
		}

		const flowSecretValues = flowSecretSentForms(flowSecrets);
		let childScope: object | undefined;

		const options = applyOptionsData(storedOptions, keyedData);

		try {
			const handlerContext = {
				services,
				exceptions: createExtensionExceptions(),
				env,
				database: getDatabase(),
				logger,
				getSchema,
				// A built-in operation owns no settings, so it reads null through the empty
				// reader. An extension operation's registration wrap rebinds this member to
				// its own package subject.
				extensionSettings: EMPTY_EXTENSION_SETTINGS_READER,
				data: keyedData,
				accountability: null,
				...context,
			} as Record<string, unknown>;

			// Expose a redaction capability, not the captured secret set, so the receiving
			// handler cannot read the decrypted values. Attached after the caller context so a
			// flow-level key cannot shadow it.
			if (entry?.trusted && REDACTING_BUILTIN_OPERATION_TYPES.has(operation.type)) {
				handlerContext['redactForFlowLog'] = buildFlowLogRedactor(keyedData, accumulatedRedaction);
			}

			if (entry?.trusted && CHILD_FLOW_BUILTIN_OPERATION_TYPES.has(operation.type)) {
				childScope = createRedactionScope(keyedData, accumulatedRedaction);
				handlerContext[REDACTION_SCOPE_KEY] = childScope;
			}

			if (storedTargets !== undefined) handlerContext['storedTargets'] = storedTargets;

			let result = await handler(
				withFlowSecretValues(options, flowSecrets),
				handlerContext as Parameters<OperationHandler>[1]
			);

			// Keep serialization failures on the operation's reject branch.
			JSON.stringify(result ?? null);

			// Downstream option interpolation needs explicit nulls for undefined result fields.
			if (typeof result === 'object' && result !== null) {
				result = mapValuesDeep(result, (_, value) => (value === undefined ? null : value));
			}

			return {
				successor: operation.resolve,
				status: 'resolve',
				data: result ?? null,
				options,
				...toStepRedaction(flowSecretValues, childScope),
			};
		} catch (error) {
			return {
				successor: operation.reject,
				status: 'reject',
				options,
				...toStepFailure(error),
				...toStepRedaction(flowSecretValues, childScope),
			};
		}
	}

	/**
	 * Only `$last` and handle-substituted options reach the guest. Resolved options
	 * remain on the step, so returned secret values and declared reference keys must
	 * redact them before revision storage.
	 */
	private async executeConfinedOperation(
		operation: Operation,
		descriptor: ConfinedOperationDescriptor,
		keyedData: Record<string, unknown>,
		context: Record<string, unknown>,
		accumulatedRedaction: RunRedaction
	): Promise<{
		successor: Operation | null;
		status: 'resolve' | 'reject';
		data: unknown;
		options: Record<string, any> | null;
		redaction: { values: string[]; keys: string[] };
	}> {
		// Decrypt before interpolation, so a templated secret interpolates its cleartext
		// and the preparation then mints the reference from the resolved string.
		const revealed = await decryptOperationOptions(operation.options, descriptor.referenceKeys);
		const options = applyOptionsData(revealed, keyedData);
		const accountability = (context['accountability'] as Accountability | null | undefined) ?? null;

		const result = await descriptor.run({
			operationId: operation.id,
			options,
			input: keyedData[LAST_KEY],
			accountability,
			redactLog: buildFlowLogRedactor(keyedData, accumulatedRedaction),
		});

		const redaction = { values: result.redactionValues, keys: descriptor.referenceKeys };

		if (result.outcome.ok) {
			return {
				successor: operation.resolve,
				status: 'resolve',
				data: result.outcome.value ?? null,
				options,
				redaction,
			};
		}

		return {
			successor: operation.reject,
			status: 'reject',
			data: { message: result.outcome.error.message, code: result.outcome.error.code },
			options,
			redaction,
		};
	}
}
