import type { TYPES } from './fields.js';

export type OperationInputType = (typeof TYPES)[number];

export type OperationAppliesWhen = { input: string; equals: string } | { input: string; notEquals: string };

export type OperationCollectionReference = { input: string } | { collection: string };

/** With `one-for-single-key`, a query that matches one row still returns a list. */
export type OperationCardinality = 'one' | 'list' | 'one-for-single-key';

export type OperationValue =
	| { kind: 'none' }
	| {
			kind: 'keys' | 'records';
			of: OperationCollectionReference;
			cardinality: OperationCardinality;
			noneWithout?: string;
	  }
	| { kind: 'object'; properties?: Readonly<Record<string, OperationValue>>; optionalProperties?: boolean }
	| { kind: 'list'; items: OperationValue }
	/** `commaSeparated` splits a top-level string. Strings inside a list stay intact. */
	| { kind: 'oneOrList'; items: OperationValue; commaSeparated: boolean }
	| { kind: 'oneOf'; options: readonly OperationValue[] }
	| { kind: 'value'; type: 'string' | 'number' | 'boolean' }
	| { kind: 'dynamic'; perItemOf?: string }
	/** A stored flow secret reference, which each instance resolves from its environment when the step runs. */
	| { kind: 'flowSecret' }
	| { kind: 'undeclared' };

export type OperationInput = {
	field: string;
	type: OperationInputType;
	required: boolean;
	default?: string | number | boolean;
	choices?: readonly string[];
	allowOther?: boolean;
	references: boolean;
	accepts?: OperationValue;
	/** With `jsonText`, `accepts` describes the value after parsing. */
	jsonText?: boolean;
	of?: { collection: string; kind: 'keys' | 'fields' | 'query' };
	appliesWhen?: OperationAppliesWhen;
};

export type OperationTestTreatment = 'evaluate' | 'preview' | 'substitute';

export type OperationTestCondition =
	| 'suppress-read-events'
	| 'reuse-request-schema'
	| 'suppress-role-resolution-events';

export type OperationEffectKind =
	| 'writes-items'
	| 'deletes-items'
	| 'emits-item-events'
	| 'emits-target-lookup-events'
	| 'emits-relation-events'
	| 'emits-role-read-events'
	| 'writes-server-log'
	| 'waits'
	| 'sends-request'
	| 'sends-email'
	| 'creates-notifications'
	| 'starts-flow';

export type OperationEffect = {
	kind: OperationEffectKind;
	when?: { input: string; equals: string | number | boolean };
};

export type OperationTargets = {
	collection: string;
	keys: string;
	query: string;
	keysWithQuery: 'query-applies' | 'refused';
	/** An explicit filter condition, search term, or limit can satisfy the requirement even when every row matches. */
	querySelection: 'optional' | 'required' | 'required-with-payload';
};

export type OperationMetadata = {
	id: string;
	source: 'core' | 'extension';
	version: number | null;
	inputs: readonly OperationInput[] | 'undeclared';
	secretInputs: readonly string[];
	output: { success: OperationValue; failure?: OperationValue };
	targets?: OperationTargets;
	test: OperationTestTreatment;
	testConditions?: readonly OperationTestCondition[];
	effects: readonly OperationEffect[] | 'unknown';
};

export const CORE_OPERATION_VERSION = 1;

/** The runner adds `code`, `status`, and `extensions` only for typed exceptions. */
export const OPERATION_FAILURE_OUTPUT: OperationValue = {
	kind: 'object',
	properties: {
		message: { kind: 'value', type: 'string' },
		code: { kind: 'value', type: 'string' },
		extensions: { kind: 'dynamic' },
		status: { kind: 'value', type: 'number' },
	},
	optionalProperties: true,
};

export function extensionOperationMetadata(id: string, secretInputs: readonly string[] = []): OperationMetadata {
	return {
		id,
		source: 'extension',
		version: null,
		inputs: 'undeclared',
		secretInputs: [...secretInputs],
		output: { success: { kind: 'undeclared' } },
		test: 'substitute',
		effects: 'unknown',
	};
}

const text: OperationValue = { kind: 'value', type: 'string' };
const textOrFlowSecret: OperationValue = { kind: 'oneOf', options: [text, { kind: 'flowSecret' }] };
const anyObject: OperationValue = { kind: 'object' };

const ids: OperationValue = {
	kind: 'oneOrList',
	items: { kind: 'oneOf', options: [text, { kind: 'value', type: 'number' }] },
	commaSeparated: true,
};

const collection: OperationInput = { field: 'collection', type: 'string', required: true, references: true };

const permissions: OperationInput = {
	field: 'permissions',
	type: 'string',
	required: false,
	default: '$trigger',
	choices: ['$trigger', '$public', '$full'],
	allowOther: true,
	references: false,
};

