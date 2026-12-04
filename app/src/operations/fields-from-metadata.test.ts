import { expect, test } from 'vitest';
import { fieldsFromMetadata } from './fields-from-metadata';

test('refuses an operation without core input metadata', () => {
	expect(() => fieldsFromMetadata('acme-notify', {})).toThrow(
		'No core operation metadata declares inputs for "acme-notify"'
	);
});

test('refuses a form that leaves a declared input unpresented', () => {
	expect(() => fieldsFromMetadata('log', {})).toThrow(`The "log" form doesn't present its "message" input`);
});
