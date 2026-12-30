import { EXTENSION_PKG_KEY } from '@cairncms/constants';
import fse from 'fs-extra';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest';
import { runAdd } from './src/cli/commands/add.js';
import ensurePnpmSettings from './src/cli/commands/helpers/ensure-pnpm-settings.js';
import { create } from './src/cli/index.js';

const { execa, prompt } = vi.hoisted(() => ({ execa: vi.fn(), prompt: vi.fn() }));
vi.mock('execa', () => ({ execa }));
vi.mock('inquirer', () => ({ default: { prompt } }));

const testPrefix = 'temp-pnpm-builds';

const AGENTS = {
	pnpm: 'pnpm/12.30.1 npm/? node/v24.16.0 linux x64',
	npm: 'npm/11.6.2 node/v24.16.0 linux x64 workspaces/false',
	yarn: 'yarn/1.22.22 npm/? node/v24.16.0 linux x64',
};

const STANDALONE_SETTINGS = `packages:
  - '.'

allowBuilds:
  esbuild: false
`;

const OUTSIDE_WORKSPACE = {
	'pnpm 9 and 10': { stderr: '\u2009ERROR\u2009 --workspace-root may only be used inside a workspace' },
	'pnpm 11': { stderr: '[ERROR] --workspace-root may only be used inside a workspace' },
	'pnpm 12': { stderr: 'Error: ERR_PNPM_NOT_IN_WORKSPACE\n  × --workspace-root may only be used inside a workspace' },
};

const IGNORED_BUILDS = {
	'pnpm 11, in stdout': {
		stdout:
			'[ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: esbuild@0.25.12\n\nRun "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.',
		stderr: '',
	},
	'pnpm 12, in stderr': {
		stdout: '',
		stderr:
			'Error: ERR_PNPM_IGNORED_BUILDS\n\n  × installing dependencies\n  ╰─▶ Ignored build scripts: esbuild@0.25.12\n  help: Run "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.',
	},
};

let dir: string;

let consoleError: MockInstance<(...args: unknown[]) => void>;

