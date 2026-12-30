import { EXTENSION_LANGUAGES, EXTENSION_PKG_KEY, JAVASCRIPT_FILE_EXTS } from '@cairncms/constants';
import { execa } from 'execa';
import fse from 'fs-extra';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, expect, test, vi } from 'vitest';
import { create } from './src/cli/index.js';
import { languageToShort } from './src/cli/utils/languages.js';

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

				await fse.appendFile(
					settings,
					`\noverrides:\n  '@cairncms/extensions-sdk': '${link(
						'extensions-sdk'
					)}'\n  '@cairncms/extensions-server-api': '${link('extensions-server-api')}'\n`
				);
			}
		},
	};
});

const testPrefix = `temp-extension`;

afterAll(async () => {
	// Remove all temp test artifacts
	const testArtifacts = (await fse.readdir(process.cwd())).filter((file) => file.startsWith(testPrefix));

	for (const tempArtifact of testArtifacts) {
		await fse.remove(tempArtifact);
	}
});

function getConfigFileContent(configFileName: string) {
	switch (configFileName) {
		case 'extension.config.js':
		case 'extension.config.mjs':
			return `export default { plugins: [] };`;
		case 'extension.config.cjs':
			return `module.exports = { plugins: [] };`;
		default:
			return '';
	}
}

// Test one extension from each of app/api/hybrid extensions, and each config file names
test.each(
	['interface', 'endpoint', 'operation'].map((extensionType, index) => {
		return { extensionType, configFileName: `extension.config.${JAVASCRIPT_FILE_EXTS[index]}` };
	})
)(
	`create and build new $extensionType extension with $configFileName config file`,
	async ({ extensionType, configFileName }) => {
		const currentTime = Date.now();

		for (const language of EXTENSION_LANGUAGES) {
			const testExtensionPath = `${testPrefix}-${extensionType}-${language}-${currentTime}`;

			// Create
			await create(extensionType, testExtensionPath, { language });

			if (extensionType === 'operation') {
				expect(fse.pathExistsSync(resolve(testExtensionPath, 'src', `api.${languageToShort(language)}`))).toBe(true);
				expect(fse.pathExistsSync(resolve(testExtensionPath, 'src', `app.${languageToShort(language)}`))).toBe(true);
			} else {
				expect(fse.pathExistsSync(resolve(testExtensionPath, 'src', `index.${languageToShort(language)}`))).toBe(true);
			}

			// Add dummy config file to verify they are loaded properly when building the extension
			await fse.outputFile(resolve(testExtensionPath, configFileName), getConfigFileContent(configFileName));
			expect(fse.pathExistsSync(resolve(testExtensionPath, configFileName))).toBe(true);

			// Build
			await execa('node', ['../cli.js', 'build'], { cwd: testExtensionPath });

			if (extensionType === 'operation') {
				expect(fse.pathExistsSync(resolve(testExtensionPath, 'dist', 'api.js'))).toBe(true);
				expect(fse.pathExistsSync(resolve(testExtensionPath, 'dist', 'app.js'))).toBe(true);
			} else {
				expect(fse.pathExistsSync(resolve(testExtensionPath, 'dist', 'index.js'))).toBe(true);
			}
		}
	},
	// Bump up timeout duration as the build process can take slightly longer to complete
	30_000
);

type Format = 'esm' | 'cjs';

type ContentCase = {
	label: string;
	setupManifest?: (manifest: Record<string, any>) => void;
	buildArgs: string[];
	builtFile: string;
	expectFormat: Format;
};

function assertFormat(content: string, format: Format) {
	// `\bexport\b` matches the ESM keyword but rejects the CJS identifier `exports`.
	const esmExport = /\bexport\b/;
	const cjsExports = /\bmodule\.exports\b/;

	if (format === 'esm') {
		expect(content).toMatch(esmExport);
		expect(content).not.toMatch(cjsExports);
	} else {
		expect(content).toMatch(cjsExports);
		expect(content).not.toMatch(esmExport);
	}
}

