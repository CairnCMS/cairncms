import { describe, expect, test } from 'vitest';
import { getInternalPanels } from './index';

describe('built-in panels', () => {
	test('come sorted by id, so the panel type picker lists them in a stable order', () => {
		const ids = getInternalPanels().map(({ id }) => id);

		expect(ids).toEqual([...ids].sort());
	});

	test('each ship an inline SVG preview drawn with theme colors only', () => {
		for (const panel of getInternalPanels()) {
			expect(panel.preview?.startsWith('<svg'), panel.id).toBe(true);
			expect(panel.preview, panel.id).not.toMatch(/(fill|stroke|stop-color)="#|--theme--|color-mix\(/);
		}
	});

	test('use ids no other preview uses, and refer only to their own, since inline previews share the page', () => {
		const seen = new Set<string>();

		for (const panel of getInternalPanels()) {
			const own = [...panel.preview!.matchAll(/id="([^"]+)"/g)].map((match) => match[1]!);

			for (const id of own) {
				expect(seen.has(id), id).toBe(false);
				seen.add(id);
			}

			for (const [, reference] of panel.preview!.matchAll(/url\(#([^)]+)\)/g)) {
				expect(own, `${panel.id} refers to ${reference}`).toContain(reference);
			}
		}
	});
});
