import { describe, expect, it } from 'vitest';
import { normalizePanelOptions } from './normalize-panel-options';

describe('normalizePanelOptions', () => {
	it('returns the options unchanged for a type without a normalizer', () => {
		const options = { collection: 'orders' };

		expect(normalizePanelOptions({}, options)).toBe(options);
		expect(normalizePanelOptions(undefined, options)).toBe(options);
	});

	it('returns what the normalizer gives back', () => {
		const panelType = { normalizeOptions: (options: Record<string, any>) => ({ collection: options['table'] }) };

		expect(normalizePanelOptions(panelType, { table: 'orders' })).toEqual({ collection: 'orders' });
	});

	it('gives the normalizer a copy, so stored options never change', () => {
		const stored = Object.freeze({ table: 'orders', filter: Object.freeze({ id: Object.freeze({ _eq: 1 }) }) });

		const panelType = {
			normalizeOptions: (options: Record<string, any>) => {
				delete options['table'];
				options['filter'].id._eq = 2;
				return options;
			},
		};

		expect(normalizePanelOptions(panelType, stored)).toEqual({ filter: { id: { _eq: 2 } } });
		expect(stored).toEqual({ table: 'orders', filter: { id: { _eq: 1 } } });
	});
});
