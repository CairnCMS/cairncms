import {
	API_SHARED_DEPS,
	APP_EXTENSION_TYPES,
	APP_SHARED_DEPS,
	EXTENSION_PKG_KEY,
	EXTENSION_TYPES,
	ExtensionManifest,
	ExtensionOptionsBundleEntries,
	HYBRID_EXTENSION_TYPES,
} from '@cairncms/constants';
import type {
	ApiExtensionType,
	AppExtensionType,
	ExtensionOptionsBundleEntry,
	ExtensionManifest as TExtensionManifest,
} from '@cairncms/types';
import { isIn, isTypeIn } from '@cairncms/utils';
import commonjsDefault from '@rollup/plugin-commonjs';
import jsonDefault from '@rollup/plugin-json';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import replaceDefault from '@rollup/plugin-replace';
import terserDefault from '@rollup/plugin-terser';
import virtualDefault from '@rollup/plugin-virtual';
import chalk from 'chalk';
import fse from 'fs-extra';
import ora from 'ora';
import { builtinModules } from 'node:module';
import path from 'path';
import type { Plugin, RollupError, RollupOptions, OutputOptions as RollupOutputOptions } from 'rollup';
import { rollup, watch as rollupWatch } from 'rollup';
import esbuildDefault from 'rollup-plugin-esbuild';
import stylesDefault from 'rollup-plugin-styles';
import vueDefault from '@vitejs/plugin-vue';
import type { Format, RollupConfig, RollupMode } from '../types.js';
import { getFileExt } from '../utils/file.js';
import { clear, log } from '../utils/logger.js';
import tryParseJson from '../utils/try-parse-json.js';
import {
	buildConfinedServerEntry,
	ConfinedBuildError,
	watchConfinedServerEntry,
	type ConfinedGuestGlobal,
} from './helpers/build-confined-server-entry.js';
import generateBundleEntrypoint from './helpers/generate-bundle-entrypoint.js';
import generateConfinedBundleEntrypoint from './helpers/generate-confined-bundle-entrypoint.js';
import loadConfig from './helpers/load-config.js';
import { validateSplitEntrypointOption } from './helpers/validate-cli-options.js';

// Rollup plugins ship with CJS-style `default` exports but are typed as the module itself;
// the cast unwraps virtual to the real function. @vitejs/plugin-vue is ESM, so its default is
// already the plugin factory and needs no unwrap.
const virtual = virtualDefault as unknown as typeof virtualDefault.default;
const vue = vueDefault;
const esbuild = esbuildDefault as unknown as typeof esbuildDefault.default;
const styles = stylesDefault as unknown as typeof stylesDefault.default;
const commonjs = commonjsDefault as unknown as typeof commonjsDefault.default;
const json = jsonDefault as unknown as typeof jsonDefault.default;
const replace = replaceDefault as unknown as typeof replaceDefault.default;
const terser = terserDefault as unknown as typeof terserDefault.default;

type BuildOptions = {
	type?: string;
	input?: string;
	output?: string;
	watch?: boolean;
	minify?: boolean;
	sourcemap?: boolean;
};

