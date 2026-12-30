import { CORE_OPERATIONS, extensionOperationMetadata, type OperationMetadata } from '@cairncms/constants';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
	acceptsFlowSecrets,
	classifyStoredFlowSecretsColumn,
	omitFlowSecrets,
	readStoredFlowSecrets,
	resolveFlowSecrets,
	withFlowSecretValues,
} from './flow-secrets.js';

const request = CORE_OPERATIONS.find((entry) => entry.id === 'request') as OperationMetadata;
const log = CORE_OPERATIONS.find((entry) => entry.id === 'log') as OperationMetadata;

describe('reading stored flow secrets', () => {
	test('reads references at the URL and at each header value', () => {
		const options = {
			url: { $flowSecret: 'PAYMENTS_URL' },
			headers: [
				{ header: 'Content-Type', value: 'application/json' },
				{ header: 'X-API-Key', value: { $flowSecret: 'PAYMENTS_KEY' } },
			],
		};

		expect(readStoredFlowSecrets(request, options)).toEqual({
			references: [
				{ path: ['url'], name: 'PAYMENTS_URL' },
				{ path: ['headers', 1, 'value'], name: 'PAYMENTS_KEY' },
			],
		});
	});

	test('reads nothing from ordinary values', () => {
		const options = {
			url: 'https://api.example.com/orders',
			headers: [{ header: 'Authorization', value: 'Bearer {{ $trigger.token }}' }],
		};

		expect(readStoredFlowSecrets(request, options)).toEqual({ references: [] });
	});

	test('treats a marker outside the declared positions as data', () => {
		const options = {
			url: 'https://api.example.com/orders',
			headers: [{ header: { $flowSecret: 'PAYMENTS_KEY' }, value: 'x' }],
			body: { $flowSecret: 'PAYMENTS_KEY' },
		};

		expect(readStoredFlowSecrets(request, options)).toEqual({ references: [] });
	});

	test('reads nothing when headers are a single expression', () => {
		expect(
			readStoredFlowSecrets(request, { url: 'https://api.example.com', headers: '{{ $trigger.headers }}' })
		).toEqual({ references: [] });
	});

	test('reads nothing for an operation that accepts no flow secret, an extension, or empty options', () => {
		expect(readStoredFlowSecrets(log, { message: { $flowSecret: 'PAYMENTS_KEY' } })).toEqual({ references: [] });

		expect(readStoredFlowSecrets(extensionOperationMetadata('acme-op'), { url: { $flowSecret: 'X' } })).toEqual({
			references: [],
		});

		expect(readStoredFlowSecrets(undefined, { url: { $flowSecret: 'X' } })).toEqual({ references: [] });
		expect(readStoredFlowSecrets(request, null)).toEqual({ references: [] });
	});

	test.each([{ $flowSecret: 'payments_key' }, { $flowSecret: '' }, { $flowSecret: 'PAYMENTS_KEY', other: 1 }])(
		'refuses the malformed reference %j at a declared position, naming its place but not its contents',
		(reference) => {
			const stored = readStoredFlowSecrets(request, {
				url: 'https://api.example.com',
				headers: [{ header: 'X', value: reference }],
			});

			expect(stored).toEqual({ malformedAt: ['headers', 0, 'value'] });

			const resolve = () => resolveFlowSecrets(stored);

			expect(resolve).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG', status: 503 }));
			expect(resolve).toThrow('headers.0.value');
			expect(resolve).not.toThrow(/payments_key/i);
		}
	);

	test('knows which operations accept a flow secret', () => {
		expect(acceptsFlowSecrets(request)).toBe(true);
		expect(acceptsFlowSecrets(log)).toBe(false);
	});
});

describe('reading stored flow secrets from a text options column', () => {
	test('refuses a reference whose extra member the shared parser would strip', () => {
		const column =
			'{"url": "https://api.example.com", "headers": [{"header": "X-API-Key", "value": {"$flowSecret": "PAYMENTS_KEY", "__proto__": "unused"}}]}';

		expect(classifyStoredFlowSecretsColumn(request, column)).toEqual({ malformedAt: ['headers', 0, 'value'] });
	});

	test('reads a well-formed reference from text and from a parsed column', () => {
		const options = { url: { $flowSecret: 'PAYMENTS_URL' } };
		const expected = { references: [{ path: ['url'], name: 'PAYMENTS_URL' }] };

		expect(classifyStoredFlowSecretsColumn(request, JSON.stringify(options))).toEqual(expected);
		expect(classifyStoredFlowSecretsColumn(request, options)).toEqual(expected);
	});

	test('reads nothing from text that is not JSON', () => {
		expect(classifyStoredFlowSecretsColumn(request, '{not json')).toEqual({ references: [] });
	});
});

describe('resolving flow secrets', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test.each(['Bearer abc123', '12345', 'a,b', '{"key":"value"}', ' spaced '])(
		'delivers %j exactly as written',
		(value) => {
			vi.stubEnv('CAIRNCMS_FLOW_UNIT_VALUE', value);

			expect(resolveFlowSecrets({ references: [{ path: ['url'], name: 'UNIT_VALUE' }] })).toEqual([
				{ path: ['url'], value },
			]);
		}
	);

	test('refuses a missing or empty variable, naming the flow secret but never a value', () => {
		vi.stubEnv('CAIRNCMS_FLOW_UNIT_MISSING', undefined);
		vi.stubEnv('CAIRNCMS_FLOW_UNIT_EMPTY', '');

		for (const name of ['UNIT_MISSING', 'UNIT_EMPTY']) {
			const resolve = () => resolveFlowSecrets({ references: [{ path: ['url'], name }] });

			expect(resolve).toThrow(expect.objectContaining({ code: 'SERVICE_UNAVAILABLE', status: 503 }));
			expect(resolve).toThrow(`The flow secret ${name} isn't set on this instance.`);
		}
	});
});

describe('handing values to the step', () => {
	test('places each value at its path in a copy, leaving the recorded options unchanged', () => {
		const options = {
			url: { $flowSecret: 'PAYMENTS_URL' },
			headers: [
				{ header: 'Content-Type', value: 'application/json' },
				{ header: 'X-API-Key', value: { $flowSecret: 'PAYMENTS_KEY' } },
			],
			body: '{"order": 1}',
		};

		const snapshot = structuredClone(options);

		const sent = withFlowSecretValues(options, [
			{ path: ['url'], value: 'https://api.example.com' },
			{ path: ['headers', 1, 'value'], value: 'key-value' },
		]);

		expect(sent).toEqual({
			url: 'https://api.example.com',
			headers: [
				{ header: 'Content-Type', value: 'application/json' },
				{ header: 'X-API-Key', value: 'key-value' },
			],
			body: '{"order": 1}',
		});

		expect(options).toEqual(snapshot);
	});

	test('returns the options as they are when the step has no flow secrets', () => {
		const options = { url: 'https://api.example.com' };

		expect(withFlowSecretValues(options, [])).toBe(options);
	});
});

describe('leaving flow secrets out of $env', () => {
	test('drops every flow secret and keeps the rest', () => {
		expect(omitFlowSecrets({ SITE_URL: 'https://site.test', CAIRNCMS_FLOW_PAYMENTS_KEY: 'x' })).toEqual({
			SITE_URL: 'https://site.test',
		});
	});
});
