import { errors } from 'openid-client';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import logger from '../logger.js';
import { credentialForms, logProviderFailure } from './log-provider-failure.js';

const SECRET = 'S3cretValue/with+chars=0123456789';
const VERIFIER = 'code-verifier-0123456789abcdefghijklmnopq';

let warn: MockInstance;

beforeEach(() => {
	warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
	warn.mockRestore();
});

function logged(error: errors.OPError | errors.RPError, credentials: Array<string | undefined> = [SECRET]) {
	logProviderFailure('[Test] Failure', error, { provider: 'test', credentials });
	return warn.mock.calls;
}

function description(text: string) {
	const details = logged(new errors.OPError({ error: 'server_error', error_description: text }))[0]![0];
	return (details as { description: string }).description;
}

describe('logProviderFailure', () => {
	it("logs a provider error's code and description at warn with the provider and label", () => {
		expect(logged(new errors.OPError({ error: 'invalid_client', error_description: 'Unknown client' }))).toEqual([
			[{ provider: 'test', code: 'invalid_client', description: 'Unknown client' }, '[Test] Failure'],
		]);
	});

	it("logs a failed check's reason and none of the fields attached to the error", () => {
		const error = new errors.RPError({
			message: 'state mismatch, expected abc, got: def',
			checks: { code_verifier: VERIFIER, state: 'abc' },
			params: { code: 'authorization-code-0123456789', state: 'def' },
			jwt: 'header.payload.signature',
		});

		expect(logged(error)).toEqual([
			[{ provider: 'test', reason: 'state mismatch, expected abc, got: def' }, '[Test] Failure'],
		]);
	});

	it.each([
		['as sent', SECRET],
		['percent-encoded', encodeURIComponent(SECRET)],
	])('removes a known credential echoed %s', (_label, echoed) => {
		expect(description(`Rejected ${echoed} here`)).not.toContain(echoed);
	});

	it('removes a credential before shortening the text, so no part of it remains', () => {
		expect(description(`${'x'.repeat(1020)}${SECRET}`)).not.toContain(SECRET.slice(0, 4));
	});

	it('keeps a long multi-line description to one line of 1,024 characters', () => {
		const text = description('Line one\r\nLine two '.repeat(160));

		expect(text).toHaveLength(1027);
		expect(text.endsWith('...')).toBe(true);
		expect(text).not.toContain('\r');
		expect(text).not.toContain('\n');
	});

	it('leaves out a description sent as an object', () => {
		const value = 'object-description-secret-0123456789';

		const error = new errors.OPError({
			error: 'server_error',
			error_description: { password: value, echo: value } as any,
		});

		expect(logged(error)).toEqual([[{ provider: 'test', code: 'server_error' }, '[Test] Failure']]);
		expect(JSON.stringify(warn.mock.calls)).not.toContain(value);
	});

	it('logs only the provider when a known credential cannot be scrubbed', () => {
		const error = new errors.OPError({ error: 'server_error', error_description: 'Upstream unavailable' });

		expect(logged(error, ['refresh-\uD800-token'])).toEqual([[{ provider: 'test' }, '[Test] Failure']]);
	});
});

describe('credentialForms', () => {
	it.each([
		['text', 'client-secret', ['client-secret']],
		['a number', 73915482650193, ['73915482650193']],
		['a comma list', ['first-part', 'second-part'], ['first-part,second-part', 'first-part', 'second-part']],
	])('returns every form a secret loaded as %s is sent in', (_label, value, forms) => {
		expect(credentialForms(value)).toEqual(forms);
	});
});
