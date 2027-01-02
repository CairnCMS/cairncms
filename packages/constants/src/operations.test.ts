import { describe, expect, test } from 'vitest';
import { isFlowSecretReference } from './flow-secrets.js';
import {
	CORE_OPERATION_VERSION,
	CORE_OPERATIONS,
	extensionOperationMetadata,
	OPERATION_FAILURE_OUTPUT,
	type OperationInput,
	type OperationMetadata,
	type OperationValue,
} from './operations.js';

const CORE_IDS = [
	'condition',
	'exec',
	'item-create',
	'item-delete',
	'item-read',
	'item-update',
	'log',
	'mail',
	'notification',
	'request',
	'sleep',
	'transform',
	'trigger',
];

function inputsOf(entry: OperationMetadata): readonly OperationInput[] {
	if (entry.inputs === 'undeclared') throw new Error(`${entry.id} declares no inputs`);
	return entry.inputs;
}

function entry(id: string): OperationMetadata {
	return CORE_OPERATIONS.find((candidate) => candidate.id === id)!;
}

function input(id: string, field: string): OperationInput {
	return inputsOf(entry(id)).find((candidate) => candidate.field === field)!;
}

function effectKinds(id: string): string[] {
	const { effects } = entry(id);
	return effects === 'unknown' ? [] : effects.map(({ kind }) => kind);
}

function conforms(value: unknown, shape: OperationValue): boolean {
	switch (shape.kind) {
		case 'value':
			return typeof value === shape.type;
		case 'dynamic':
			return true;
		case 'oneOf':
			return shape.options.some((option) => conforms(value, option));
		case 'list':
			return Array.isArray(value) && value.every((item) => conforms(item, shape.items));
		case 'oneOrList':
			if (Array.isArray(value)) return value.every((item) => conforms(item, shape.items));
			if (shape.commaSeparated && typeof value === 'string')
				return value.split(',').every((item) => conforms(item, shape.items));
			return conforms(value, shape.items);
		case 'object':
			if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
			return Object.entries(shape.properties ?? {}).every(([name, property]) =>
				conforms((value as Record<string, unknown>)[name], property)
			);
		case 'flowSecret':
			return isFlowSecretReference(value);
		default:
			throw new Error(`no input accepts ${shape.kind}`);
	}
}

function flowSecretPaths(shape: OperationValue | undefined, path: string): string[] {
	switch (shape?.kind) {
		case 'flowSecret':
			return [path];
		case 'oneOf':
			return shape.options.flatMap((option) => flowSecretPaths(option, path));
		case 'list':
		case 'oneOrList':
			return flowSecretPaths(shape.items, `${path}[]`);
		case 'object':
			return Object.entries(shape.properties ?? {}).flatMap(([name, property]) =>
				flowSecretPaths(property, `${path}.${name}`)
			);
		default:
			return [];
	}
}

