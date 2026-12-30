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

	it('uses typed defaults for the abbreviate and decimals options', () => {
		const optionFields = typeof metric.options === 'function' ? metric.options({ options: {} }) : metric.options ?? [];

		const abbreviate = optionFields.find((field) => field.field === 'abbreviate');
		const decimals = optionFields.find((field) => field.field === 'decimals');

		expect(abbreviate?.schema?.default_value).toBe(false);
		expect(decimals?.schema?.default_value).toBe(0);
	});
});
