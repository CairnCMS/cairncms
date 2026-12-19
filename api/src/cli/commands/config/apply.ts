import inquirer from 'inquirer';
import type { Knex } from 'knex';
import getDatabase, { getDatabaseClient, hasDatabaseConnection, isInstalled } from '../../../database/index.js';
import logger from '../../../logger.js';
import { configFailureExitCode } from './exit-code.js';
import { failureExitCode } from './failure-outcome.js';
import { applyConfigPlan } from '../../../utils/apply-config-plan.js';
import { computeConfigPlan } from '../../../utils/compute-config-plan.js';
import {
	buildExtensionDeclarationSnapshot,
	desiredExtensionSubjects,
} from '../../../utils/config/handlers/extension-settings.js';
import { isPlanEmpty, planSummary, sliceHasChanges } from '../../../utils/config/plan-folds.js';
import {
	classifyConfigError,
	systemCaller,
	withConfigRun,
	type ConfigRun,
	type ConfigRunFinished,
	type ConfigRunSteps,
} from '../../../utils/config/run-record.js';
import { enrichConfigPlan } from '../../../utils/enrich-config-plan.js';
import { CONFIG_APPLY_ORIGIN } from '../../../utils/config-contract.js';
import { readCurrentConfig } from '../../../utils/get-config-snapshot.js';
import { getSchema } from '../../../utils/get-schema.js';
import { getSystemAccountability } from '../../../utils/get-system-accountability.js';
import { isValidUuid } from '../../../utils/is-valid-uuid.js';
import { readConfigDirectory } from '../../../utils/read-config-directory.js';
import { serializeConfigPlan } from '../../../utils/serialize-config-plan.js';
import { validateDesiredConfig } from '../../../utils/validate-desired-config.js';
import { serializeToWire } from '../../../utils/config/wire.js';
import { applyFolderPreparation } from '../../../utils/apply-folder-preparation.js';
import { assertMutationAuthorized, assertRunValid } from '../../../utils/config/run-preflight.js';
import {
	applyConfigurationStep,
	applySchemaStep,
	computeWholeRunInputs,
	failureStatus,
	stepFailure,
} from '../../../utils/config/apply-steps.js';
import { version as currentRelease } from '../../../utils/package.js';
import type { SchemaOverview } from '@cairncms/types';
import type {
	CairnConfig,
	ConfigApplySecurityContext,
	ConfigPlan,
	SerializedConfigPlan,
} from '../../../types/config.js';
import { confirmPrompt } from '../../presentation.js';
import { isHttpTarget, parseOperatorRemoteTarget } from './operator-remote-target.js';
import { createOperatorRemoteTransport } from './operator-remote-transport.js';
import {
	applyRemote,
	assertServerSupportsRemoteConfig,
	assertServerSupportsRemoteSchema,
	fetchServerVersion,
	type RemoteSession,
} from './remote-client.js';
import { resolveRemoteToken } from './remote-token.js';
import { readFileSync } from 'node:fs';
import {
	destructiveRefusalNotice,
	renderConfigPlan,
	renderNoChanges,
	renderResultSummary,
	renderStepOutcome,
	renderWarnings,
} from './render-config-plan.js';

async function serializePlan(
	plan: ConfigPlan,
	desired: CairnConfig,
	database: Knex,
	schema: SchemaOverview | undefined,
	preparationFolderKeys?: ReadonlySet<string>
): Promise<SerializedConfigPlan> {
	const resolvedSchema = schema ?? (await getSchema({ database, bypassCache: true }));
	const enrichment = await enrichConfigPlan(plan, desired, { schema: resolvedSchema, database });

	return serializeConfigPlan(plan, {
		enrichment,
		manifestVersion: desired.manifest.version,
		...(preparationFolderKeys !== undefined && { preparationFolderKeys }),
	});
}

