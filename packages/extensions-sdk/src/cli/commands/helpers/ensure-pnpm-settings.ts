import { execa } from 'execa';
import fse from 'fs-extra';
import { stripVTControlCharacters } from 'node:util';
import path from 'path';

// pnpm 9 requires `packages`. esbuild gets its binary from an optional dependency.
const STANDALONE_SETTINGS = `packages:
  - '.'

allowBuilds:
  esbuild: false
`;

// Parse errors can quote the same message from a workspace file.
const OUTSIDE_WORKSPACE = [
	/^Error: ERR_PNPM_NOT_IN_WORKSPACE$/m,
	/^\s*(?:ERROR|\[ERROR\])\s+--workspace-root may only be used inside a workspace\s*$/m,
];

export default async function ensurePnpmSettings(packageManager: string, targetPath: string): Promise<void> {
	if (packageManager !== 'pnpm') return;

	const settingsPath = path.join(targetPath, 'pnpm-workspace.yaml');

	if (await fse.pathExists(settingsPath)) return;

	try {
		await execa('pnpm', ['root', '-w'], { cwd: targetPath });
		return;
	} catch (error) {
		if (!isOutsideWorkspace(error)) throw error;
	}

	try {
		await fse.writeFile(settingsPath, STANDALONE_SETTINGS, { flag: 'wx' });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
	}
}

function isOutsideWorkspace(error: unknown): boolean {
	const { stderr } = error as { stderr?: unknown };

	if (typeof stderr !== 'string') return false;

	const output = stripVTControlCharacters(stderr);

	return OUTSIDE_WORKSPACE.some((pattern) => pattern.test(output));
}
