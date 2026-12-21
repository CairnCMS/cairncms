import {
	CONFINED_RUNTIME,
	EXTENSION_LANGUAGES,
	EXTENSION_NAME_REGEX,
	EXTENSION_PKG_KEY,
	EXTENSION_TYPES,
	ExtensionManifest,
	HYBRID_EXTENSION_TYPES,
} from '@cairncms/constants';
import type {
	ExtensionOptions,
	ExtensionOptionsBundleEntry,
	NestedExtensionType,
	ExtensionManifest as TExtensionManifest,
} from '@cairncms/types';
import { isIn, isTypeIn } from '@cairncms/utils';
import { pathToRelativeUrl } from '@cairncms/utils/node';
import chalk from 'chalk';
import fse from 'fs-extra';
import inquirer from 'inquirer';
import ora from 'ora';
import path from 'path';
import type { Language } from '../types.js';
import detectJsonIndent from '../utils/detect-json-indent.js';
import getPackageManager from '../utils/get-package-manager.js';
import getSdkVersion from '../utils/get-sdk-version.js';
import { getLanguageFromPath, isLanguage, languageToShort } from '../utils/languages.js';
import { log } from '../utils/logger.js';
import applyExtensionName from './helpers/apply-extension-name.js';
import copyTemplate, { type TemplateName } from './helpers/copy-template.js';
import ensureTypecheckScript from './helpers/ensure-typecheck-script.js';
import getExtensionDevDeps from './helpers/get-extension-dev-deps.js';
import installDependencies from './helpers/install-dependencies.js';
import mergeDevDeps from './helpers/merge-dev-deps.js';

// The bundle entry types that run server-side and so become confined under a confined
// bundle's root runtime. App entry types stay plain browser entries.
const SERVER_ENTRY_TYPES = ['operation', 'endpoint', 'hook'] as const;

export default async function add(): Promise<void> {
	return runAdd(process.cwd());
}

