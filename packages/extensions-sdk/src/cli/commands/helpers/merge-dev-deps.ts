/**
 * Adds the generated dev dependencies a project doesn't declare yet, keeping every existing entry and
 * its version. A package already in `dependencies` stays there alone, since a second entry in
 * `devDependencies` would win the install and replace the author's pin.
 */
export default function mergeDevDeps(
	manifest: Record<string, any>,
	generated: Record<string, string>
): Record<string, string> {
	const dependencies = (manifest['dependencies'] ?? {}) as Record<string, string>;
	const merged = { ...((manifest['devDependencies'] ?? {}) as Record<string, string>) };

	for (const [name, version] of Object.entries(generated)) {
		if (!(name in merged) && !(name in dependencies)) merged[name] = version;
	}

	return merged;
}
