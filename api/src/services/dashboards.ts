import { ForbiddenException, InvalidPayloadException } from '@cairncms/exceptions';
import type { Permission, PermissionsAction } from '@cairncms/types';
import type { Knex } from 'knex';
import { isEqual, pick } from 'lodash-es';
import type { LifecycleContext } from '../database/bound-transaction.js';
import emitter from '../emitter.js';
import {
	DashboardDuplicatePostCommitFailedException,
	type DashboardDuplicatePostCommitPhase,
} from '../exceptions/index.js';
import type { AbstractServiceOptions, ActionEventParams, Item, MutationOptions, PrimaryKey } from '../types/index.js';
import { shouldClearCache } from '../utils/should-clear-cache.js';
import { ItemsService } from './items.js';
import { PanelsService } from './panels.js';
import { NO_QUERY_ALIASES, PayloadService } from './payload.js';

const DASHBOARDS = 'directus_dashboards';
const PANELS = 'directus_panels';

const DASHBOARD_FIELDS = ['name', 'icon', 'note', 'color'];

const PANEL_FIELDS = [
	'name',
	'icon',
	'color',
	'show_header',
	'note',
	'type',
	'position_x',
	'position_y',
	'width',
	'height',
	'options',
];

const PANEL_REQUIRED = ['type', 'position_x', 'position_y', 'width', 'height', 'options'];

function postCommitPhase(cacheFailed: boolean, actionFailed: boolean): DashboardDuplicatePostCommitPhase {
	if (cacheFailed && actionFailed) return 'cache_and_actions';
	if (cacheFailed) return 'cache';
	return 'actions';
}

export class DashboardsService extends ItemsService {
	constructor(options: AbstractServiceOptions) {
		super(DASHBOARDS, options);
	}

