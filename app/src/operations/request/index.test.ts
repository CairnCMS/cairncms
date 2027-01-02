import { describe, expect, it } from 'vitest';
import config from './index';

type Option = { field: string; meta?: { required?: boolean } };

function urlField(values: Record<string, unknown>): Option {
	const fields = (config.options as (values: Record<string, unknown>) => Option[])(values);
	return fields.find((field) => field.field === 'url')!;
}

describe('the Request form', () => {
	it.each([
		['no URL', {}, undefined],
		['a URL typed as a value', { url: 'https://api.example.com' }, undefined],
		['a flow secret with no name yet', { url: { $flowSecret: '' } }, true],
		['a named flow secret', { url: { $flowSecret: 'PAYMENTS_URL' } }, true],
	])('marks the URL required only while it holds a flow secret, here %s', (_case, values, required) => {
		expect(urlField(values).meta?.required).toBe(required);
	});

	it('shows the variable to set for a flow secret URL in the overview', () => {
		expect(config.overview({ url: { $flowSecret: 'PAYMENTS_URL' } })[0]).toMatchObject({
			text: 'CAIRNCMS_FLOW_PAYMENTS_URL',
		});
	});
});
