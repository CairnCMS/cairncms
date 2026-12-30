import { describe, expect, test } from 'vitest';
import {
	FLOW_SECRET_MARKER,
	getFlowSecretVariableName,
	hasFlowSecretMarker,
	isFlowSecretName,
	isFlowSecretReference,
} from './flow-secrets.js';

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