export default async function build(options: BuildOptions): Promise<void> {
	const watch = options.watch ?? false;
	const sourcemap = options.sourcemap ?? false;
	const minify = options.minify ?? false;

	if (!options.type && !options.input && !options.output) {
		const packagePath = path.resolve('package.json');

		if (!(await fse.pathExists(packagePath))) {
			log(`Current directory is not a valid package.`, 'error');
			process.exit(1);
		}

		let extensionManifest: TExtensionManifest;
		let packageJson: Record<string, any>;

		try {
			packageJson = await fse.readJSON(packagePath);
			extensionManifest = ExtensionManifest.parse(packageJson);
		} catch (err) {
			log(`Current directory is not a valid CairnCMS extension.`, 'error');
			process.exit(1);
		}

		const extensionOptions = extensionManifest[EXTENSION_PKG_KEY];
		const runtimeDeps = collectRuntimeDeps(packageJson);

		const format: Format = extensionManifest.type === 'module' ? 'esm' : 'cjs';

		if ('runtime' in extensionOptions && extensionOptions.runtime === 'confined-server') {
			if (extensionOptions.type === 'operation') {
				await buildConfinedHybridExtension({
					inputApp: extensionOptions.source.app,
					inputApi: extensionOptions.source.api,
					outputApp: extensionOptions.path.app,
					outputApi: extensionOptions.path.api,
					format,
					watch,
					sourcemap,
					minify,
				});

				return;
			}

			if (extensionOptions.type === 'endpoint' || extensionOptions.type === 'hook') {
				await buildConfinedApiExtension({
					input: extensionOptions.source,
					output: extensionOptions.path,
					globalName: extensionOptions.type === 'hook' ? 'CairnHook' : 'CairnEndpoint',
					watch,
				});

				return;
			}

			if (extensionOptions.type === 'bundle') {
				await buildConfinedBundleExtension({
					entries: extensionOptions.entries,
					outputApp: extensionOptions.path.app,
					outputApi: extensionOptions.path.api,
					format,
					watch,
					sourcemap,
					minify,
				});

				return;
			}

			// The schema only admits confined-server on these types, so this is a
			// defensive fallback rather than a reachable path for a valid manifest.
			log(`Type ${chalk.bold(extensionOptions.type)} cannot be built confined.`, 'error');

			// Exit through the natural end of the process so piped stdio flushes
			// the refusal message before the nonzero code lands.
			process.exitCode = 1;
			return;
		}

		if (extensionOptions.type === 'bundle') {
			await buildBundleExtension({
				entries: extensionOptions.entries,
				outputApp: extensionOptions.path.app,
				outputApi: extensionOptions.path.api,
				format,
				watch,
				sourcemap,
				minify,
				runtimeDeps,
			});
		} else if (isTypeIn(extensionOptions, HYBRID_EXTENSION_TYPES)) {
			await buildHybridExtension({
				inputApp: extensionOptions.source.app,
				inputApi: extensionOptions.source.api,
				outputApp: extensionOptions.path.app,
				outputApi: extensionOptions.path.api,
				format,
				watch,
				sourcemap,
				minify,
				runtimeDeps,
			});
		} else {
			await buildAppOrApiExtension({
				type: extensionOptions.type,
				input: extensionOptions.source,
				output: extensionOptions.path,
				format,
				watch,
				sourcemap,
				minify,
				runtimeDeps,
			});
		}
	} else {
		const type = options.type;
		const input = options.input;
		const output = options.output;

		if (!type) {
			log(`Extension type has to be specified using the ${chalk.blue('[-t, --type <type>]')} option.`, 'error');
			process.exit(1);
		}

		if (!isIn(type, EXTENSION_TYPES)) {
			log(
				`Extension type ${chalk.bold(type)} is not supported. Available extension types: ${EXTENSION_TYPES.map((t) =>
					chalk.bold.magenta(t)
				).join(', ')}.`,
				'error'
			);

			process.exit(1);
		}

		if (!input) {
			log(`Extension entrypoint has to be specified using the ${chalk.blue('[-i, --input <file>]')} option.`, 'error');
			process.exit(1);
		}

		if (!output) {
			log(
				`Extension output file has to be specified using the ${chalk.blue('[-o, --output <file>]')} option.`,
				'error'
			);

			process.exit(1);
		}

		let format: Format = 'cjs';
		let runtimeDeps: string[] = [];
		const manifestPath = path.resolve('package.json');

		if (await fse.pathExists(manifestPath)) {
			const manifest = await fse.readJSON(manifestPath).catch(() => null);

			if (manifest?.[EXTENSION_PKG_KEY]?.runtime === 'confined-server') {
				log(
					`This package declares the confined runtime. Run ${chalk.blue(
						'cairncms-extension build'
					)} without explicit entrypoint arguments so the manifest drives the build.`,
					'error'
				);

				process.exitCode = 1;
				return;
			}

			if (manifest?.type === 'module') format = 'esm';
			runtimeDeps = collectRuntimeDeps(manifest);
		}

		if (type === 'bundle') {
			const entries = ExtensionOptionsBundleEntries.safeParse(tryParseJson(input));
			const splitOutput = tryParseJson(output);

			if (entries.success === false) {
				log(
					`Input option needs to be of the format ${chalk.blue(
						`[-i '[{"type":"<extension-type>","name":"<extension-name>","source":<entrypoint>}]']`
					)}.`,
					'error'
				);

				process.exit(1);
			}

			if (!validateSplitEntrypointOption(splitOutput)) {
				log(
					`Output option needs to be of the format ${chalk.blue(
						`[-o '{"app":"<app-entrypoint>","api":"<api-entrypoint>"}']`
					)}.`,
					'error'
				);

				process.exit(1);
			}

			await buildBundleExtension({
				entries: entries.data,
				outputApp: splitOutput.app,
				outputApi: splitOutput.api,
				format,
				watch,
				sourcemap,
				minify,
				runtimeDeps,
			});
		} else if (isIn(type, HYBRID_EXTENSION_TYPES)) {
			const splitInput = tryParseJson(input);
			const splitOutput = tryParseJson(output);

			if (!validateSplitEntrypointOption(splitInput)) {
				log(
					`Input option needs to be of the format ${chalk.blue(
						`[-i '{"app":"<app-entrypoint>","api":"<api-entrypoint>"}']`
					)}.`,
					'error'
				);

				process.exit(1);
			}

			if (!validateSplitEntrypointOption(splitOutput)) {
				log(
					`Output option needs to be of the format ${chalk.blue(
						`[-o '{"app":"<app-entrypoint>","api":"<api-entrypoint>"}']`
					)}.`,
					'error'
				);

				process.exit(1);
			}

			await buildHybridExtension({
				inputApp: splitInput.app,
				inputApi: splitInput.api,
				outputApp: splitOutput.app,
				outputApi: splitOutput.api,
				format,
				watch,
				sourcemap,
				minify,
				runtimeDeps,
			});
		} else {
			await buildAppOrApiExtension({
				type,
				input,
				output,
				format,
				watch,
				sourcemap,
				minify,
				runtimeDeps,
			});
		}
	}
}

