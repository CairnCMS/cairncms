import type {
	API_EXTENSION_TYPES,
	APP_EXTENSION_TYPES,
	BUNDLE_EXTENSION_TYPES,
	ConfinedHookEventsSchema,
	ConfinedOptionDeliverySchema,
	ConfinedRuntimeSchema,
	EXTENSION_TYPES,
	ExtensionCapabilitiesSchema,
	ExtensionManifest,
	ExtensionOptions,
	ExtensionOptionsBundleEntries,
	ExtensionOptionsBundleEntry,
	ExtensionSettingsSchema,
	HYBRID_EXTENSION_TYPES,
	LOCAL_TYPES,
	NESTED_EXTENSION_TYPES,
	SplitEntrypoint,
} from '@cairncms/constants';
import type { BaseException, extensionExceptions } from '@cairncms/exceptions';
import type { Knex } from 'knex';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { Accountability } from './accountability.js';
import type { Collection } from './collection.js';
import type { DisplayConfig } from './displays.js';
import type { Field } from './fields.js';
import type { InterfaceConfig } from './interfaces.js';
import type { ItemViewConfig } from './item-views.js';
import type { LayoutConfig } from './layouts.js';
import type { DeepPartial } from './misc.js';
import type { ModuleConfig } from './modules.js';
import type { OperationAppConfig } from './operations.js';
import type { PanelConfig } from './panels.js';
import type { Relation } from './relations.js';
import type { SchemaOverview } from './schema.js';

export type AppExtensionType = (typeof APP_EXTENSION_TYPES)[number];
export type ApiExtensionType = (typeof API_EXTENSION_TYPES)[number];
export type HybridExtensionType = (typeof HYBRID_EXTENSION_TYPES)[number];
export type BundleExtensionType = (typeof BUNDLE_EXTENSION_TYPES)[number];
export type ExtensionType = (typeof EXTENSION_TYPES)[number];
export type NestedExtensionType = (typeof NESTED_EXTENSION_TYPES)[number];

export type SplitEntrypoint = z.infer<typeof SplitEntrypoint>;

export type ConfinedRuntime = z.infer<typeof ConfinedRuntimeSchema>;

export type ExtensionCapabilities = z.infer<typeof ExtensionCapabilitiesSchema>;

export type ExtensionSettings = z.infer<typeof ExtensionSettingsSchema>;

export type ConfinedOptionDelivery = z.infer<typeof ConfinedOptionDeliverySchema>;

export type ConfinedHookEvents = z.infer<typeof ConfinedHookEventsSchema>;

type ExtensionBase = {
	path: string;
	name: string;
	version?: string;
	host?: string;
	local: boolean;
	runtime?: ConfinedRuntime;
	settings?: ExtensionSettings;
};

export type AppExtension = ExtensionBase & {
	type: AppExtensionType;
	entrypoint: string;
};

export type ApiExtension = ExtensionBase & {
	type: ApiExtensionType;
	entrypoint: string;
};

export type HybridExtension = ExtensionBase & {
	type: HybridExtensionType;
	entrypoint: SplitEntrypoint;
};

export type BundleExtension = ExtensionBase & {
	type: 'bundle';
	entrypoint: SplitEntrypoint;
	entries: { type: NestedExtensionType; name: string }[];
};

export type Extension = AppExtension | ApiExtension | HybridExtension | BundleExtension;

export type ExtensionOptions = z.infer<typeof ExtensionOptions>;
export type ExtensionOptionsBundleEntry = z.infer<typeof ExtensionOptionsBundleEntry>;

export type ExtensionOptionsBundleEntries = z.infer<typeof ExtensionOptionsBundleEntries>;

export type ExtensionManifest = z.infer<typeof ExtensionManifest>;

export type AppExtensionConfigs = {
	interfaces: InterfaceConfig[];
	displays: DisplayConfig[];
	layouts: LayoutConfig[];
	modules: ModuleConfig[];
	panels: PanelConfig[];
	'item-views': ItemViewConfig[];
	operations: OperationAppConfig[];
};

