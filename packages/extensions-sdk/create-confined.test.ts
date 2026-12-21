import { ExtensionManifest } from '@cairncms/constants';
import { execa } from 'execa';
import fse from 'fs-extra';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, test, vi } from 'vitest';
import { runAdd } from './src/cli/commands/add.js';
import { create } from './src/cli/index.js';
import getPackageManager from './src/cli/utils/get-package-manager.js';
import { languageToShort } from './src/cli/utils/languages.js';

// `create bundle --confined` writes an empty shell, then `add` fills it. `add` prompts
// interactively, so the test drives the prompt. `create` itself never prompts.
const { prompt } = vi.hoisted(() => ({ prompt: vi.fn() }));
vi.mock('inquirer', () => ({ default: { prompt } }));

// A release bumps versions before publishing, so scaffold installs take first-party packages from this checkout.
vi.mock('./src/cli/commands/helpers/ensure-pnpm-settings.js', async (importOriginal) => {
	const { default: ensurePnpmSettings } = await importOriginal<
		typeof import('./src/cli/commands/helpers/ensure-pnpm-settings.js')
	>();

	const { default: fse } = await import('fs-extra');
	const { join, relative } = await import('node:path');
	const { fileURLToPath } = await import('node:url');
	const packages = fileURLToPath(new URL('..', import.meta.url));

	return {
		default: async (packageManager: string, targetPath: string) => {
			await ensurePnpmSettings(packageManager, targetPath);
			const settings = join(targetPath, 'pnpm-workspace.yaml');

			if (await fse.pathExists(settings)) {
				const link = (name: string) => `link:${relative(targetPath, join(packages, name))}`;

				// `add` installs into the bundle again, which a frozen lockfile, the default under CI, would refuse.
				await fse.appendFile(
					settings,
					`\nfrozenLockfile: false\n\noverrides:\n  '@cairncms/extensions-sdk': '${link(
						'extensions-sdk'
					)}'\n  '@cairncms/extensions-server-api': '${link('extensions-server-api')}'\n`
				);
			}
		},
	};
});

// Disjoint from every other test file's cleanup prefix, because the suites run
// in parallel and each afterAll sweeps its own prefix.
const testPrefix = 'temp-scaffold-confined';

const sdkRoot = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const serverApiRoot = dirname(require.resolve('@cairncms/extensions-server-api/package.json'));
const tscPath = require.resolve('typescript/bin/tsc');

/**
 * In this monorepo the author package resolves through a workspace-member
 * symlink straight to sibling source, which the build's containment rule
 * refuses by design (the linked-local-dependency shape). A real install lays
 * the package out as real files in a store directory reached through a
 * node_modules symlink, so the test materializes that registry shape inside
 * the scaffolded package.
 */
async function stageRegistryStyleDependency(dir: string): Promise<void> {
	const store = resolve(
		dir,
		'node_modules',
		'.pnpm',
		'cairncms-extensions-server-api@1.1.0',
		'node_modules',
		'@cairncms',
		'extensions-server-api'
	);

	await fse.ensureDir(store);
	await fse.copy(resolve(serverApiRoot, 'package.json'), resolve(store, 'package.json'), { dereference: true });
	await fse.copy(resolve(serverApiRoot, 'dist'), resolve(store, 'dist'), { dereference: true });

	await linkInPlace(store, resolve(dir, 'node_modules', '@cairncms', 'extensions-server-api'), 'dir');
}

async function linkInPlace(target: string, link: string, type: 'dir' | 'file'): Promise<void> {
	await fse.remove(link);
	await fse.ensureSymlink(target, link, type);
}

async function linkWorkspaceSdk(dir: string): Promise<void> {
	await linkInPlace(sdkRoot, resolve(dir, 'node_modules', '@cairncms', 'extensions-sdk'), 'dir');
}

async function stageTypeScriptDependencies(dir: string): Promise<void> {
	await stageRegistryStyleDependency(dir);
	await linkWorkspaceSdk(dir);

	// Concurrent scaffold installs rewrite the workspace's executable launchers.
	// Own this launcher so the generated typecheck script can always find the pinned compiler.
	await linkInPlace(tscPath, resolve(dir, 'node_modules', '.bin', 'tsc'), 'file');
}