export async function configApply(
	configPath: string,
	options?: {
		yes: boolean;
		dryRun: boolean;
		destructive: boolean;
		forceSchema?: boolean;
		format: string;
		url?: string;
		tokenStdin?: boolean;
	}
): Promise<void> {
	const dryRun = options?.dryRun === true;
	const destructive = options?.destructive === true;
	const forceSchema = options?.forceSchema === true;
	const format = options?.format ?? 'human';

	if (format === 'json' && !dryRun) {
		logger.error('JSON output is only available with --dry-run.');
		process.exit(2);
	}

	if (options?.url !== undefined) {
		return configApplyRemote(configPath, options.url, { dryRun, destructive, forceSchema, format, options });
	}

	const database = getDatabase();

	if ((await hasDatabaseConnection(database)) === false) {
		logger.error(`Can't connect to the database.`);
		await database.destroy();
		process.exit(3);
	}

	if ((await isInstalled()) === false) {
		logger.error(`System tables are not installed on this database. Please run "cairncms bootstrap" first.`);
		await database.destroy();
		process.exit(3);
	}

	const { exitCode } = await runLocalApply(configPath, database, {
		dryRun,
		destructive,
		forceSchema,
		format,
		yes: options?.yes === true,
	});

	await database.destroy();
	process.exit(exitCode);
}

type ExitCode = 0 | 1 | 2 | 3;

type LocalApplyOptions = { dryRun: boolean; destructive: boolean; forceSchema: boolean; format: string; yes: boolean };

type LocalApplyOutcome = ConfigRunFinished & { exitCode: ExitCode };

async function runLocalApply(
	configPath: string,
	database: Knex,
	opts: LocalApplyOptions
): Promise<{ exitCode: ExitCode }> {
	let desired: CairnConfig;

	try {
		desired = await readConfigDirectory(configPath, {
			notice: (message) => logger.warn(message),
		});
	} catch (err) {
		logger.error(err);
		return { exitCode: configFailureExitCode(err) };
	}

	return withConfigRun(
		{
			source: 'cli',
			caller: systemCaller(),
			dryRun: opts.dryRun,
			destructive: opts.destructive,
			manifestVersion: desired.manifest.version,
			managedKinds: desired.manifest.resources,
			emit: 'raw-only',
		},
		(run) => runLocalEngine(configPath, desired, database, opts, run)
	);
}

