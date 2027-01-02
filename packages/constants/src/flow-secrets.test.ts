import { describe, expect, test } from 'vitest';
import {
	acceptsFlowSecrets,
	FLOW_SECRET_MARKER,
	getFlowSecretVariableName,
	hasFlowSecretMarker,
	isFlowSecretName,
	isFlowSecretReference,
	readStoredFlowSecrets,
} from './flow-secrets.js';
import { CORE_OPERATIONS, extensionOperationMetadata, type OperationMetadata } from './operations.js';

const request = CORE_OPERATIONS.find((entry) => entry.id === 'request') as OperationMetadata;
const log = CORE_OPERATIONS.find((entry) => entry.id === 'log') as OperationMetadata;

describe('flow secret names', () => {
	test.each(['PAYMENTS_AUTH', 'API_KEY_2', 'A', '1'])('accepts %j', (name) => {
		expect(isFlowSecretName(name)).toBe(true);
	});

	test.each(['payments_auth', 'Payments_Auth', 'PAYMENTS AUTH', 'PAYMENTS-AUTH', ' PAYMENTS', 'CAFÉ', '', 1, null])(
		'refuses %j',
		(name) => {
			expect(isFlowSecretName(name)).toBe(false);
		}
	);
});

describe('flow secret references', () => {
	test('a reference has the marker as its only key and names a valid flow secret', () => {
		expect(FLOW_SECRET_MARKER).toBe('$flowSecret');
		expect(isFlowSecretReference({ $flowSecret: 'PAYMENTS_AUTH' })).toBe(true);
	});

	test.each([
		{ $flowSecret: 'payments_auth' },
		{ $flowSecret: '' },
		{ $flowSecret: 1 },
		{ $flowSecret: 'PAYMENTS_AUTH', other: 1 },
	])('carries the marker but is malformed: %j', (value) => {
		expect(hasFlowSecretMarker(value)).toBe(true);
		expect(isFlowSecretReference(value)).toBe(false);
	});

	test.each(['$flowSecret', ['$flowSecret'], null, { flowSecret: 'PAYMENTS_AUTH' }, { other: 1 }])(
		'carries no marker: %j',
		(value) => {
			expect(hasFlowSecretMarker(value)).toBe(false);
			expect(isFlowSecretReference(value)).toBe(false);
		}
	);

	test('reads only an own marker, not an inherited one', () => {
		const inherited = Object.create({ $flowSecret: 'PAYMENTS_AUTH' });

		expect(hasFlowSecretMarker(inherited)).toBe(false);
	});
});

test('derives the variable an instance sets for a flow secret', () => {
	expect(getFlowSecretVariableName('PAYMENTS_AUTH')).toBe('CAIRNCMS_FLOW_PAYMENTS_AUTH');
});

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
		'reports where the malformed reference %j sits at a declared position',
		(reference) => {
			const stored = readStoredFlowSecrets(request, {
				url: 'https://api.example.com',
				headers: [{ header: 'X', value: reference }],
			});

			expect(stored).toEqual({ malformedAt: ['headers', 0, 'value'] });
		}
	);

	test('knows which operations accept a flow secret', () => {
		expect(acceptsFlowSecrets(request)).toBe(true);
		expect(acceptsFlowSecrets(log)).toBe(false);
	});
});
