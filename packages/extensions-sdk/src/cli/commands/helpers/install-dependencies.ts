import chalk from 'chalk';
import { execa } from 'execa';
import { stripVTControlCharacters } from 'node:util';
import type { Ora } from 'ora';
import { log } from '../../utils/logger.js';

export default async function installDependencies(packageManager: string, cwd: string, spinner: Ora): Promise<void> {
	try {
		await execa(packageManager, ['install'], { cwd });
	} catch (error) {
		const output = getOutput(error);

		if (output.includes('ERR_PNPM_IGNORED_BUILDS')) {
			spinner.fail();
			log(getIgnoredBuildsMessage(output), 'error');
		}

		throw error;
	}
}

function getOutput(error: unknown): string {
	const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown };

	return stripVTControlCharacters([stdout, stderr].filter((output) => typeof output === 'string').join('\n'));
}

function getIgnoredBuildsMessage(output: string): string {
	const reported = output.match(/Ignored build scripts: (.+)/)?.[1];
	const packages = reported ? reported.trim().split(', ') : [];

	if (packages.length === 0) {
		return `pnpm stopped the install because some install scripts haven't been approved or denied. Run ${chalk.bold(
			'pnpm approve-builds'
		)} to choose, then run ${chalk.bold('pnpm install')} again.`;
	}

	// One entry per package: pnpm lists each version separately, and YAML rejects a repeated key.
	const names = [...new Set(packages.map((spec) => spec.replace(/@[^@/]+$/, '')))];
	const entries = names.map((name) => `  ${name.startsWith('@') ? `'${name}'` : name}: false`);

	return `pnpm stopped the install because the install scripts of these packages haven't been approved or denied: ${packages
		.map((spec) => chalk.bold(spec))
		.join(', ')}

To skip the scripts, list the packages under ${chalk.bold('allowBuilds')} in the extension's ${chalk.bold(
		'pnpm-workspace.yaml'
	)}, or in its workspace's if it's part of one:

allowBuilds:
${entries.join('\n')}

Or run ${chalk.bold('pnpm approve-builds')} to choose. Then run ${chalk.bold('pnpm install')} again.`;
}