async function runLocalEngine(
	configPath: string,
	desired: CairnConfig,
	database: Knex,
	opts: LocalApplyOptions,
	run: ConfigRun
): Promise<LocalApplyOutcome> {
	const { dryRun, destructive, forceSchema, format, yes } = opts;

	let currentStep: keyof ConfigRunSteps | undefined;
	let serialized: SerializedConfigPlan | undefined;
	const steps: ConfigRunSteps = { folders: 'not_run', schema: 'not_run', configuration: 'not_run' };

	try {
		const extensionSettingsManaged = desired.manifest.resources.includes('extension-settings');
		const schema = extensionSettingsManaged ? await getSchema({ database, bypassCache: true }) : undefined;

		const extensionDeclarations = extensionSettingsManaged ? await buildExtensionDeclarationSnapshot() : undefined;

		const currentCollections = schema?.collections;

		const extensionSettingsSubjects = extensionSettingsManaged
			? desiredExtensionSubjects(desired['extension-settings'])
			: undefined;

		const {
			config: current,
			currentRoleKeys,
			currentFolderKeys,
			currentFolderParents,
			stateToken,
			schemaStoredFields,
			schemaKeyFormHash,
			schemaCapture,
		} = await readCurrentConfig({
			database,
			...(schema !== undefined && { schema }),
			resources: desired.manifest.resources,
			...(extensionSettingsSubjects !== undefined && { extensionSettingsSubjects }),
			...(extensionDeclarations !== undefined && { extensionDeclarations }),
		});

		const documentErrors = validateDesiredConfig(serializeToWire(desired, desired.manifest.version), {
			label: configPath,
			references: 'current-state',
			currentRoleKeys,
			currentFolderKeys,
			currentFolderParents,
			...(extensionDeclarations !== undefined && { extensionDeclarations }),
			...(currentCollections !== undefined && { currentCollections }),
			...(schemaStoredFields !== undefined && {
				currentSchema: { records: current.schema, storedFields: schemaStoredFields },
			}),
		});

		if (documentErrors.length > 0) {
			for (const failure of documentErrors) {
				logger.error(failure.message);
			}

			return { result: 'invalid', errorCode: documentErrors[0]!.code, exitCode: 2 };
		}

		const plan = computeConfigPlan(current, desired, {
			...(extensionDeclarations !== undefined && { extensionDeclarations }),
			...(schemaStoredFields !== undefined && { currentSchemaStoredFields: schemaStoredFields }),
		});

		run.planned(planSummary(plan));

		const schemaManaged = desired.manifest.resources.includes('schema');

		const { schemaFields, availableFolderKeys, preparationFolderKeys, schemaApplicability } =
			await computeWholeRunInputs(
				desired,
				current.schema,
				{ storedFields: schemaStoredFields, capture: schemaCapture },
				database
			);

		assertRunValid({
			manifest: desired.manifest,
			forceSchema,
			currentRelease,
			currentVendor: schemaManaged ? getDatabaseClient(database) : '',
			schemaFields,
			availableFolderKeys,
			schemaApplicability,
		});

		const empty = isPlanEmpty(plan);

		if (format === 'json') {
			process.stdout.write(
				JSON.stringify(await serializePlan(plan, desired, database, schema, preparationFolderKeys)) + '\n'
			);

			return { result: empty ? 'no_changes' : 'planned', exitCode: empty ? 0 : 1 };
		}

		if (empty) {
			if (desired.manifest.resources.includes('permissions')) {
				logger.info(renderNoChanges(await serializePlan(plan, desired, database, schema, preparationFolderKeys)));
			} else {
				logger.info(renderNoChanges());
			}

			return { result: 'no_changes', exitCode: 0 };
		}

		serialized = await serializePlan(plan, desired, database, schema, preparationFolderKeys);
		logger.info(renderConfigPlan(serialized));

		if (dryRun) return { result: 'planned', exitCode: 1 };

		assertMutationAuthorized(plan, destructive);

		if (!yes) {
			const { proceed } = await inquirer.prompt([{ type: 'confirm', name: 'proceed', message: confirmPrompt }]);

			if (proceed === false) return { result: 'discarded', exitCode: 0 };
		}

		const context: ConfigApplySecurityContext = {
			mode: 'system',
			reason: 'local config apply',
			accountability: { ...getSystemAccountability(), origin: CONFIG_APPLY_ORIGIN },
		};

		if (!schemaManaged) {
			currentStep = 'configuration';

			const result = await applyConfigPlan(plan, {
				database,
				destructive,
				context,
				expectedStateToken: stateToken,
				...(extensionDeclarations !== undefined && { extensionDeclarations }),
			});

			steps.configuration = 'committed';
			logger.info(renderResultSummary(result));
			return { result: 'applied', exitCode: 0, steps };
		}

		currentStep = 'folders';
		const created = await applyFolderPreparation(desired, current.schema, { context, database });
		steps.folders = created.length > 0 ? 'committed' : 'skipped';

		if (sliceHasChanges(plan.schema)) {
			currentStep = 'schema';

			await applySchemaStep({ diff: schemaApplicability!.diff, expectedHash: schemaKeyFormHash ?? '', database });

			steps.schema = 'committed';
		} else {
			steps.schema = 'skipped';
		}

		const configResources = desired.manifest.resources.filter((kind) => kind !== 'schema');

		if (configResources.length > 0) {
			currentStep = 'configuration';
			const result = await applyConfigurationStep(desired, configResources, database, destructive, context);
			steps.configuration = result !== undefined ? 'committed' : 'skipped';

			if (result !== undefined) {
				logger.info(renderResultSummary(result));
			}
		} else {
			steps.configuration = 'skipped';
		}

		logger.info(renderStepOutcome(steps));
		return { result: 'applied', exitCode: 0, steps };
	} catch (err) {
		const notice = destructiveRefusalNotice(err, currentStep, serialized);

		if (notice !== undefined) {
			logger.error(notice);
		} else {
			logger.error(err);
		}

		if (currentStep === undefined) return { ...classifyConfigError(err), exitCode: configFailureExitCode(err) };

		steps[currentStep] = failureStatus(err);
		const failure = stepFailure(currentStep, err);
		const exitCode = failureExitCode(steps, failure, configFailureExitCode(err) === 2);

		if (desired.manifest.resources.includes('schema')) logger.info(renderStepOutcome(steps));
		return { ...classifyConfigError(err), exitCode, steps, failure };
	}
}