beforeEach(() => {
	dir = `${testPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	vi.stubEnv('npm_config_user_agent', AGENTS.pnpm);
	consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	respond({});
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	execa.mockReset();
	prompt.mockReset();
});

afterAll(async () => {
	for (const artifact of (await fse.readdir(process.cwd())).filter((file) => file.startsWith(testPrefix))) {
		await fse.remove(artifact);
	}
});

function failure(fields: Record<string, unknown>): Error {
	return Object.assign(new Error('Command failed with exit code 1'), { exitCode: 1, stdout: '', stderr: '' }, fields);
}

function respond({ root, install }: { root?: Error; install?: Error }): void {
	execa.mockImplementation(async (_file: string, args: string[] = []) => {
		if (args[0] === 'root' && root) throw root;
		if (args[0] === 'root') return { stdout: '/workspace/node_modules', stderr: '' };
		if (args[0] === 'install' && install) throw install;
		return { stdout: '', stderr: '' };
	});
}

function commands(): string[] {
	return execa.mock.calls.map(([file, args]) => [file, ...args].join(' '));
}

function settingsPath(): string {
	return resolve(dir, 'pnpm-workspace.yaml');
}

function loggedErrors(): string {
	return stripVTControlCharacters(consoleError.mock.calls.map((call) => call.join(' ')).join('\n'));
}

describe('create gives a standalone pnpm extension its own pnpm settings', () => {
	test.each(Object.entries(OUTSIDE_WORKSPACE))('when pnpm reports no workspace, as %s does', async (_, output) => {
		respond({ root: failure(output) });

		await create('hook', dir, { language: 'javascript' });

		expect(await fse.readFile(settingsPath(), 'utf8')).toBe(STANDALONE_SETTINGS);
		expect(commands()).toEqual(['pnpm root -w', 'pnpm install']);
	});

	test('for a bundle', async () => {
		respond({ root: failure(OUTSIDE_WORKSPACE['pnpm 12']) });

		await create('bundle', dir, {});

		expect(await fse.readFile(settingsPath(), 'utf8')).toBe(STANDALONE_SETTINGS);
		expect(commands()).toEqual(['pnpm root -w', 'pnpm install']);
	});

	test('and leaves a workspace member to its workspace', async () => {
		await create('hook', dir, { language: 'javascript' });

		expect(fse.pathExistsSync(settingsPath())).toBe(false);
		expect(commands()).toEqual(['pnpm root -w', 'pnpm install']);
	});

	test.each(['npm', 'yarn'] as const)('and writes nothing for %s', async (packageManager) => {
		vi.stubEnv('npm_config_user_agent', AGENTS[packageManager]);

		await create('hook', dir, { language: 'javascript' });

		expect(fse.pathExistsSync(settingsPath())).toBe(false);
		expect(commands()).toEqual([`${packageManager} install`]);
	});

	test('and never replaces an existing pnpm-workspace.yaml', async () => {
		await fse.outputFile(settingsPath(), 'packages: []\n');
		respond({ root: failure(OUTSIDE_WORKSPACE['pnpm 12']) });

		await ensurePnpmSettings('pnpm', resolve(dir));

		expect(await fse.readFile(settingsPath(), 'utf8')).toBe('packages: []\n');
		expect(commands()).toEqual([]);
	});

	test('including one that appears during the workspace lookup', async () => {
		await fse.ensureDir(dir);

		execa.mockImplementation(async () => {
			await fse.outputFile(settingsPath(), 'packages: []\n');
			throw failure(OUTSIDE_WORKSPACE['pnpm 12']);
		});

		await ensurePnpmSettings('pnpm', resolve(dir));

		expect(await fse.readFile(settingsPath(), 'utf8')).toBe('packages: []\n');
	});
});

describe("any other failure to look up the workspace stops create with pnpm's error", () => {
	test.each([
		[
			'a malformed parent workspace file',
			failure({ stderr: '\u2009ERROR\u2009 unexpected end of the stream within a flow collection (3:1)' }),
		],
		[
			'a malformed parent workspace file quoting the message in a comment, on pnpm 9 to 11',
			failure({
				stderr:
					'[ERROR] unexpected end of the stream within a flow collection (4:1)\n\n 1 | # --workspace-root may only be used inside a workspace\n 2 | packages:\n 3 |   - [unclosed',
			}),
		],
		[
			'a malformed parent workspace file quoting the message in a comment, on pnpm 12',
			failure({
				stderr:
					"Error:   × Failed to parse pnpm-workspace.yaml\n  │ 1 | # --workspace-root may only be used inside a workspace\n  │ 2 | packages:\n  │ 3 |   - [unclosed\n  │   |     ^ unclosed bracket '['",
			}),
		],
		[
			'the message on stdout instead of stderr',
			failure({ stdout: '[ERROR] --workspace-root may only be used inside a workspace' }),
		],
		['pnpm missing from the path', Object.assign(new Error('spawn pnpm ENOENT'), { code: 'ENOENT' })],
		[
			'an unexpected exit',
			failure({ exitCode: 2, stderr: 'Error: ERR_PNPM_UNEXPECTED\n\n  × something else went wrong' }),
		],
	])('%s', async (_, error) => {
		respond({ root: error });

		await expect(create('hook', dir, { language: 'javascript' })).rejects.toBe(error);

		expect(fse.pathExistsSync(settingsPath())).toBe(false);
		expect(commands()).toEqual(['pnpm root -w']);
	});
});

describe('a pnpm install stopped on unreviewed install scripts explains how to settle them', () => {
	test.each(Object.entries(IGNORED_BUILDS))('from create, with the error %s', async (_, output) => {
		const error = failure(output);
		respond({ install: error });

		await expect(create('hook', dir, { language: 'javascript' })).rejects.toBe(error);

		const message = loggedErrors();
		expect(message).toContain('esbuild@0.25.12');
		expect(message).toMatch(/^allowBuilds:\n {2}esbuild: false$/m);
		expect(message).toContain('pnpm approve-builds');
	});

	test('from add', async () => {
		await fse.outputJson(resolve(dir, 'package.json'), {
			name: 'cairncms-extension-fixture',
			version: '1.0.0',
			type: 'module',
			[EXTENSION_PKG_KEY]: {
				type: 'bundle',
				path: { app: 'dist/app.js', api: 'dist/api.js' },
				entries: [],
				host: '^1.0.0',
			},
		});

		prompt.mockResolvedValueOnce({ type: 'interface', name: 'my-iface', language: 'javascript' });
		const error = failure(IGNORED_BUILDS['pnpm 12, in stderr']);
		respond({ install: error });

		await expect(runAdd(resolve(dir))).rejects.toBe(error);

		expect(loggedErrors()).toMatch(/^allowBuilds:\n {2}esbuild: false$/m);
	});

	test('naming each reported package, quoting scoped names', async () => {
		const error = failure({
			stderr: '  ╰─▶ Ignored build scripts: core-js@3.40.0, @scope/native@1.2.3\nERR_PNPM_IGNORED_BUILDS',
		});

		respond({ install: error });

		await expect(create('hook', dir, { language: 'javascript' })).rejects.toBe(error);

		const message = loggedErrors();
		expect(message).toContain('core-js@3.40.0, @scope/native@1.2.3');
		expect(message).toMatch(/^allowBuilds:\n {2}core-js: false\n {2}'@scope\/native': false$/m);
	});

	test('listing a package once when pnpm reports several of its versions', async () => {
		const error = failure({
			stderr:
				'  ╰─▶ Ignored build scripts: esbuild@0.25.12, esbuild@0.28.2, @scope/native@1.2.3, @scope/native@1.3.0\nERR_PNPM_IGNORED_BUILDS',
		});

		respond({ install: error });

		await expect(create('hook', dir, { language: 'javascript' })).rejects.toBe(error);

		const message = loggedErrors();
		expect(message).toContain('esbuild@0.25.12, esbuild@0.28.2, @scope/native@1.2.3, @scope/native@1.3.0');
		expect(message).toMatch(/^allowBuilds:\n {2}esbuild: false\n {2}'@scope\/native': false\n\n/m);
	});

	test("pointing to approve-builds when pnpm's list can't be read", async () => {
		const error = failure({ stderr: 'Error: ERR_PNPM_IGNORED_BUILDS' });
		respond({ install: error });

		await expect(create('hook', dir, { language: 'javascript' })).rejects.toBe(error);

		const message = loggedErrors();
		expect(message).toContain('pnpm approve-builds');
		expect(message).not.toContain('allowBuilds:');
	});

	test('and passes any other install failure through unchanged', async () => {
		const error = failure({ stderr: 'Error: ERR_PNPM_FETCH_404' });
		respond({ install: error });

		await expect(create('hook', dir, { language: 'javascript' })).rejects.toBe(error);

		expect(loggedErrors()).toBe('');
	});
});