describe('core operation metadata', () => {
	test('has one entry for each core operation', () => {
		expect(CORE_OPERATIONS.map(({ id }) => id).sort()).toEqual(CORE_IDS);
	});

	test('describes every core operation as core, at the shared version, with no secret inputs', () => {
		for (const entry of CORE_OPERATIONS) {
			expect(entry).toMatchObject({ source: 'core', version: CORE_OPERATION_VERSION, secretInputs: [] });
		}
	});

	test.each(CORE_OPERATIONS.map((entry) => [entry.id, entry] as const))(
		'%s names only inputs it declares',
		(_id, entry) => {
			const fields = inputsOf(entry).map(({ field }) => field);

			expect(new Set(fields).size).toBe(fields.length);

			for (const input of inputsOf(entry)) {
				if (input.of) expect(fields).toContain(input.of.collection);
				if (input.appliesWhen) expect(fields).toContain(input.appliesWhen.input);
			}

			if (entry.targets) {
				expect(fields).toEqual(
					expect.arrayContaining([entry.targets.collection, entry.targets.keys, entry.targets.query])
				);
			}

			for (const effect of entry.effects === 'unknown' ? [] : entry.effects) {
				if (effect.when) expect(fields).toContain(effect.when.input);
			}
		}
	);

	test('declares fixed Permissions for the data and notification operations', () => {
		const withFixedPermissions = CORE_OPERATIONS.filter((entry) =>
			inputsOf(entry).some(({ field, references }) => field === 'permissions' && !references)
		);

		expect(withFixedPermissions.map(({ id }) => id).sort()).toEqual([
			'item-create',
			'item-delete',
			'item-read',
			'item-update',
			'notification',
		]);

		for (const entry of CORE_OPERATIONS) {
			for (const input of inputsOf(entry)) {
				if (input.field !== 'permissions') expect(input.references).toBe(true);
			}
		}
	});

	test('round-trips through JSON unchanged', () => {
		expect(JSON.parse(JSON.stringify(CORE_OPERATIONS))).toEqual(CORE_OPERATIONS);
	});

	test('includes the common error shape in Condition and Request failures', () => {
		for (const id of ['condition', 'request']) {
			expect(entry(id).output.failure).toMatchObject({
				kind: 'oneOf',
				options: expect.arrayContaining([OPERATION_FAILURE_OUTPUT]),
			});
		}
	});

	test('describes when Read, Update, and Delete Data accept or require a query', () => {
		expect(entry('item-read').targets).toMatchObject({ keysWithQuery: 'query-applies', querySelection: 'optional' });

		expect(entry('item-update').targets).toMatchObject({
			keysWithQuery: 'refused',
			querySelection: 'required-with-payload',
		});

		expect(entry('item-delete').targets).toMatchObject({ keysWithQuery: 'refused', querySelection: 'required' });
	});

	test('declares the events a write can emit while finding or checking its targets, whatever Emit Events says', () => {
		for (const id of ['item-update', 'item-delete']) {
			expect(entry(id).effects).toContainEqual({ kind: 'emits-target-lookup-events' });
		}

		for (const id of ['item-create', 'item-read', 'item-update', 'item-delete', 'notification']) {
			expect(effectKinds(id)).toEqual(expect.arrayContaining(['emits-relation-events', 'emits-role-read-events']));
		}

		expect(effectKinds('mail')).toContain('emits-relation-events');
	});

	test('marks the inputs whose handlers parse JSON text', () => {
		const decoded = CORE_OPERATIONS.flatMap((operation) =>
			inputsOf(operation)
				.filter(({ jsonText }) => jsonText)
				.map(({ field }) => `${operation.id}.${field}`)
		);

		expect(decoded.sort()).toEqual([
			'item-create.payload',
			'item-delete.query',
			'item-read.query',
			'item-update.payload',
			'item-update.query',
			'transform.json',
			'trigger.payload',
		]);
	});

	test.each([[['1', '3']], ['1,3'], ['3'], [['3']], [0], [[5, '7']]])('accepts the stored key %j', (key) => {
		expect(conforms(key, input('item-read', 'key').accepts!)).toBe(true);
	});

	test.each([['1042'], [0], ['/settings/flows']])('accepts %j as a notification target item', (item) => {
		expect(conforms(item, input('notification', 'item').accepts!)).toBe(true);
	});

	test('accepts a notification target item as one value, not a list', () => {
		expect(conforms(['1', '2'], input('notification', 'item').accepts!)).toBe(false);
	});

	test('accepts text or a flow secret as the Request URL and each header value, but not as a header name', () => {
		const url = input('request', 'url').accepts!;
		const headers = input('request', 'headers').accepts!;

		expect(conforms('https://api.example.com/orders', url)).toBe(true);
		expect(conforms({ $flowSecret: 'PAYMENTS_URL' }, url)).toBe(true);
		expect(conforms([{ header: 'Authorization', value: { $flowSecret: 'PAYMENTS_AUTH' } }], headers)).toBe(true);
		expect(conforms([{ header: { $flowSecret: 'PAYMENTS_AUTH' }, value: 'Bearer' }], headers)).toBe(false);
	});

	test.each([
		{ $flowSecret: 'payments_url' },
		{ $flowSecret: 'PAYMENTS URL' },
		{ $flowSecret: '' },
		{ $flowSecret: 'PAYMENTS_URL', other: 1 },
	])('refuses the malformed flow secret reference %j as the Request URL', (reference) => {
		expect(conforms(reference, input('request', 'url').accepts!)).toBe(false);
	});

	test('accepts text or a flow secret as each Request query parameter value, but not as its name', () => {
		const query = input('request', 'query').accepts!;

		expect(conforms([{ name: 'page', value: '{{ $trigger.page }}' }], query)).toBe(true);
		expect(conforms([{ name: 'api_key', value: { $flowSecret: 'PAYMENTS_KEY' } }], query)).toBe(true);
		expect(conforms([{ name: { $flowSecret: 'PAYMENTS_KEY' }, value: 'x' }], query)).toBe(false);
		expect(conforms({ api_key: 'x' }, query)).toBe(false);
	});

	test('makes Request query parameters optional', () => {
		expect(input('request', 'query').required).toBe(false);
	});

	test('accepts a flow secret only in the Request URL, header values and query parameter values', () => {
		const paths = CORE_OPERATIONS.flatMap((candidate) =>
			candidate.inputs === 'undeclared'
				? []
				: candidate.inputs.flatMap(({ field, accepts }) => flowSecretPaths(accepts, `${candidate.id}.${field}`))
		);

		expect(paths.sort()).toEqual(['request.headers[].value', 'request.query[].value', 'request.url']);
	});

	test('accepts Request headers as a list of header and value pairs, and not as a plain object', () => {
		const headers = input('request', 'headers').accepts!;

		expect(
			conforms(
				[
					{ header: 'header1', value: 'value1' },
					{ header: 'header2', value: 'value2' },
				],
				headers
			)
		).toBe(true);

		expect(conforms({ header1: 'value1' }, headers)).toBe(false);
	});
});

describe('extension operation metadata', () => {
	test('claims nothing about inputs, output, effects or version, and never a safe test treatment', () => {
		expect(extensionOperationMetadata('acme-notify', ['api_key'])).toEqual({
			id: 'acme-notify',
			source: 'extension',
			version: null,
			inputs: 'undeclared',
			secretInputs: ['api_key'],
			output: { success: { kind: 'undeclared' } },
			test: 'substitute',
			effects: 'unknown',
		});
	});

	test('leaves evaluate and preview to core operations', () => {
		const safe = CORE_OPERATIONS.filter(({ test }) => test === 'evaluate' || test === 'preview');

		expect(safe.every(({ source }) => source === 'core')).toBe(true);
		expect(extensionOperationMetadata('acme-notify').test).toBe('substitute');
	});
});