const emitEvents: OperationInput = {
	field: 'emitEvents',
	type: 'boolean',
	required: false,
	default: false,
	references: true,
};

const key: OperationInput = {
	field: 'key',
	type: 'csv',
	required: false,
	references: true,
	accepts: ids,
	of: { collection: 'collection', kind: 'keys' },
};

const query: OperationInput = {
	field: 'query',
	type: 'json',
	required: false,
	references: true,
	accepts: anyObject,
	jsonText: true,
	of: { collection: 'collection', kind: 'query' },
};

const itemEvents: OperationEffect = { kind: 'emits-item-events', when: { input: 'emitEvents', equals: true } };

const identityEffects: readonly OperationEffect[] = [
	{ kind: 'emits-relation-events' },
	{ kind: 'emits-role-read-events' },
];

const core = {
	source: 'core',
	version: CORE_OPERATION_VERSION,
	secretInputs: [],
} as const;

const responseFields = {
	status: { kind: 'value', type: 'number' },
	statusText: text,
	headers: { kind: 'dynamic' },
	data: { kind: 'dynamic' },
} as const satisfies Record<string, OperationValue>;

export const CORE_OPERATIONS: readonly OperationMetadata[] = [
	{
		...core,
		id: 'condition',
		inputs: [{ field: 'filter', type: 'json', required: true, references: true, accepts: anyObject }],
		output: {
			success: { kind: 'none' },
			failure: {
				kind: 'oneOf',
				options: [
					{
						kind: 'list',
						items: {
							kind: 'object',
							properties: { path: { kind: 'list', items: { kind: 'dynamic' } }, type: text },
						},
					},
					OPERATION_FAILURE_OUTPUT,
				],
			},
		},
		test: 'evaluate',
		effects: [],
	},
	{
		...core,
		id: 'exec',
		inputs: [{ field: 'code', type: 'string', required: true, references: true }],
		output: { success: { kind: 'dynamic' } },
		test: 'substitute',
		effects: [{ kind: 'writes-server-log' }],
	},
	{
		...core,
		id: 'item-create',
		inputs: [
			collection,
			permissions,
			emitEvents,
			{
				field: 'payload',
				type: 'json',
				required: false,
				references: true,
				accepts: { kind: 'oneOrList', items: anyObject, commaSeparated: false },
				jsonText: true,
				of: { collection: 'collection', kind: 'fields' },
			},
		],
		output: {
			success: { kind: 'keys', of: { input: 'collection' }, cardinality: 'list', noneWithout: 'payload' },
		},
		test: 'preview',
		effects: [{ kind: 'writes-items' }, itemEvents, ...identityEffects],
	},
	{
		...core,
		id: 'item-delete',
		inputs: [collection, permissions, emitEvents, key, query],
		output: { success: { kind: 'keys', of: { input: 'collection' }, cardinality: 'one-for-single-key' } },
		targets: {
			collection: 'collection',
			keys: 'key',
			query: 'query',
			keysWithQuery: 'refused',
			querySelection: 'required',
		},
		test: 'preview',
		effects: [{ kind: 'deletes-items' }, itemEvents, { kind: 'emits-target-lookup-events' }, ...identityEffects],
	},
	{
		...core,
		id: 'item-read',
		inputs: [permissions, collection, key, query, emitEvents],
		output: { success: { kind: 'records', of: { input: 'collection' }, cardinality: 'one-for-single-key' } },
		targets: {
			collection: 'collection',
			keys: 'key',
			query: 'query',
			keysWithQuery: 'query-applies',
			querySelection: 'optional',
		},
		test: 'evaluate',
		testConditions: ['suppress-read-events', 'reuse-request-schema', 'suppress-role-resolution-events'],
		effects: [itemEvents, ...identityEffects],
	},
	{
		...core,
		id: 'item-update',
		inputs: [
			collection,
			permissions,
			emitEvents,
			key,
			{
				field: 'payload',
				type: 'json',
				required: false,
				references: true,
				accepts: anyObject,
				jsonText: true,
				of: { collection: 'collection', kind: 'fields' },
			},
			query,
		],
		output: {
			success: { kind: 'keys', of: { input: 'collection' }, cardinality: 'one-for-single-key', noneWithout: 'payload' },
		},
		targets: {
			collection: 'collection',
			keys: 'key',
			query: 'query',
			keysWithQuery: 'refused',
			querySelection: 'required-with-payload',
		},
		test: 'preview',
		effects: [{ kind: 'writes-items' }, itemEvents, { kind: 'emits-target-lookup-events' }, ...identityEffects],
	},
	{
		...core,
		id: 'log',
		inputs: [{ field: 'message', type: 'string', required: false, references: true }],
		output: { success: { kind: 'none' } },
		test: 'evaluate',
		effects: [{ kind: 'writes-server-log' }],
	},
	{
		...core,
		id: 'mail',
		inputs: [
			{
				field: 'to',
				type: 'csv',
				required: false,
				references: true,
				accepts: { kind: 'oneOrList', items: text, commaSeparated: true },
			},
			{ field: 'subject', type: 'string', required: false, references: true },
			{
				field: 'type',
				type: 'string',
				required: false,
				default: 'markdown',
				choices: ['markdown', 'wysiwyg', 'template'],
				references: true,
			},
			{
				field: 'template',
				type: 'string',
				required: false,
				references: true,
				appliesWhen: { input: 'type', equals: 'template' },
			},
			{
				field: 'body',
				type: 'text',
				required: false,
				references: true,
				appliesWhen: { input: 'type', notEquals: 'template' },
			},
			{
				field: 'data',
				type: 'json',
				required: false,
				references: true,
				accepts: anyObject,
				appliesWhen: { input: 'type', equals: 'template' },
			},
		],
		output: { success: { kind: 'none' } },
		test: 'substitute',
		effects: [{ kind: 'sends-email' }, { kind: 'emits-relation-events' }],
	},
	{
		...core,
		id: 'notification',
		inputs: [
			{
				field: 'recipient',
				type: 'csv',
				required: false,
				references: true,
				accepts: { kind: 'oneOrList', items: text, commaSeparated: true },
			},
			permissions,
			{ field: 'subject', type: 'string', required: false, references: true },
			{ field: 'message', type: 'text', required: false, references: true },
			{ field: 'collection', type: 'string', required: false, references: true },
			{
				field: 'item',
				type: 'string',
				required: false,
				references: true,
				accepts: { kind: 'oneOf', options: [text, { kind: 'value', type: 'number' }] },
			},
		],
		output: { success: { kind: 'keys', of: { collection: 'directus_notifications' }, cardinality: 'list' } },
		test: 'substitute',
		effects: [
			{ kind: 'creates-notifications' },
			{ kind: 'emits-item-events' },
			{ kind: 'sends-email' },
			...identityEffects,
		],
	},
	{
		...core,
		id: 'request',
		inputs: [
			{
				field: 'method',
				type: 'string',
				required: false,
				default: 'GET',
				choices: ['GET', 'POST', 'PATCH', 'DELETE'],
				allowOther: true,
				references: true,
			},
			{ field: 'url', type: 'string', required: true, references: true, accepts: textOrFlowSecret },
			{
				field: 'query',
				type: 'json',
				required: false,
				references: true,
				accepts: { kind: 'list', items: { kind: 'object', properties: { name: text, value: textOrFlowSecret } } },
			},
			{
				field: 'headers',
				type: 'json',
				required: false,
				references: true,
				accepts: { kind: 'list', items: { kind: 'object', properties: { header: text, value: textOrFlowSecret } } },
			},
			{ field: 'body', type: 'text', required: false, references: true },
		],
		output: {
			success: { kind: 'object', properties: responseFields },
			failure: {
				kind: 'oneOf',
				options: [
					// Axios errors without a response reach the failure path as an empty object.
					{ kind: 'object', properties: responseFields, optionalProperties: true },
					OPERATION_FAILURE_OUTPUT,
				],
			},
		},
		test: 'substitute',
		effects: [{ kind: 'sends-request' }],
	},
	{
		...core,
		id: 'sleep',
		inputs: [{ field: 'milliseconds', type: 'integer', required: false, references: true }],
		output: { success: { kind: 'none' } },
		test: 'evaluate',
		effects: [{ kind: 'waits' }],
	},
	{
		...core,
		id: 'transform',
		inputs: [
			{ field: 'json', type: 'json', required: false, references: true, accepts: { kind: 'dynamic' }, jsonText: true },
		],
		output: { success: { kind: 'dynamic' } },
		test: 'evaluate',
		effects: [],
	},
	{
		...core,
		id: 'trigger',
		inputs: [
			{ field: 'flow', type: 'string', required: true, references: true },
			{
				field: 'iterationMode',
				type: 'json',
				required: false,
				default: 'parallel',
				choices: ['parallel', 'serial', 'batch'],
				references: true,
			},
			{
				field: 'batchSize',
				type: 'integer',
				required: false,
				default: 10,
				references: true,
				appliesWhen: { input: 'iterationMode', equals: 'batch' },
			},
			{
				field: 'payload',
				type: 'json',
				required: false,
				references: true,
				accepts: { kind: 'oneOrList', items: { kind: 'dynamic' }, commaSeparated: false },
				jsonText: true,
			},
		],
		output: { success: { kind: 'dynamic', perItemOf: 'payload' } },
		test: 'substitute',
		effects: [{ kind: 'starts-flow' }],
	},
];