test.each<ContentCase>([
	{
		label: 'scaffolded endpoint emits ESM via the default "type": "module"',
		buildArgs: ['build'],
		builtFile: 'dist/index.js',
		expectFormat: 'esm',
	},
	{
		label: 'endpoint without "type" emits CJS',
		setupManifest: (manifest) => {
			delete manifest['type'];
		},
		buildArgs: ['build'],
		builtFile: 'dist/index.js',
		expectFormat: 'cjs',
	},
	{
		label: '.mjs output extension forces ESM even when manifest has no "type"',
		setupManifest: (manifest) => {
			delete manifest['type'];
			manifest[EXTENSION_PKG_KEY].path = 'dist/index.mjs';
		},
		buildArgs: ['build'],
		builtFile: 'dist/index.mjs',
		expectFormat: 'esm',
	},
	{
		label: '.cjs output extension forces CJS even when manifest has "type": "module"',
		setupManifest: (manifest) => {
			manifest[EXTENSION_PKG_KEY].path = 'dist/index.cjs';
		},
		buildArgs: ['build'],
		builtFile: 'dist/index.cjs',
		expectFormat: 'cjs',
	},
	{
		label: 'explicit-CLI without manifest "type" emits CJS',
		setupManifest: (manifest) => {
			delete manifest['type'];
		},
		buildArgs: ['build', '-t', 'endpoint', '-i', 'src/index.js', '-o', 'dist/explicit.js'],
		builtFile: 'dist/explicit.js',
		expectFormat: 'cjs',
	},
	{
		label: 'explicit-CLI with manifest "type": "module" emits ESM',
		buildArgs: ['build', '-t', 'endpoint', '-i', 'src/index.js', '-o', 'dist/explicit.js'],
		builtFile: 'dist/explicit.js',
		expectFormat: 'esm',
	},
])(
	'$label',
	async ({ setupManifest, buildArgs, builtFile, expectFormat }) => {
		const currentTime = Date.now();

		const testExtensionPath = `${testPrefix}-content-${expectFormat}-${currentTime}-${Math.random()
			.toString(36)
			.slice(2, 8)}`;

		await create('endpoint', testExtensionPath, { language: 'javascript' });

		if (setupManifest) {
			const manifestPath = resolve(testExtensionPath, 'package.json');
			const manifest = await fse.readJson(manifestPath);
			setupManifest(manifest);
			await fse.writeJson(manifestPath, manifest, { spaces: '\t' });
		}

		await execa('node', ['../cli.js', ...buildArgs], { cwd: testExtensionPath });

		const builtFileParts = builtFile.split('/');
		const content = await fse.readFile(resolve(testExtensionPath, ...builtFileParts), 'utf-8');

		assertFormat(content, expectFormat);
	},
	30_000
);