async function buildAppOrApiExtension({
	type,
	input,
	output,
	format,
	watch,
	sourcemap,
	minify,
	runtimeDeps,
}: {
	type: AppExtensionType | ApiExtensionType;
	input: string;
	output: string;
	format: Format;
	watch: boolean;
	sourcemap: boolean;
	minify: boolean;
	runtimeDeps: string[];
}) {
	if (!(await fse.pathExists(input)) || !(await fse.stat(input)).isFile()) {
		log(`Entrypoint ${chalk.bold(input)} does not exist.`, 'error');
		process.exit(1);
	}

	if (output.length === 0) {
		log(`Output file can not be empty.`, 'error');
		process.exit(1);
	}

	const config = await loadConfig();
	const plugins = config.plugins ?? [];

	const mode = isIn(type, APP_EXTENSION_TYPES) ? 'browser' : 'node';

	const rollupOptions = getRollupOptions({ mode, input, sourcemap, minify, plugins, runtimeDeps });
	const rollupOutputOptions = getRollupOutputOptions({ mode, output, format, sourcemap });

	if (watch) {
		await watchExtension({ rollupOptions, rollupOutputOptions });
	} else {
		await buildExtension({ rollupOptions, rollupOutputOptions });
	}
}

async function buildHybridExtension({
	inputApp,
	inputApi,
	outputApp,
	outputApi,
	format,
	watch,
	sourcemap,
	minify,
	runtimeDeps,
}: {
	inputApp: string;
	inputApi: string;
	outputApp: string;
	outputApi: string;
	format: Format;
	watch: boolean;
	sourcemap: boolean;
	minify: boolean;
	runtimeDeps: string[];
}) {
	if (!(await fse.pathExists(inputApp)) || !(await fse.stat(inputApp)).isFile()) {
		log(`App entrypoint ${chalk.bold(inputApp)} does not exist.`, 'error');
		process.exit(1);
	}

	if (!(await fse.pathExists(inputApi)) || !(await fse.stat(inputApi)).isFile()) {
		log(`API entrypoint ${chalk.bold(inputApi)} does not exist.`, 'error');
		process.exit(1);
	}

	if (outputApp.length === 0) {
		log(`App output file can not be empty.`, 'error');
		process.exit(1);
	}

	if (outputApi.length === 0) {
		log(`API output file can not be empty.`, 'error');
		process.exit(1);
	}

	const config = await loadConfig();
	const plugins = config.plugins ?? [];

	const rollupOptionsApp = getRollupOptions({
		mode: 'browser',
		input: inputApp,
		sourcemap,
		minify,
		plugins,
	});

	const rollupOptionsApi = getRollupOptions({
		mode: 'node',
		input: inputApi,
		sourcemap,
		minify,
		plugins,
		runtimeDeps,
	});

	const rollupOutputOptionsApp = getRollupOutputOptions({ mode: 'browser', output: outputApp, format, sourcemap });
	const rollupOutputOptionsApi = getRollupOutputOptions({ mode: 'node', output: outputApi, format, sourcemap });

	const rollupOptionsAll = [
		{ rollupOptions: rollupOptionsApp, rollupOutputOptions: rollupOutputOptionsApp },
		{ rollupOptions: rollupOptionsApi, rollupOutputOptions: rollupOutputOptionsApi },
	];

	if (watch) {
		await watchExtension(rollupOptionsAll);
	} else {
		await buildExtension(rollupOptionsAll);
	}
}

