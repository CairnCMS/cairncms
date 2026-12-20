/**
 * Adds the generated dev dependencies a project doesn't have yet, keeping every existing entry and
 * its version, so adding an entry never changes a pin the author already chose.
 */
export default function mergeDevDeps(
	manifest: Record<string, any>,
	generated: Record<string, string>
): Record<string, string> {
	const merged = { ...((manifest['devDependencies'] ?? {}) as Record<string, string>) };

	for (const [name, version] of Object.entries(generated)) {
		if (!(name in merged)) merged[name] = version;
	}

	return merged;
}