async function configApplyRemote(
	configPath: string,
	url: string,
	ctx: {
		dryRun: boolean;
		destructive: boolean;
		forceSchema: boolean;
		format: string;
		options: { yes?: boolean; tokenStdin?: boolean };
	}
): Promise<void> {
	const { dryRun, destructive, forceSchema, format } = ctx;

	if (!dryRun && ctx.options.yes !== true) {
		logger.error(
			'A remote mutating apply requires --yes; there is no interactive confirmation against a remote server.'
		);

		process.exit(2);
	}

	try {
		const target = parseOperatorRemoteTarget(url);

		const token = resolveRemoteToken({
			envToken: process.env['CAIRNCMS_TOKEN'],
			tokenFile: process.env['CAIRNCMS_TOKEN_FILE'],
			tokenStdin: ctx.options.tokenStdin === true,
			readStdin: () => readFileSync(0, 'utf8'),
		});

		if (isHttpTarget(target)) {
			logger.warn('The admin token will be sent over http:// without transport encryption. Prefer https://.');
		}

		const transport = await createOperatorRemoteTransport();
		const session: RemoteSession = { transport, target, token };

		const serverVersion = await fetchServerVersion(session);
		assertServerSupportsRemoteConfig(serverVersion, session.token);

		const desired = await readConfigDirectory(configPath, { notice: (message) => logger.warn(message) });
		const schemaManaged = desired.manifest.resources.includes('schema');

		if (schemaManaged) assertServerSupportsRemoteSchema(serverVersion, session.token);

		if (dryRun) {
			const { plan, runId } = await applyRemote(session, desired, { dryRun: true, destructive, forceSchema });
			const clean = plan.changes.length === 0 && plan.protections.length === 0;

			if (format === 'json') {
				process.stdout.write(`${JSON.stringify(plan)}\n`);
			} else if (clean) {
				logger.info(renderNoChanges(plan));
			} else {
				logger.info(renderConfigPlan(plan));
			}

			printRemoteRun(runId);
			process.exit(clean ? 0 : 1);
		}

		const { plan, result, steps, runId } = await applyRemote(session, desired, {
			dryRun: false,
			destructive,
			forceSchema,
		});

		const committed =
			steps === undefined
				? plan.changes.length > 0
				: [steps.folders, steps.schema, steps.configuration].includes('committed');

		if (plan.changes.length === 0 && !committed) {
			logger.info(renderNoChanges(plan));
		} else {
			if (plan.changes.length > 0) logger.info(renderConfigPlan(plan));
			else if (plan.warnings.length > 0) logger.info(renderWarnings(plan));

			if (result !== null) logger.info(renderResultSummary(result));
			if (schemaManaged && steps !== undefined) logger.info(renderStepOutcome(steps));
		}

		printRemoteRun(runId);
		process.exit(0);
	} catch (err) {
		logger.error(err instanceof Error ? err.message : String(err));
		printRemoteRun((err as { runId?: unknown }).runId);

		const exitCode =
			typeof (err as { exitCode?: unknown }).exitCode === 'number'
				? (err as { exitCode: number }).exitCode
				: configFailureExitCode(err);

		process.exit(exitCode);
	}
}

function printRemoteRun(runId: unknown): void {
	if (typeof runId === 'string' && isValidUuid(runId)) logger.info(`Run ${runId}`);
}