async function buildConfinedHybridExtension({
	inputApp,
	inputApi,
	outputApp,
	outputApi,
	format,
	watch,
	sourcemap,
	minify,
}: {
	inputApp: string;
	inputApi: string;
	outputApp: string;
	outputApi: string;
	format: Format;
	watch: boolean;
	sourcemap: boolean;
	minify: boolean;
}) {
	if (!(await fse.pathExists(inputApp)) || !(await fse.stat(inputApp)).isFile()) {
		log(`App entrypoint ${chalk.bold(inputApp)} does not exist.`, 'error');
		process.exitCode = 1;
		return;
	}

	if (!(await fse.pathExists(inputApi)) || !(await fse.stat(inputApi)).isFile()) {
		log(`API entrypoint ${chalk.bold(inputApi)} does not exist.`, 'error');
		process.exitCode = 1;
		return;
	}

	if (outputApp.length === 0) {
		log(`App output file can not be empty.`, 'error');
		process.exitCode = 1;
		return;
	}

	if (outputApi.length === 0) {
		log(`API output file can not be empty.`, 'error');
		process.exitCode = 1;
		return;
	}

	const config = await loadConfig();
	const plugins = config.plugins ?? [];
	const root = path.resolve('.');

	// The app entry keeps the v1 browser build. The api entry is the confined
	// artifact: deterministic IIFE, no externals, containment-checked, so the
	// minify and sourcemap flags deliberately do not apply to it.
	const rollupOptionsApp = getRollupOptions({
		mode: 'browser',
		input: inputApp,
		sourcemap,
		minify,
		plugins,
	});

	const rollupOutputOptionsApp = getRollupOutputOptions({ mode: 'browser', output: outputApp, format, sourcemap });
	const appConfig = { rollupOptions: rollupOptionsApp, rollupOutputOptions: rollupOutputOptionsApp };

	if (watch) {
		await watchConfinedServerEntry({
			input: inputApi,
			root,
			output: outputApi,
			onRebuild: (result) => {
				if (result.ok) {
					log(chalk.bold.green('Confined server entry built.'));
				} else {
					log(`Confined server entry failed: ${result.message}`, 'error');
				}
			},
		});

		await watchExtension(appConfig);
	} else {
		try {
			await buildConfinedServerEntry({ input: inputApi, root, output: outputApi });
		} catch (error) {
			const message =
				error instanceof ConfinedBuildError ? error.message : 'the confined server entry could not be built';

			log(`Confined server entry failed: ${message}`, 'error');
			process.exitCode = 1;
			return;
		}

		await buildExtension(appConfig);
	}
}

