import { CORE_OPERATIONS, type OperationMetadata } from '@cairncms/constants';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
	classifyStoredFlowSecretsColumn,
	flowSecretSentForms,
	omitFlowSecrets,
	resolveFlowSecrets,
	withFlowSecretValues,
} from './flow-secrets.js';
import logger from '../logger.js';

const request = CORE_OPERATIONS.find((entry) => entry.id === 'request') as OperationMetadata;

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
		vi.restoreAllMocks();
	});

	test.each(['Bearer abc123', '12345', 'a,b', '{"key":"value"}', ' spaced '])(
		'delivers %j exactly as written',
		(value) => {
			vi.stubEnv('CAIRNCMS_FLOW_UNIT_VALUE', value);

			expect(resolveFlowSecrets({ references: [{ path: ['url'], name: 'UNIT_VALUE' }] }, 'op-unit')).toEqual([
				{ path: ['url'], value },
			]);
		}
	);

	test('refuses a malformed reference without naming its place, and logs the place with the operation', () => {
		vi.stubEnv('CAIRNCMS_FLOW_PAYMENTS_KEY', 'set-but-unused');
		const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as any);

		const resolve = () => resolveFlowSecrets({ malformedAt: ['headers', 0, 'value'] }, 'op-unit');

		expect(resolve).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG', status: 503 }));
		expect(resolve).toThrow("A flow secret reference in this step isn't well formed.");
		expect(warn).toHaveBeenCalledWith('Operation "op-unit" has a malformed flow secret reference at "headers.0.value"');
	});

	test('refuses a missing or empty variable without naming it, and logs the variable with the operation', () => {
		vi.stubEnv('CAIRNCMS_FLOW_UNIT_MISSING', undefined);
		vi.stubEnv('CAIRNCMS_FLOW_UNIT_EMPTY', '');
		const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as any);

		for (const name of ['UNIT_MISSING', 'UNIT_EMPTY']) {
			const resolve = () => resolveFlowSecrets({ references: [{ path: ['url'], name }] }, 'op-unit');

			expect(resolve).toThrow(expect.objectContaining({ code: 'SERVICE_UNAVAILABLE', status: 503 }));
			expect(resolve).toThrow("A flow secret this step uses isn't available on this instance.");

			expect(warn).toHaveBeenCalledWith(
				`Operation "op-unit" uses the flow secret "CAIRNCMS_FLOW_${name}", which isn't available on this instance`
			);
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

describe('the forms a server sees a flow secret in', () => {
	const hook = 'https://hooks.example.com/hooks/demo-path-only';

	test.each([
		[
			'a query value, as the query serializes it',
			['query', 0, 'value'],
			"demo'key 42",
			["demo'key 42", 'demo%27key%2042'],
		],
		['a webhook URL and its path', ['url'], hook, [hook, '/hooks/demo-path-only']],
		[
			'a webhook URL with a query, its target and its path alone',
			['url'],
			`${hook}?wait=true`,
			[`${hook}?wait=true`, '/hooks/demo-path-only?wait=true', '/hooks/demo-path-only'],
		],
		[
			'a URL whose query the client encodes',
			['url'],
			"https://api.example.com/v1?key=a'b",
			["https://api.example.com/v1?key=a'b", 'https://api.example.com/v1?key=a%27b', '/v1?key=a%27b', '/v1'],
		],
		[
			'a signed URL, with its parameter order and escapes kept',
			['url'],
			'https://api.example.com/hook?b=2&a=1&sig=abc%2Fdef',
			['https://api.example.com/hook?b=2&a=1&sig=abc%2Fdef', '/hook?b=2&a=1&sig=abc%2Fdef', '/hook'],
		],
		[
			'a root URL, without its bare path',
			['url'],
			'https://api.example.com',
			['https://api.example.com', 'https://api.example.com/'],
		],
		[
			'only the value of a URL that does not parse',
			['url'],
			'api.example.com/hooks/demo',
			['api.example.com/hooks/demo'],
		],
		['a padded header value without its padding', ['headers', 0, 'value'], ' demo-key\t', [' demo-key\t', 'demo-key']],
		['only the value of a header value with no padding', ['headers', 0, 'value'], 'Bearer abc123', ['Bearer abc123']],
	])('includes %s', (_case, path, value, expected) => {
		expect(flowSecretSentForms([{ path: path as (string | number)[], value }])).toEqual(expected);
	});

	test('lists a form shared by two secrets once', () => {
		expect(
			flowSecretSentForms([
				{ path: ['headers', 0, 'value'], value: 'demo-key' },
				{ path: ['query', 0, 'value'], value: 'demo-key' },
			])
		).toEqual(['demo-key']);
	});
});

describe('leaving flow secrets out of $env', () => {
	test('drops every flow secret and keeps the rest', () => {
		expect(omitFlowSecrets({ SITE_URL: 'https://site.test', CAIRNCMS_FLOW_PAYMENTS_KEY: 'x' })).toEqual({
			SITE_URL: 'https://site.test',
		});
	});
});