	/**
	 * Copies a dashboard and the panels the caller can read. This method must own the transaction
	 * so it can clear the cache and dispatch create actions only after commit.
	 */
	async duplicate(key: PrimaryKey, data: { name?: string } = {}): Promise<PrimaryKey> {
		if ((this.knex as Knex & { isTransaction?: boolean }).isTransaction) {
			throw new Error('A dashboard copy opens its own transaction. Call it from a service that is not bound to one.');
		}

		const dashboardCreate = this.permissionFor(DASHBOARDS, 'create');
		const panelCreate = this.permissionFor(PANELS, 'create');
		const panelPrimaryKey = this.schema.collections[PANELS]!.primary;
		const dashboardPrimaryKey = this.schema.collections[DASHBOARDS]!.primary;

		if (dashboardCreate?.presets && 'panels' in dashboardCreate.presets) {
			throw new InvalidPayloadException('A dashboard create preset that sets panels would change the copy.');
		}

		if (panelCreate?.presets && panelPrimaryKey in panelCreate.presets) {
			throw new InvalidPayloadException('A panel create preset that sets the panel key would change the copy.');
		}

		const context: LifecycleContext = { events: [], responseCacheDirty: false, systemCacheDirty: false };
		const queue = (params: ActionEventParams) => context.events.push(params);

		const inner: MutationOptions = {
			autoPurgeCache: false,
			bypassEmitAction: queue,
			mutationTracker: this.createMutationTracker(),
			auditOptions: { autoPurgeCache: false, bypassEmitAction: queue },
		};

		const { newKey, written } = await this.knex.transaction(async (trx) => {
			const dashboards = new DashboardsService({ accountability: this.accountability, schema: this.schema, knex: trx });
			const panels = new PanelsService({ accountability: this.accountability, schema: this.schema, knex: trx });

			const source = await dashboards.readOne(key, { fields: ['*'] });

			const sourcePanels = await panels.readByQuery({
				fields: ['*'],
				filter: { dashboard: { _eq: key } },
				sort: [panelPrimaryKey],
				limit: -1,
			});

			if (!('name' in source) || sourcePanels.some((panel) => PANEL_REQUIRED.some((field) => !(field in panel)))) {
				throw new ForbiddenException();
			}

			const dashboardPayload: Partial<Item> = pick(
				source,
				DASHBOARD_FIELDS.filter((field) => this.canWrite(dashboardCreate, field))
			);

			if (data.name !== undefined) dashboardPayload['name'] = data.name;

			const createdKey = await dashboards.createOne(dashboardPayload, {
				...inner,
				onEffectivePayload: (payload) => this.assertNoNestedWrites(DASHBOARDS, payload),
			});

			const panelKeys =
				sourcePanels.length > 0
					? await panels.createMany(
							sourcePanels.map((panel) => ({
								...pick(
									panel,
									PANEL_FIELDS.filter((field) => this.canWrite(panelCreate, field))
								),
								dashboard: createdKey,
							})),
							{
								...inner,
								onEffectivePayload: (payload) => {
									this.assertNoNestedWrites(PANELS, payload);

									if (payload[panelPrimaryKey] !== undefined && payload[panelPrimaryKey] !== null) {
										throw new InvalidPayloadException('A copied panel must be a new panel.');
									}

									if (payload['dashboard'] !== createdKey) {
										throw new InvalidPayloadException('A copied panel must belong to the copy.');
									}
								},
							}
					  )
					: [];

			// The caller may create panels they can't read. Use these rows only to verify the copy.
			const reader = new PayloadService(PANELS, { knex: trx, schema: this.schema });
			const rows = await trx.select('*').from(PANELS).where({ dashboard: createdKey });
			const created = (await reader.processValues('read', rows, NO_QUERY_ALIASES)) as Item[];
			const createdByKey = new Map(created.map((row) => [String(row[panelPrimaryKey]), row]));

			const matches =
				created.length === sourcePanels.length &&
				panelKeys.every((panelKey, index) => {
					const row = createdByKey.get(String(panelKey));
					return row && PANEL_REQUIRED.every((field) => isEqual(row[field], sourcePanels[index]![field]));
				});

			const copy = await trx
				.select('name')
				.from(DASHBOARDS)
				.where({ [dashboardPrimaryKey]: createdKey })
				.first();

			if (!matches || typeof copy?.name !== 'string' || copy.name.trim() === '') {
				throw new InvalidPayloadException("The role's permissions, presets or hooks would change the copy.");
			}

			return { newKey: createdKey, written: panelKeys.length > 0 ? [DASHBOARDS, PANELS] : [DASHBOARDS] };
		});

		const audited =
			!!this.accountability &&
			written.some((collection) => this.schema.collections[collection]!.accountability !== null);

		const purgeable = audited ? [...written, 'directus_activity'] : written;

		context.responseCacheDirty = purgeable.some((collection) => shouldClearCache(this.cache, undefined, collection));

		let cacheFailed = false;
		let actionFailed = false;

		if (context.responseCacheDirty) {
			try {
				await this.cache!.clear();
			} catch {
				cacheFailed = true;
			}
		}

		try {
			for (const event of context.events) {
				await emitter.emitActionAndWait(event.event, event.meta, event.context);
			}
		} catch {
			actionFailed = true;
		}

		if (cacheFailed || actionFailed) {
			throw new DashboardDuplicatePostCommitFailedException(postCommitPhase(cacheFailed, actionFailed));
		}

		return newKey;
	}

	private permissionFor(collection: string, action: PermissionsAction): Permission | undefined {
		return this.accountability?.permissions?.find(
			(permission) => permission.collection === collection && permission.action === action
		);
	}

	private canWrite(permission: Permission | undefined, field: string): boolean {
		if (!this.accountability || this.accountability.admin) return true;
		const fields = permission?.fields ?? [];
		return fields.includes('*') || fields.includes(field);
	}

	private assertNoNestedWrites(collection: string, payload: Partial<Item>): void {
		for (const relation of this.schema.relations) {
			const nestedOneToMany = relation.related_collection === collection && relation.meta?.one_field;

			if (nestedOneToMany && relation.meta!.one_field! in payload) {
				throw new InvalidPayloadException(`A copy can't write related items through "${relation.meta!.one_field}".`);
			}

			const value = relation.collection === collection ? payload[relation.field] : undefined;

			if (value !== null && typeof value === 'object') {
				throw new InvalidPayloadException(`A copy can't write related items through "${relation.field}".`);
			}
		}
	}
}