/**
 * Builds a confined api-only extension: a single server entry compiled into the
 * confined artifact under the contract's global, with no browser build beside it.
 */
async function buildConfinedApiExtension({
	input,
	output,
	globalName,
	watch,
}: {
	input: string;
	output: string;
	globalName: ConfinedGuestGlobal;
	watch: boolean;
}) {
	if (!(await fse.pathExists(input)) || !(await fse.stat(input)).isFile()) {
		log(`Entrypoint ${chalk.bold(input)} does not exist.`, 'error');
		process.exitCode = 1;
		return;
	}

	if (output.length === 0) {
		log(`Output file can not be empty.`, 'error');
		process.exitCode = 1;
		return;
	}

	const root = path.resolve('.');

	if (watch) {
		await watchConfinedServerEntry({
			input,
			root,
			output,
			globalName,
			onRebuild: (result) => {
				if (result.ok) {
					log(chalk.bold.green('Confined server entry built.'));
				} else {
					log(`Confined server entry failed: ${result.message}`, 'error');
				}
			},
		});

		return;
	}

	try {
		await buildConfinedServerEntry({ input, root, output, globalName });
	} catch (error) {
		const message =
			error instanceof ConfinedBuildError ? error.message : 'the confined server entry could not be built';

		log(`Confined server entry failed: ${message}`, 'error');
		process.exitCode = 1;
		return;
	}

	log(chalk.bold.green('Confined server entry built.'));
}

/**
 * Builds a confined bundle: the app side keeps the ordinary browser bundle of the
 * app entries, and the server side is one confined `CairnBundle` artifact assembled
 * from the declared server entries, containment-checked like every confined build.
 */
async function buildConfinedBundleExtension({
	entries,
	outputApp,
	outputApi,
	format,
	watch,
	sourcemap,
	minify,
}: {
	entries: ExtensionOptionsBundleEntry[];
	outputApp: string;
	outputApi: string;
	format: Format;
	watch: boolean;
	sourcemap: boolean;
	minify: boolean;
}) {
	if (outputApp.length === 0) {
		log(`App output file can not be empty.`, 'error');
		process.exitCode = 1;
		return;
	}

	if (outputApi.length === 0) {
		log(`API output file can not be empty.`, 'error');
		process.exitCode = 1;
		return;
	}

	const config = await loadConfig();
	const plugins = config.plugins ?? [];
	const root = path.resolve('.');

	const entrypointApp = generateBundleEntrypoint('app', entries);

	const rollupOptionsApp = getRollupOptions({
		mode: 'browser',
		input: { entry: entrypointApp },
		sourcemap,
		minify,
		plugins,
	});

	const rollupOutputOptionsApp = getRollupOutputOptions({ mode: 'browser', output: outputApp, format, sourcemap });
	const appConfig = { rollupOptions: rollupOptionsApp, rollupOutputOptions: rollupOutputOptionsApp };

	const stdin = generateConfinedBundleEntrypoint(entries);

	if (watch) {
		await watchConfinedServerEntry({
			stdin,
			root,
			output: outputApi,
			globalName: 'CairnBundle',
			onRebuild: (result) => {
				if (result.ok) {
					log(chalk.bold.green('Confined bundle server entry built.'));
				} else {
					log(`Confined bundle server entry failed: ${result.message}`, 'error');
				}
			},
		});

		await watchExtension([appConfig]);
		return;
	}

	try {
		await buildConfinedServerEntry({ stdin, root, output: outputApi, globalName: 'CairnBundle' });
	} catch (error) {
		const message =
			error instanceof ConfinedBuildError ? error.message : 'the confined server entry could not be built';

		log(`Confined bundle server entry failed: ${message}`, 'error');
		process.exitCode = 1;
		return;
	}

	await buildExtension([appConfig]);
}