afterAll(async () => {
	const testArtifacts = (await fse.readdir(process.cwd())).filter((file) => file.startsWith(testPrefix));

	for (const tempArtifact of testArtifacts) {
		await fse.remove(tempArtifact);
	}
});

function evalGlobal(code: string, globalName = 'CairnOperation'): { default: { id: string; handler: unknown } } {
	return new Function(`${code}\nreturn ${globalName};`)();
}

test.each(['javascript', 'typescript'])(
	'scaffolds, builds, and type-checks a confined operation (%s)',
	async (language) => {
		const dir = `${testPrefix}-${language}-${Date.now()}`;
		const short = languageToShort(language as 'javascript' | 'typescript');

		await create('operation', dir, { language, confined: true });

		const manifest = await fse.readJSON(resolve(dir, 'package.json'));
		const options = manifest['cairncms:extension'];

		expect(options.runtime).toBe('confined-server');
		expect(options.capabilities).toEqual({ log: true });
		expect(options.source).toEqual({ app: `src/app.${short}`, api: `src/api.${short}` });
		expect(options.path).toEqual({ app: 'dist/app.js', api: 'dist/api.js' });
		expect(manifest.devDependencies['@cairncms/extensions-server-api']).toBeDefined();
		expect(() => ExtensionManifest.parse(manifest)).not.toThrow();

		for (const file of [`api.${short}`, `app.${short}`]) {
			const source = await fse.readFile(resolve(dir, 'src', file), 'utf8');
			expect(source, file).toContain(`'${manifest.name}'`);
			expect(source, file).not.toContain('__extension_name__');
		}

		if (language === 'typescript') {
			await stageTypeScriptDependencies(dir);
		}

		await execa('node', ['../cli.js', 'build'], { cwd: dir });

		const artifact = await fse.readFile(resolve(dir, 'dist', 'api.js'), 'utf8');
		expect(artifact).toContain('var CairnOperation');
		expect(evalGlobal(artifact).default.id).toBe(manifest.name);
		expect(await fse.pathExists(resolve(dir, 'dist', 'app.js'))).toBe(true);

		if (language === 'typescript') {
			await execa(getPackageManager(), ['run', 'typecheck'], { cwd: dir });
		}
	},
	120_000
);

test.each(['javascript', 'typescript'])(
	'scaffolds, builds, and type-checks a confined endpoint (%s)',
	async (language) => {
		const dir = `${testPrefix}-endpoint-${language}-${Date.now()}`;
		const short = languageToShort(language as 'javascript' | 'typescript');

		await create('endpoint', dir, { language, confined: true });

		const manifest = await fse.readJSON(resolve(dir, 'package.json'));
		const options = manifest['cairncms:extension'];

		expect(options.runtime).toBe('confined-server');
		expect(options.capabilities).toEqual({ log: true, endpoint: { access: 'authenticated' } });
		expect(options.source).toBe(`src/index.${short}`);
		expect(options.path).toBe('dist/index.js');
		expect(manifest.devDependencies['@cairncms/extensions-server-api']).toBeDefined();
		expect(() => ExtensionManifest.parse(manifest)).not.toThrow();

		const source = await fse.readFile(resolve(dir, 'src', `index.${short}`), 'utf8');
		expect(source).toContain(`'${manifest.name}'`);
		expect(source).not.toContain('__extension_name__');

		if (language === 'typescript') {
			await stageTypeScriptDependencies(dir);
		}

		await execa('node', ['../cli.js', 'build'], { cwd: dir });

		const artifact = await fse.readFile(resolve(dir, 'dist', 'index.js'), 'utf8');
		expect(artifact).toContain('var CairnEndpoint');
		expect(evalGlobal(artifact, 'CairnEndpoint').default.id).toBe(manifest.name);

		if (language === 'typescript') {
			await execa(getPackageManager(), ['run', 'typecheck'], { cwd: dir });
		}
	},
	120_000
);

