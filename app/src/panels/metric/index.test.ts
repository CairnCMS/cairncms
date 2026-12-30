import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionsStore } from '@/stores/collections';
import metric from './index';

describe('metric panel query', () => {
	beforeEach(() => {
		setActivePinia(createPinia());

		useCollectionsStore().collections = [
			{ collection: 'orders', meta: { singleton: false } },
			{ collection: 'settings', meta: { singleton: true } },
		] as any;
	});

	it.each([
		['no options', undefined],
		['no collection', { function: 'count' }],
		['no function', { collection: 'orders' }],
		['Count Distinct without a field', { collection: 'orders', function: 'countDistinct' }],
		['Sum without a field', { collection: 'orders', function: 'sum' }],
		['First without a field', { collection: 'orders', function: 'first', sortField: 'date' }],
		['Last without a field', { collection: 'orders', function: 'last', sortField: 'date' }],
		['an unknown collection', { collection: 'missing', function: 'count' }],
		['a singleton', { collection: 'settings', function: 'count' }],
	])('requests nothing for %s', (_name, options) => {
		expect(metric.query!(options as any)).toEqual([]);
	});

	it('counts rows when Count has no field', () => {
		expect(metric.query!({ collection: 'orders', function: 'count' })).toMatchObject({
			collection: 'orders',
			query: { aggregate: { count: ['*'] } },
		});
	});

	it('aggregates the chosen field', () => {
		expect(metric.query!({ collection: 'orders', function: 'countDistinct', field: 'region' })).toMatchObject({
			query: { aggregate: { countDistinct: ['region'] } },
		});
	});

	it('reads the first value of the chosen field', () => {
		expect(metric.query!({ collection: 'orders', function: 'first', field: 'amount', sortField: 'date' })).toEqual({
			collection: 'orders',
			query: { sort: 'date', limit: 1, fields: ['amount'] },
		});
	});
});

describe('metric panel options', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	function defaultsFor(options: Record<string, unknown>) {
		const fields = typeof metric.options === 'function' ? metric.options({ options }) : metric.options ?? [];
		const defaultOf = (name: string) => fields.find((field) => field.field === name)?.schema?.default_value;

		return {
			fields: fields.map((field) => field.field),
			notation: defaultOf('notation'),
			minimum: defaultOf('minimumFractionDigits'),
			maximum: defaultOf('maximumFractionDigits'),
		};
	}

	it('opens a panel saved with abbreviate and decimals showing their equivalent', () => {
		expect(defaultsFor({ abbreviate: true, decimals: 2 })).toMatchObject({
			notation: 'compact',
			minimum: 2,
			maximum: 2,
		});
	});

	it('defaults a panel with no number options to standard with no decimals', () => {
		expect(defaultsFor({})).toMatchObject({ notation: 'standard', minimum: 0, maximum: 0 });
	});

	it('does not offer abbreviate and decimals as options', () => {
		expect(defaultsFor({}).fields).not.toContain('abbreviate');
		expect(defaultsFor({}).fields).not.toContain('decimals');
	});

	it('opens an untouched panel an older client changed with the new values', () => {
		expect(defaultsFor({ abbreviate: false, decimals: 0 })).toMatchObject({
			notation: 'standard',
			minimum: 0,
			maximum: 0,
		});
	});

	it('offers font sizes in rem', () => {
		const fields = typeof metric.options === 'function' ? metric.options({ options: {} }) : metric.options ?? [];
		const fontSize = fields.find((field) => field.field === 'fontSize');

		const choices = (fontSize?.meta?.options?.['choices'] ?? []) as { value: string }[];

		expect(choices.map(({ value }) => value)).toEqual(['2rem', '3rem', '4rem', 'auto']);
	});

	it('keeps the 8 by 6 minimum size', () => {
		expect([metric.minWidth, metric.minHeight]).toEqual([8, 6]);
	});
});