async function buildBundleExtension({
	entries,
	outputApp,
	outputApi,
	format,
	watch,
	sourcemap,
	minify,
	runtimeDeps,
}: {
	entries: ExtensionOptionsBundleEntry[];
	outputApp: string;
	outputApi: string;
	format: Format;
	watch: boolean;
	sourcemap: boolean;
	minify: boolean;
	runtimeDeps: string[];
}) {
	if (outputApp.length === 0) {
		log(`App output file can not be empty.`, 'error');
		process.exit(1);
	}

	if (outputApi.length === 0) {
		log(`API output file can not be empty.`, 'error');
		process.exit(1);
	}

	const config = await loadConfig();
	const plugins = config.plugins ?? [];

	const entrypointApp = generateBundleEntrypoint('app', entries);
	const entrypointApi = generateBundleEntrypoint('api', entries);

	const rollupOptionsApp = getRollupOptions({
		mode: 'browser',
		input: { entry: entrypointApp },
		sourcemap,
		minify,
		plugins,
	});

	const rollupOptionsApi = getRollupOptions({
		mode: 'node',
		input: { entry: entrypointApi },
		sourcemap,
		minify,
		plugins,
		runtimeDeps,
	});

	const rollupOutputOptionsApp = getRollupOutputOptions({ mode: 'browser', output: outputApp, format, sourcemap });
	const rollupOutputOptionsApi = getRollupOutputOptions({ mode: 'node', output: outputApi, format, sourcemap });

	const rollupOptionsAll = [
		{ rollupOptions: rollupOptionsApp, rollupOutputOptions: rollupOutputOptionsApp },
		{ rollupOptions: rollupOptionsApi, rollupOutputOptions: rollupOutputOptionsApi },
	];

	if (watch) {
		await watchExtension(rollupOptionsAll);
	} else {
		await buildExtension(rollupOptionsAll);
	}
}

async function buildExtension(config: RollupConfig | RollupConfig[]) {
	const configs = Array.isArray(config) ? config : [config];

	const spinner = ora(chalk.bold('Building CairnCMS extension...')).start();

	const result = await Promise.all(
		configs.map(async (c) => {
			try {
				const bundle = await rollup(c.rollupOptions);

				await bundle.write(c.rollupOutputOptions);
				await bundle.close();
			} catch (error) {
				return formatRollupError(error as RollupError);
			}

			return null;
		})
	);

	const resultErrors = result.filter((r) => r !== null);

	if (resultErrors.length > 0) {
		spinner.fail(chalk.bold('Failed'));

		log(resultErrors.join('\n\n'));

		process.exit(1);
	} else {
		spinner.succeed(chalk.bold('Done'));
	}
}