export async function runAdd(extensionPath: string): Promise<void> {
	const packagePath = path.resolve(extensionPath, 'package.json');

	if (!(await fse.pathExists(packagePath))) {
		log(`Current directory is not a valid package.`, 'error');
		process.exit(1);
	}

	let extensionManifest: TExtensionManifest;
	let indent: string | null = null;

	try {
		const extensionManifestFile = await fse.readFile(packagePath, 'utf8');
		extensionManifest = ExtensionManifest.passthrough().parse(JSON.parse(extensionManifestFile));
		indent = detectJsonIndent(extensionManifestFile);
	} catch (e) {
		log(`Current directory is not a valid CairnCMS extension.`, 'error');
		process.exit(1);
	}

	const extensionOptions = extensionManifest[EXTENSION_PKG_KEY];

	const sourceExists = await fse.pathExists(path.resolve(extensionPath, 'src'));

	if (extensionOptions.type === 'bundle') {
		const { type, name, language, alternativeSource } = await inquirer.prompt<{
			type: NestedExtensionType;
			name: string;
			language: Language;
			alternativeSource?: string;
		}>([
			{
				type: 'list',
				name: 'type',
				message: 'Choose the extension type',
				choices: EXTENSION_TYPES,
			},
			{
				type: 'input',
				name: 'name',
				message: 'Choose a name for the entry',
				validate: (name: string) => (name.length === 0 ? 'Entry name can not be empty.' : true),
			},
			{
				type: 'list',
				name: 'language',
				message: 'Choose the language to use',
				choices: EXTENSION_LANGUAGES,
			},
			{
				type: 'input',
				name: 'alternativeSource',
				message: 'Specify the path to the extension source',
				when: !sourceExists && extensionOptions.entries.length > 0,
			},
		]);

		// The bundle declares the confined runtime once at its root. A server entry added
		// to a confined bundle is itself confined, an app entry stays a plain browser
		// entry. Non-confined bundles keep their existing plain behavior.
		const confinedServerEntry = extensionOptions.runtime === CONFINED_RUNTIME && isIn(type, SERVER_ENTRY_TYPES);

		const spinner = ora(chalk.bold('Modifying CairnCMS extension...')).start();

		const source = alternativeSource ?? 'src';

		const sourcePath = path.resolve(extensionPath, source, name);

		await fse.ensureDir(sourcePath);
		await copyTemplate(confinedServerEntry ? confinedTemplate(type) : type, extensionPath, sourcePath, language);

		if (confinedServerEntry) {
			// The load probe requires each confined entry's config id to equal its name.
			await applyExtensionName(sourcePath, name);
		}

		const newEntries: ExtensionOptionsBundleEntry[] = [
			...extensionOptions.entries,
			buildBundleEntry(type, name, source, language, confinedServerEntry),
		];

		const newExtensionOptions: ExtensionOptions = { ...extensionOptions, entries: newEntries };

		const languages = getLanguageFromEntries(newEntries);

		const devDependencies = getExtensionDevDeps(
			newEntries.map((entry) => entry.type),
			languages
		);

		// A confined bundle's server entries author against the server API package.
		if (extensionOptions.runtime === CONFINED_RUNTIME) {
			devDependencies['@cairncms/extensions-server-api'] = getSdkVersion();
		}

		const newExtensionManifest = {
			...extensionManifest,
			[EXTENSION_PKG_KEY]: newExtensionOptions,
			devDependencies: mergeDevDeps(extensionManifest, devDependencies),
		};

		ensureTypecheckScript(newExtensionManifest, languages);

		await fse.writeJSON(packagePath, newExtensionManifest, { spaces: indent ?? '\t' });

		const packageManager = getPackageManager();

		await installDependencies(packageManager, extensionPath, spinner);

		spinner.succeed(chalk.bold('Done'));
	} else {
		// Converting a confined extension would have to move its runtime to the bundle
		// root and carry its capabilities (and an operation's option delivery, which a
		// bundle entry cannot declare yet) onto the entry. Until that holds, conversion
		// would silently downgrade a confined extension to a full-authority bundle, so it
		// is refused. A confined bundle is authored with `create bundle --confined`.
		if (extensionOptions.runtime === CONFINED_RUNTIME) {
			log(
				`Converting a confined extension into a bundle is not supported yet. Scaffold a confined bundle with ${chalk.bold(
					'create bundle --confined'
				)} and add entries to it.`,
				'error'
			);

			process.exit(1);
		}

		const { proceed } = await inquirer.prompt<{ proceed: boolean }>([
			{
				type: 'confirm',
				name: 'proceed',
				message: 'This will convert your extension to a bundle. Do you want to proceed?',
			},
		]);

		if (!proceed) {
			log(`Extension has not been modified.`, 'info');
			process.exit(1);
		}

		const oldName = extensionManifest.name.match(EXTENSION_NAME_REGEX)?.[1] ?? extensionManifest.name;

		const { type, name, language, convertName, extensionName, alternativeSource } = await inquirer.prompt<{
			type: NestedExtensionType;
			name: string;
			language: Language;
			convertName: string;
			extensionName: string;
			alternativeSource?: string;
		}>([
			{
				type: 'list',
				name: 'type',
				message: 'Choose the extension type',
				choices: EXTENSION_TYPES,
			},
			{
				type: 'input',
				name: 'name',
				message: 'Choose a name for the entry',
				validate: (name: string) => (name.length === 0 ? 'Entry name can not be empty.' : true),
			},
			{
				type: 'list',
				name: 'language',
				message: 'Choose the language to use',
				choices: EXTENSION_LANGUAGES,
			},
			{
				type: 'input',
				name: 'convertName',
				message: 'Choose a name for the extension that is converted to an entry',
				default: oldName,
				validate: (name: string) => (name.length === 0 ? 'Entry name can not be empty.' : true),
			},
			{
				type: 'input',
				name: 'extensionName',
				message: 'Choose a name for the extension',
				default: ({ convertName }: { convertName: string }) => (convertName !== oldName ? oldName : null),
				validate: (name: string) => (name.length === 0 ? 'Extension name can not be empty.' : true),
			},
			{
				type: 'input',
				name: 'alternativeSource',
				message: 'Specify the path to the extension source',
				when: !sourceExists,
			},
		]);

		const spinner = ora(chalk.bold('Modifying CairnCMS extension...')).start();

		const source = alternativeSource ?? 'src';

		const convertSourcePath = path.resolve(extensionPath, source, convertName);
		const entrySourcePath = path.resolve(extensionPath, source, name);

		const convertFiles = await fse.readdir(path.resolve(extensionPath, source));

		await Promise.all(
			convertFiles.map((file) =>
				fse.move(path.resolve(extensionPath, source, file), path.join(convertSourcePath, file))
			)
		);

		await fse.ensureDir(entrySourcePath);
		await copyTemplate(type, extensionPath, entrySourcePath, language);

		const toConvertSourceUrl = (entrypoint: string) =>
			path.posix.join(pathToRelativeUrl(source), convertName, path.posix.relative(source, entrypoint));

		const entries: ExtensionOptionsBundleEntry[] = [
			isTypeIn(extensionOptions, HYBRID_EXTENSION_TYPES)
				? {
						type: extensionOptions.type,
						name: convertName,
						source: {
							app: toConvertSourceUrl(extensionOptions.source.app),
							api: toConvertSourceUrl(extensionOptions.source.api),
						},
				  }
				: {
						type: extensionOptions.type,
						name: convertName,
						source: toConvertSourceUrl(extensionOptions.source),
				  },
			isIn(type, HYBRID_EXTENSION_TYPES)
				? {
						type,
						name,
						source: {
							app: `${pathToRelativeUrl(source)}/${name}/app.${languageToShort(language)}`,
							api: `${pathToRelativeUrl(source)}/${name}/api.${languageToShort(language)}`,
						},
				  }
				: {
						type,
						name,
						source: `${pathToRelativeUrl(source)}/${name}/index.${languageToShort(language)}`,
				  },
		];

		const newExtensionOptions: ExtensionOptions = {
			type: 'bundle',
			path: { app: 'dist/app.js', api: 'dist/api.js' },
			entries,
			host: extensionOptions.host,
			hidden: extensionOptions.hidden,
		};

		const languages = getLanguageFromEntries(entries);

		const newExtensionManifest = {
			...extensionManifest,
			name: EXTENSION_NAME_REGEX.test(extensionName) ? extensionName : `cairncms-extension-${extensionName}`,
			keywords: ['cairncms', 'cairncms-extension', `cairncms-custom-bundle`],
			[EXTENSION_PKG_KEY]: newExtensionOptions,
			devDependencies: mergeDevDeps(
				extensionManifest,
				getExtensionDevDeps(
					entries.map((entry) => entry.type),
					languages
				)
			),
		};

		ensureTypecheckScript(newExtensionManifest, languages);

		await fse.writeJSON(packagePath, newExtensionManifest, { spaces: indent ?? '\t' });

		const packageManager = getPackageManager();

		await installDependencies(packageManager, extensionPath, spinner);

		spinner.succeed(chalk.bold('Done'));
	}
}

