import type { BundleExtension, Extension } from '@cairncms/types';
import { describe, expect, it } from 'vitest';
import { isAppOnlyBundle } from './is-app-only-bundle.js';

const base = { path: '/ext', local: false };

function bundle(entries: Array<{ name: string; type: string }>): Extension {
	return {
		...base,
		name: 'bundle',
		type: 'bundle',
		entrypoint: { app: 'app.js', api: 'api.js' },
		entries: entries as BundleExtension['entries'],
	};
}

describe('isAppOnlyBundle', () => {
	it('is true for a bundle whose entries are all app extensions', () => {
		expect(
			isAppOnlyBundle(
				bundle([
					{ name: 'my-interface', type: 'interface' },
					{ name: 'my-display', type: 'display' },
				])
			)
		).toBe(true);
	});

	it.each(['endpoint', 'hook', 'operation'])('is false when a %s entry sits beside app entries', (type) => {
		expect(
			isAppOnlyBundle(
				bundle([
					{ name: 'my-interface', type: 'interface' },
					{ name: 'my-server-entry', type },
				])
			)
		).toBe(false);
	});

	it('is false for a bundle with no entries', () => {
		expect(isAppOnlyBundle(bundle([]))).toBe(false);
	});

	it('is false for a standalone app extension', () => {
		const appInterface: Extension = { ...base, name: 'app-interface', type: 'interface', entrypoint: 'index.js' };

		expect(isAppOnlyBundle(appInterface)).toBe(false);
	});
});