async function watchExtension(config: RollupConfig | RollupConfig[]) {
	const configs = Array.isArray(config) ? config : [config];

	const spinner = ora(chalk.bold('Building CairnCMS extension...'));

	let buildCount = 0;

	for (const c of configs) {
		const watcher = rollupWatch({
			...c.rollupOptions,
			output: c.rollupOutputOptions,
		});

		watcher.on('event', async (event) => {
			switch (event.code) {
				case 'BUNDLE_START':
					if (buildCount === 0) {
						clear();
						spinner.start();
					}

					buildCount++;
					break;
				case 'BUNDLE_END':
					await event.result.close();

					buildCount--;

					if (buildCount === 0) {
						spinner.succeed(chalk.bold('Done'));
						log(chalk.bold.green('Watching files for changes...'));
					}

					break;

				case 'ERROR': {
					buildCount--;

					spinner.fail(chalk.bold('Failed'));
					log(formatRollupError(event.error));

					if (buildCount > 0) {
						spinner.start();
					}

					break;
				}

				case 'START':
				case 'END':
					break;
			}
		});
	}
}

function collectRuntimeDeps(pkg: Record<string, any> | null): string[] {
	return [...Object.keys(pkg?.['dependencies'] ?? {}), ...Object.keys(pkg?.['optionalDependencies'] ?? {})];
}

function createNodeExternal(runtimeDeps: string[]) {
	const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
	const packages = [...API_SHARED_DEPS, ...runtimeDeps];

	return (id: string) => {
		if (builtins.has(id)) return true;
		return packages.some((pkg) => id === pkg || id.startsWith(`${pkg}/`));
	};
}

function getRollupOptions({
	mode,
	input,
	sourcemap,
	minify,
	plugins,
	runtimeDeps = [],
}: {
	mode: RollupMode;
	input: string | Record<string, string>;
	sourcemap: boolean;
	minify: boolean;
	plugins: Plugin[];
	runtimeDeps?: string[];
}): RollupOptions {
	return {
		input: typeof input !== 'string' ? 'entry' : input,
		external: mode === 'browser' ? APP_SHARED_DEPS : createNodeExternal(runtimeDeps),
		plugins: [
			typeof input !== 'string' ? virtual(input) : null,
			mode === 'browser' ? (vue({ isProduction: true }) as Plugin) : null,
			esbuild({ include: /\.tsx?$/, sourceMap: sourcemap }),
			mode === 'browser' ? styles() : null,
			...plugins,
			nodeResolve({ browser: mode === 'browser', preferBuiltins: mode === 'node' }),
			commonjs({ esmExternals: mode === 'browser', sourceMap: sourcemap }),
			json(),
			replace({
				values: {
					'process.env.NODE_ENV': JSON.stringify('production'),
				},
				preventAssignment: true,
			}),
			minify ? terser() : null,
		],
		onwarn(warning, warn) {
			if (warning.code === 'CIRCULAR_DEPENDENCY' && warning.ids?.every((id) => /\bnode_modules\b/.test(id))) return;

			warn(warning);
		},
	};
}

function getRollupOutputOptions({
	mode,
	output,
	format,
	sourcemap,
}: {
	mode: RollupMode;
	output: string;
	format: Format;
	sourcemap: boolean;
}): RollupOutputOptions {
	const fileExtension = getFileExt(output);
	let outputFormat = format;

	if (mode === 'browser' || fileExtension === 'mjs') {
		outputFormat = 'esm';
	} else if (fileExtension === 'cjs') {
		outputFormat = 'cjs';
	}

	return {
		file: output,
		format: outputFormat,
		exports: 'auto',
		inlineDynamicImports: true,
		sourcemap,
	};
}

function formatRollupError(error: RollupError): string {
	let message = '';

	message += `${chalk.bold.red(`[${error.name}]`)} ${error.message}${
		error.plugin ? ` (plugin ${error.plugin})` : ''
	}\n`;

	if (error.url) {
		message += '\n' + chalk.green(error.url);
	}

	if (error.loc) {
		message += '\n' + chalk.green(`${error.loc.file ?? error.id}:${error.loc.line}:${error.loc.column}`);
	} else if (error.id) {
		message += '\n' + chalk.green(error.id);
	}

	if (error.frame) {
		message += '\n' + chalk.dim(error.frame);
	}

	if (error.stack) {
		message += '\n' + chalk.dim(error.stack);
	}

	return message;
}