function confinedTemplate(type: NestedExtensionType): TemplateName {
	if (type === 'operation') return 'operation-confined';
	if (type === 'endpoint') return 'endpoint-confined';
	return 'hook-confined';
}

// Builds the new bundle entry. A confined server entry carries the minimal per-entry
// capabilities the single-type confined scaffolds default to, which the author widens.
function buildBundleEntry(
	type: NestedExtensionType,
	name: string,
	source: string,
	language: Language,
	confined: boolean
): ExtensionOptionsBundleEntry {
	const short = languageToShort(language);

	if (isIn(type, HYBRID_EXTENSION_TYPES)) {
		const entry = {
			type,
			name,
			source: {
				app: `${pathToRelativeUrl(source)}/${name}/app.${short}`,
				api: `${pathToRelativeUrl(source)}/${name}/api.${short}`,
			},
		};

		return confined ? { ...entry, capabilities: { log: true } } : entry;
	}

	const entry = { type, name, source: `${pathToRelativeUrl(source)}/${name}/index.${short}` };

	if (!confined) return entry;

	if (type === 'endpoint') {
		return { ...entry, capabilities: { log: true, endpoint: { access: 'authenticated' } } };
	}

	return { ...entry, capabilities: { log: true }, events: { action: ['items.create'] } };
}

function getLanguageFromEntries(entries: ExtensionOptionsBundleEntry[]): Language[] {
	const languages = new Set<Language>();

	for (const entry of entries) {
		if (isTypeIn(entry, HYBRID_EXTENSION_TYPES)) {
			const languageApp = getLanguageFromPath(entry.source.app);
			const languageApi = getLanguageFromPath(entry.source.api);

			if (!isLanguage(languageApp)) {
				log(`App language ${chalk.bold(languageApp)} is not supported.`, 'error');
				process.exit(1);
			}

			if (!isLanguage(languageApi)) {
				log(`API language ${chalk.bold(languageApi)} is not supported.`, 'error');
				process.exit(1);
			}

			languages.add(languageApp);
			languages.add(languageApi);
		} else {
			const language = getLanguageFromPath(entry.source);

			if (!isLanguage(language)) {
				log(`Language ${chalk.bold(language)} is not supported.`, 'error');
				process.exit(1);
			}

			languages.add(language);
		}
	}

	return Array.from(languages);
}