test.each(['javascript', 'typescript'])(
	'scaffolds, builds, and type-checks a confined hook (%s)',
	async (language) => {
		const dir = `${testPrefix}-hook-${language}-${Date.now()}`;
		const short = languageToShort(language as 'javascript' | 'typescript');

		await create('hook', dir, { language, confined: true });

		const manifest = await fse.readJSON(resolve(dir, 'package.json'));
		const options = manifest['cairncms:extension'];

		expect(options.runtime).toBe('confined-server');
		expect(options.capabilities).toEqual({ log: true });
		expect(options.events).toEqual({ action: ['items.create'] });
		expect(options.source).toBe(`src/index.${short}`);
		expect(options.path).toBe('dist/index.js');
		expect(manifest.devDependencies['@cairncms/extensions-server-api']).toBeDefined();
		expect(() => ExtensionManifest.parse(manifest)).not.toThrow();

		const source = await fse.readFile(resolve(dir, 'src', `index.${short}`), 'utf8');
		expect(source).toContain(`'${manifest.name}'`);
		expect(source).not.toContain('__extension_name__');

		if (language === 'typescript') {
			await stageTypeScriptDependencies(dir);
		}

		await execa('node', ['../cli.js', 'build'], { cwd: dir });

		const artifact = await fse.readFile(resolve(dir, 'dist', 'index.js'), 'utf8');
		expect(artifact).toContain('var CairnHook');
		expect(evalGlobal(artifact, 'CairnHook').default.id).toBe(manifest.name);

		// The built entry's declared handlers match the scaffolded manifest events.
		const config = evalGlobal(artifact, 'CairnHook').default as unknown as { actions: Record<string, unknown> };
		expect(Object.keys(config.actions)).toEqual(['items.create']);

		if (language === 'typescript') {
			await execa(getPackageManager(), ['run', 'typecheck'], { cwd: dir });
		}
	},
	120_000
);

test('scaffolds a confined bundle shell, fills it with add, and builds a probing artifact', async () => {
	const dir = `${testPrefix}-bundle-${Date.now()}`;

	await create('bundle', dir, { confined: true });

	// The empty confined shell: runtime once at the root, no entries yet, schema-valid.
	const shell = await fse.readJSON(resolve(dir, 'package.json'));
	expect(shell['cairncms:extension'].runtime).toBe('confined-server');
	expect(shell['cairncms:extension'].entries).toEqual([]);
	expect(shell.devDependencies['@cairncms/extensions-server-api']).toBeDefined();
	expect(() => ExtensionManifest.parse(shell)).not.toThrow();

	// A confined server entry and its app companion, the primary bundle shape.
	prompt.mockResolvedValueOnce({ type: 'operation', name: 'my-op', language: 'typescript' });
	await runAdd(resolve(dir));

	prompt.mockResolvedValueOnce({ type: 'interface', name: 'my-iface', language: 'typescript' });
	await runAdd(resolve(dir));

	await stageRegistryStyleDependency(dir);
	await linkWorkspaceSdk(dir);

	await execa('node', ['../cli.js', 'build'], { cwd: dir });

	// The server side builds to one probing CairnBundle artifact with the operation
	// entry under its `type:name` key, its config id the entry name.
	const apiArtifact = await fse.readFile(resolve(dir, 'dist', 'api.js'), 'utf8');
	expect(apiArtifact).toContain('var CairnBundle');

	const bundle = evalGlobal(apiArtifact, 'CairnBundle').default as unknown as Record<string, { id: string }>;
	expect(bundle['operation:my-op']?.id).toBe('my-op');

	// The app entry lands in the app bundle, not the confined server artifact.
	expect(await fse.pathExists(resolve(dir, 'dist', 'app.js'))).toBe(true);
}, 240_000);

test('refuses a confined scaffold for a type without a runtime contract', async () => {
	const result = await execa(
		'node',
		['cli.js', 'create', 'interface', `${testPrefix}-refuse-${Date.now()}`, '--confined'],
		{ reject: false }
	);

	expect(result.exitCode).toBe(1);
	expect(`${result.stdout}${result.stderr}`).toContain('interface');
}, 30_000);
