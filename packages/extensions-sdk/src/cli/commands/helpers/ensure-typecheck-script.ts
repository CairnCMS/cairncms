import type { Language } from '../../types.js';

/**
 * Adds a `typecheck` script when the extension has a TypeScript entry, keeping any script the author already set.
 * The entries' languages decide, because a JavaScript project can install TypeScript for tooling, and a TypeScript
 * project can declare its compiler outside `devDependencies`.
 */
export default function ensureTypecheckScript(manifest: Record<string, any>, languages: Language[]): void {
	const scripts = (manifest['scripts'] ?? {}) as Record<string, string>;

	if (languages.includes('typescript') && !('typecheck' in scripts)) {
		manifest['scripts'] = { ...scripts, typecheck: 'tsc --noEmit' };
	}
}