function uniquePath(label: string) {
	return `${testPrefix}-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const bareDepImport = /from\s*['"]fixture-runtime-dep['"]/;
const subpathDepImport = /from\s*['"]fixture-runtime-dep\/sub['"]/;

async function addLocalRuntimeDep(extPath: string, depName: string, { subpath = false, optional = false } = {}) {
	const depDir = resolve(extPath, 'node_modules', depName);
	await fse.outputJson(resolve(depDir, 'package.json'), { name: depName, version: '1.0.0', main: 'index.js' });
	await fse.outputFile(resolve(depDir, 'index.js'), `module.exports = { marker: 'DEP_MAIN_MARKER' };\n`);

	if (subpath) {
		await fse.outputFile(resolve(depDir, 'sub.js'), `module.exports = { marker: 'DEP_SUB_MARKER' };\n`);
	}

	const field = optional ? 'optionalDependencies' : 'dependencies';
	const manifestPath = resolve(extPath, 'package.json');
	const manifest = await fse.readJson(manifestPath);
	manifest[field] = { ...(manifest[field] ?? {}), [depName]: '1.0.0' };
	await fse.writeJson(manifestPath, manifest, { spaces: '\t' });
}

async function addLocalSdk(extPath: string) {
	const dir = resolve(extPath, 'node_modules', '@cairncms', 'extensions-sdk');

	await fse.remove(dir);

	await fse.outputJson(resolve(dir, 'package.json'), {
		name: '@cairncms/extensions-sdk',
		version: '1.0.0',
		type: 'module',
		main: 'index.js',
	});

	await fse.outputFile(
		resolve(dir, 'index.js'),
		[`export const defineEndpoint = (config) => config;`, `export const defineHook = (config) => config;`, ``].join(
			'\n'
		)
	);
}

const sdkRoot = fileURLToPath(new URL('.', import.meta.url));
const pnpmMajor = Number(/(?:^|\s)pnpm\/(\d+)/.exec(process.env['npm_config_user_agent'] ?? '')?.[1] ?? 0);

/**
 * On pnpm 11 and later a scaffold here is a standalone project, so it must have its settings file and resolve the SDK
 * to this checkout. On earlier pnpm it belongs to the workspace and has no settings file.
 */
async function expectCheckoutSdk(extPath: string) {
	if (pnpmMajor < 11) return;

	expect(fse.pathExistsSync(resolve(extPath, 'pnpm-workspace.yaml'))).toBe(true);

	expect(await fse.realpath(resolve(extPath, 'node_modules', '@cairncms', 'extensions-sdk'))).toBe(
		await fse.realpath(sdkRoot)
	);
}

test('the stub SDK replaces a linked SDK without writing through the link', async () => {
	const ext = uniquePath('stub-link');
	const target = resolve(uniquePath('stub-target'));
	const installed = resolve(ext, 'node_modules', '@cairncms', 'extensions-sdk');

	await fse.outputJson(resolve(target, 'package.json'), { name: 'link-target', version: '9.9.9' });
	await fse.ensureSymlink(target, installed, 'dir');

	await addLocalSdk(ext);

	expect(await fse.readJson(resolve(target, 'package.json'))).toEqual({ name: 'link-target', version: '9.9.9' });
	expect(fse.pathExistsSync(resolve(target, 'index.js'))).toBe(false);
	expect((await fse.lstat(installed)).isSymbolicLink()).toBe(false);
	expect((await fse.readJson(resolve(installed, 'package.json'))).version).toBe('1.0.0');
});

test('node endpoint build externalizes declared runtime deps and subpaths, bundles relative source and the SDK', async () => {
	const ext = uniquePath('ext-node');
	await create('endpoint', ext, { language: 'javascript' });
	await expectCheckoutSdk(ext);
	await addLocalRuntimeDep(ext, 'fixture-runtime-dep', { subpath: true });
	await addLocalSdk(ext);

	await fse.outputFile(resolve(ext, 'src', 'helper.js'), `export const RELATIVE_HELPER = 'RELATIVE_HELPER_MARKER';\n`);

	await fse.outputFile(
		resolve(ext, 'src', 'index.js'),
		[
			`import { defineEndpoint } from '@cairncms/extensions-sdk';`,
			`import depMain from 'fixture-runtime-dep';`,
			`import depSub from 'fixture-runtime-dep/sub';`,
			`import { RELATIVE_HELPER } from './helper.js';`,
			`export default defineEndpoint((router) => {`,
			`	router.get('/', (_req, res) => res.json({ depMain, depSub, RELATIVE_HELPER }));`,
			`});`,
			``,
		].join('\n')
	);

	await execa('node', ['../cli.js', 'build', '--no-minify'], { cwd: ext });
	const out = await fse.readFile(resolve(ext, 'dist', 'index.js'), 'utf-8');

	expect(out).toMatch(bareDepImport);
	expect(out).toMatch(subpathDepImport);
	expect(out).toContain('RELATIVE_HELPER_MARKER');
	expect(out).not.toContain('@cairncms/extensions-sdk');
}, 30_000);

test('browser interface build bundles declared runtime deps instead of externalizing them', async () => {
	const ext = uniquePath('ext-browser');
	await create('interface', ext, { language: 'javascript' });
	await addLocalRuntimeDep(ext, 'fixture-runtime-dep');

	await fse.outputFile(
		resolve(ext, 'src', 'index.js'),
		[
			`import dep from 'fixture-runtime-dep';`,
			`export default {`,
			`	id: 'fixture-iface', name: 'Fixture', icon: 'box',`,
			`	component: { render: () => dep.marker }, types: ['string'],`,
			`};`,
			``,
		].join('\n')
	);

	await execa('node', ['../cli.js', 'build', '--no-minify'], { cwd: ext });
	const out = await fse.readFile(resolve(ext, 'dist', 'index.js'), 'utf-8');

	expect(out).toContain('DEP_MAIN_MARKER');
	expect(out).not.toMatch(bareDepImport);
}, 30_000);

test('operation build externalizes runtime deps on the api side but bundles them on the app side', async () => {
	const ext = uniquePath('ext-op');
	await create('operation', ext, { language: 'javascript' });
	await addLocalRuntimeDep(ext, 'fixture-runtime-dep');

	await fse.outputFile(
		resolve(ext, 'src', 'api.js'),
		[
			`import dep from 'fixture-runtime-dep';`,
			`export default { id: 'fixture-op', handler: () => dep.marker };`,
			``,
		].join('\n')
	);

	await fse.outputFile(
		resolve(ext, 'src', 'app.js'),
		[
			`import dep from 'fixture-runtime-dep';`,
			`export default { id: 'fixture-op', name: 'Fixture', icon: 'box', overview: () => [], options: [], marker: dep.marker };`,
			``,
		].join('\n')
	);

	await execa('node', ['../cli.js', 'build', '--no-minify'], { cwd: ext });
	const apiOut = await fse.readFile(resolve(ext, 'dist', 'api.js'), 'utf-8');
	const appOut = await fse.readFile(resolve(ext, 'dist', 'app.js'), 'utf-8');

	expect(apiOut).toMatch(bareDepImport);
	expect(appOut).toContain('DEP_MAIN_MARKER');
	expect(appOut).not.toMatch(bareDepImport);
}, 30_000);

test('bundle build externalizes runtime deps on the api side', async () => {
	const ext = uniquePath('ext-bundle');
	await create('endpoint', ext, { language: 'javascript' });
	await addLocalRuntimeDep(ext, 'fixture-runtime-dep');

	await fse.outputFile(
		resolve(ext, 'src', 'entry.js'),
		[
			`import dep from 'fixture-runtime-dep';`,
			`export default (router) => router.get('/', (_req, res) => res.json({ m: dep.marker }));`,
			``,
		].join('\n')
	);

	const entries = JSON.stringify([{ type: 'endpoint', name: 'bundled-endpoint', source: 'src/entry.js' }]);
	const output = JSON.stringify({ app: 'dist/app.js', api: 'dist/api.js' });

	await execa('node', ['../cli.js', 'build', '-t', 'bundle', '-i', entries, '-o', output, '--no-minify'], { cwd: ext });
	const apiOut = await fse.readFile(resolve(ext, 'dist', 'api.js'), 'utf-8');

	expect(apiOut).toMatch(bareDepImport);
}, 30_000);

test('an externalized runtime dep resolves from the extension package node_modules at load', async () => {
	const ext = uniquePath('ext-runtime');
	await create('endpoint', ext, { language: 'javascript' });
	await addLocalRuntimeDep(ext, 'fixture-runtime-dep');

	await fse.outputFile(
		resolve(ext, 'src', 'index.js'),
		[
			`import dep from 'fixture-runtime-dep';`,
			`export const depMarker = dep.marker;`,
			`export default (router) => router.get('/', (_req, res) => res.json({ m: dep.marker }));`,
			``,
		].join('\n')
	);

	await execa('node', ['../cli.js', 'build', '--no-minify'], { cwd: ext });
	const builtUrl = pathToFileURL(resolve(ext, 'dist', 'index.js')).href;
	const mod = await import(builtUrl);

	expect(mod.depMarker).toBe('DEP_MAIN_MARKER');
	expect(typeof mod.default).toBe('function');
}, 30_000);

test('node build externalizes optionalDependencies the same as dependencies', async () => {
	const ext = uniquePath('ext-optional');
	await create('endpoint', ext, { language: 'javascript' });
	await addLocalRuntimeDep(ext, 'fixture-runtime-dep', { optional: true });

	await fse.outputFile(
		resolve(ext, 'src', 'index.js'),
		[
			`import dep from 'fixture-runtime-dep';`,
			`export default (router) => router.get('/', (_req, res) => res.json({ m: dep.marker }));`,
			``,
		].join('\n')
	);

	await execa('node', ['../cli.js', 'build', '--no-minify'], { cwd: ext });
	const out = await fse.readFile(resolve(ext, 'dist', 'index.js'), 'utf-8');

	expect(out).toMatch(bareDepImport);
}, 30_000);

test('node build leaves Node builtin imports external', async () => {
	const ext = uniquePath('ext-builtin');
	await create('endpoint', ext, { language: 'javascript' });

	await fse.outputFile(
		resolve(ext, 'src', 'index.js'),
		[
			`import os from 'node:os';`,
			`import path from 'path';`,
			`export default (router) => router.get('/', (_req, res) => res.json({ p: path.basename(String(os.hostname())) }));`,
			``,
		].join('\n')
	);

	await execa('node', ['../cli.js', 'build', '--no-minify'], { cwd: ext });
	const out = await fse.readFile(resolve(ext, 'dist', 'index.js'), 'utf-8');

	expect(out).toMatch(/from\s*['"]node:os['"]/);
	expect(out).toMatch(/from\s*['"]path['"]/);
}, 30_000);

test('build emits no source map by default and an external source map with --sourcemap', async () => {
	const ext = uniquePath('ext-sourcemap');

	await fse.outputJson(
		resolve(ext, 'package.json'),
		{ name: 'cairncms-extension-sm', version: '1.0.0', type: 'module' },
		{ spaces: '\t' }
	);

	await fse.outputFile(
		resolve(ext, 'src', 'index.js'),
		`export default (router) => router.get('/', (_req, res) => res.json({ ok: true }));\n`
	);

	const buildArgs = ['../cli.js', 'build', '-t', 'endpoint', '-i', 'src/index.js', '-o', 'dist/index.js'];

	await execa('node', buildArgs, { cwd: ext });
	expect(fse.pathExistsSync(resolve(ext, 'dist', 'index.js.map'))).toBe(false);
	expect(await fse.readFile(resolve(ext, 'dist', 'index.js'), 'utf-8')).not.toContain('sourceMappingURL');

	await execa('node', [...buildArgs, '--sourcemap'], { cwd: ext });
	expect(fse.pathExistsSync(resolve(ext, 'dist', 'index.js.map'))).toBe(true);
	expect(await fse.readFile(resolve(ext, 'dist', 'index.js'), 'utf-8')).toContain('sourceMappingURL=index.js.map');
}, 30_000);

test('operation build emits maps and sourceMappingURL comments for both the app and api sides', async () => {
	const ext = uniquePath('ext-op-sourcemap');

	await fse.outputJson(
		resolve(ext, 'package.json'),
		{
			name: 'cairncms-extension-op-sm',
			version: '1.0.0',
			type: 'module',
			[EXTENSION_PKG_KEY]: {
				type: 'operation',
				path: { app: 'dist/app.js', api: 'dist/api.js' },
				source: { app: 'src/app.js', api: 'src/api.js' },
				host: '^1.1.0',
			},
		},
		{ spaces: '\t' }
	);

	await fse.outputFile(
		resolve(ext, 'src', 'app.js'),
		`export default { id: 'op-sm', name: 'Op SM', icon: 'box', overview: () => [], options: [] };\n`
	);

	await fse.outputFile(
		resolve(ext, 'src', 'api.js'),
		`export default { id: 'op-sm', handler: () => ({ ok: true }) };\n`
	);

	await execa('node', ['../cli.js', 'build', '--sourcemap'], { cwd: ext });

	expect(fse.pathExistsSync(resolve(ext, 'dist', 'app.js.map'))).toBe(true);
	expect(fse.pathExistsSync(resolve(ext, 'dist', 'api.js.map'))).toBe(true);
	expect(await fse.readFile(resolve(ext, 'dist', 'app.js'), 'utf-8')).toContain('sourceMappingURL=app.js.map');
	expect(await fse.readFile(resolve(ext, 'dist', 'api.js'), 'utf-8')).toContain('sourceMappingURL=api.js.map');
}, 30_000);

test('create and build a new item-view extension', async () => {
	const currentTime = Date.now();

	for (const language of EXTENSION_LANGUAGES) {
		const testExtensionPath = `${testPrefix}-item-view-${language}-${currentTime}`;

		await create('item-view', testExtensionPath, { language });

		expect(fse.pathExistsSync(resolve(testExtensionPath, 'src', `index.${languageToShort(language)}`))).toBe(true);

		await execa('node', ['../cli.js', 'build'], { cwd: testExtensionPath });

		expect(fse.pathExistsSync(resolve(testExtensionPath, 'dist', 'index.js'))).toBe(true);
	}
}, 30_000);

test('builds a bundle with an item-view entry into a loadable app bundle under the hyphenated key', async () => {
	const ext = uniquePath('iv-bundle');

	await fse.outputJson(
		resolve(ext, 'package.json'),
		{
			name: 'cairncms-extension-iv-bundle',
			version: '1.0.0',
			type: 'module',
			[EXTENSION_PKG_KEY]: {
				type: 'bundle',
				path: { app: 'dist/app.js', api: 'dist/api.js' },
				entries: [{ type: 'item-view', name: 'iv', source: 'src/iv/index.js' }],
				host: '^1.1.0',
			},
		},
		{ spaces: '\t' }
	);

	await fse.outputFile(
		resolve(ext, 'src', 'iv', 'index.js'),
		`import Pane from './item-view.vue';\nexport default { id: 'iv', name: 'IV', icon: 'box', placements: { splitPane: { component: Pane } } };\n`
	);

	await fse.outputFile(
		resolve(ext, 'src', 'iv', 'item-view.vue'),
		`<template>\n\t<div class="pane" />\n</template>\n\n<script>\nexport default {};\n</script>\n`
	);

	await execa('node', ['../cli.js', 'build'], { cwd: ext });

	const mod = await import(pathToFileURL(resolve(ext, 'dist', 'app.js')).href);

	expect(mod['item-views']).toHaveLength(1);
	expect(mod['item-views'][0].id).toBe('iv');
}, 30_000);

const minifiedEndpointSource = [
	`class SlugRegistry {`,
	`	#seen = new Map();`,
	``,
	`	claim(base) {`,
	`		const count = this.#seen.get(base) ?? 0;`,
	`		this.#seen.set(base, count + 1);`,
	'		return count === 0 ? base : `${base}-${count + 1}`;',
	`	}`,
	`}`,
	``,
	`function* pairs(list) {`,
	`	for (let index = 0; index < list.length; index += 2) {`,
	`		yield list.slice(index, index + 2);`,
	`	}`,
	`}`,
	``,
	`async function collectSlugs(titles) {`,
	`	const registry = new SlugRegistry();`,
	`	const distinctiveLocalSlugAccumulator = [];`,
	``,
	`	for await (const title of titles) {`,
	`		distinctiveLocalSlugAccumulator.push(registry.claim(title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')));`,
	`	}`,
	``,
	`	return distinctiveLocalSlugAccumulator;`,
	`}`,
	``,
	`export default (router) => {`,
	`	router.get('/', async (_req, res) => {`,
	`		const slugs = await collectSlugs(['Hello World', 'hello world', ' Second Post ']);`,
	`		res.json({ slugs, pairs: [...pairs(slugs)].map((pair) => pair.length) });`,
	`	});`,
	`};`,
	``,
].join('\n');

type EndpointRegistration = (router: Record<string, unknown>) => void;

type MinifiedFormatCase = {
	label: string;
	setupManifest?: (manifest: Record<string, any>) => void;
	load: (builtFile: string) => Promise<EndpointRegistration>;
};

test.each<MinifiedFormatCase>([
	{
		label: 'ESM',
		load: async (builtFile) => (await import(pathToFileURL(builtFile).href)).default,
	},
	{
		label: 'CommonJS',
		setupManifest: (manifest) => {
			delete manifest['type'];
		},
		load: async (builtFile) => createRequire(import.meta.url)(builtFile),
	},
])(
	'default minified $label endpoint build registers its route and returns the computed response',
	async ({ setupManifest, load }) => {
		const ext = uniquePath('ext-minified');
		await create('endpoint', ext, { language: 'javascript' });

		if (setupManifest) {
			const manifestPath = resolve(ext, 'package.json');
			const manifest = await fse.readJson(manifestPath);
			setupManifest(manifest);
			await fse.writeJson(manifestPath, manifest, { spaces: '\t' });
		}

		await fse.outputFile(resolve(ext, 'src', 'index.js'), minifiedEndpointSource);

		await execa('node', ['../cli.js', 'build'], { cwd: ext });

		const builtFile = resolve(ext, 'dist', 'index.js');
		expect(await fse.readFile(builtFile, 'utf-8')).not.toContain('distinctiveLocalSlugAccumulator');

		const register = await load(builtFile);
		expect(typeof register).toBe('function');

		const routes: { method: string; path: string; handler: (req: unknown, res: unknown) => unknown }[] = [];

		const router = Object.fromEntries(
			['get', 'post', 'put', 'patch', 'delete'].map((method) => [
				method,
				(path: string, handler: (req: unknown, res: unknown) => unknown) => {
					routes.push({ method, path, handler });
				},
			])
		);

		register(router);

		expect(routes.map(({ method, path }) => `${method} ${path}`)).toEqual(['get /']);

		let body: unknown;

		await routes[0]!.handler(
			{},
			{
				json: (value: unknown) => {
					body = value;
				},
			}
		);

		expect(body).toEqual({ slugs: ['hello-world', 'hello-world-2', 'second-post'], pairs: [2, 1] });
	},
	30_000
);