export type ExtensionSettingsReader = {
	get(key: string, options?: { scope: 'collection'; collection: string }): Promise<unknown>;
};

type ApiExceptionConstructor = new (...args: any[]) => BaseException;

/**
 * The exception classes an extension or operation receives as `exceptions`. The common classes are typed exactly. The
 * other classes are typed only as constructors, so their arguments and details are not checked.
 */
export type ExtensionExceptions = typeof extensionExceptions & {
	AdminMutationUnverifiedTransactionException: ApiExceptionConstructor;
	ConcurrencyConflictException: ApiExceptionConstructor;
	ConfigApplyFailedException: ApiExceptionConstructor;
	ConfigApplyScopeMismatchException: ApiExceptionConstructor;
	ConfigFolderInUseException: ApiExceptionConstructor;
	ConfigIdentityConflictException: ApiExceptionConstructor;
	ConfigInvalidException: ApiExceptionConstructor;
	ConfigPlaceholderUnresolvedException: ApiExceptionConstructor;
	ConfigPostCommitFailedException: ApiExceptionConstructor;
	ConfigProtectedRecordException: ApiExceptionConstructor;
	ConfigReadFailedException: ApiExceptionConstructor;
	ConfigSchemaSourceException: ApiExceptionConstructor;
	ConfigStateChangedException: ApiExceptionConstructor;
	ConfigUnsupportedVersionException: ApiExceptionConstructor;
	DashboardDuplicatePostCommitFailedException: ApiExceptionConstructor;
	DestructiveChangesRequiredException: ApiExceptionConstructor;
	GraphQLValidationException: ApiExceptionConstructor;
	IllegalAssetTransformation: ApiExceptionConstructor;
	InvalidConfigException: ApiExceptionConstructor;
	InvalidIPException: ApiExceptionConstructor;
	InvalidOTPException: ApiExceptionConstructor;
	InvalidProviderException: ApiExceptionConstructor;
	InvalidTokenException: ApiExceptionConstructor;
	RangeNotSatisfiableException: ApiExceptionConstructor;
	SchemaApplyFailedException: ApiExceptionConstructor;
	SchemaPostCommitFailedException: ApiExceptionConstructor;
	SchemaStateChangedException: ApiExceptionConstructor;
	TokenExpiredException: ApiExceptionConstructor;
	UnexpectedResponseException: ApiExceptionConstructor;
	UserSuspendedException: ApiExceptionConstructor;
};

export type ApiExtensionContext = {
	services: any;
	exceptions: ExtensionExceptions;
	database: Knex;
	env: Record<string, any>;
	logger: Logger;
	getSchema: (options?: { accountability?: Accountability; database?: Knex }) => Promise<SchemaOverview>;
	extensionSettings: ExtensionSettingsReader;
};

export type ExtensionOptionsContext = {
	collection: string | undefined;
	editing: string;
	field: DeepPartial<Field>;
	relations: {
		m2o: DeepPartial<Relation> | undefined;
		m2a?: DeepPartial<Relation> | undefined;
		o2m: DeepPartial<Relation> | undefined;
	};
	collections: {
		junction: DeepPartial<Collection & { fields: DeepPartial<Field>[] }> | undefined;
		related: DeepPartial<Collection & { fields: DeepPartial<Field>[] }> | undefined;
	};
	fields: {
		corresponding: DeepPartial<Field> | undefined;
		junctionCurrent: DeepPartial<Field> | undefined;
		junctionRelated: DeepPartial<Field> | undefined;
		sort: DeepPartial<Field> | undefined;
	};

	items: Record<string, Record<string, any>[]>;

	localType: (typeof LOCAL_TYPES)[number];
	autoGenerateJunctionRelation: boolean;
	saving: boolean;
};

export type ExtensionInfo =
	| Omit<AppExtension, 'entrypoint' | 'path'>
	| Omit<ApiExtension, 'entrypoint' | 'path'>
	| Omit<HybridExtension, 'entrypoint' | 'path'>
	| Omit<BundleExtension, 'entrypoint' | 'path'>;
