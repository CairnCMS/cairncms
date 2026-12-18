import { SECRET_MASK } from '@cairncms/constants';
import { ForbiddenException, InvalidPayloadException } from '@cairncms/exceptions';
import type { Accountability, Query, Relation, SchemaOverview } from '@cairncms/types';
import { parseJSON, toArray } from '@cairncms/utils';
import { format, isValid, parseISO } from 'date-fns';
import flat from 'flat';
import Joi from 'joi';
import type { Knex } from 'knex';
import { clone, cloneDeep, isNil, isObject, isPlainObject, omit, pick } from 'lodash-es';
import { v4 as uuid } from 'uuid';
import { parse as wktToGeoJSON } from 'wellknown';
import type { Helpers } from '../database/helpers/index.js';
import { getHelpers } from '../database/helpers/index.js';
import getDatabase from '../database/index.js';
import type {
	AbstractServiceOptions,
	ActionEventParams,
	Alterations,
	Item,
	MutationOptions,
	PrimaryKey,
} from '../types/index.js';
import { resolveFolderKey } from '../utils/config/folder-key.js';
import { generateHash } from '../utils/generate-hash.js';
import { validateKeys } from '../utils/validate-keys.js';
import { ItemsService } from './items.js';
import { maskOperationOptions } from './operation-option-secrets.js';

type Action = 'create' | 'read' | 'update';

type AliasMap = Readonly<Record<string, string>>;

/** The alias map for a read whose payload keys are all canonical field names. */
export const NO_QUERY_ALIASES: AliasMap = Object.freeze({});

type Transformers = {
	[type: string]: (context: {
		action: Action;
		value: any;
		payload: Partial<Item>;
		accountability: Accountability | null;
		specials: string[];
		helpers: Helpers;
		knex: Knex;
	}) => Promise<any>;
};

/**
 * Process a given payload for a collection to ensure the special fields (hash, uuid, date etc) are
 * handled correctly.
 */
export class PayloadService {
	accountability: Accountability | null;
	knex: Knex;
	helpers: Helpers;
	collection: string;
	schema: SchemaOverview;

	constructor(collection: string, options: AbstractServiceOptions) {
		this.accountability = options.accountability || null;
		this.knex = options.knex || getDatabase();
		this.helpers = getHelpers(this.knex);
		this.collection = collection;
		this.schema = options.schema;

		return this;
	}

	public transformers: Transformers = {
		async hash({ action, value }) {
			if (!value) return;

			if (action === 'create' || action === 'update') {
				return await generateHash(String(value));
			}

			return value;
		},
		async uuid({ action, value }) {
			if (action === 'create' && !value) {
				return uuid();
			}

			return value;
		},
		async 'cast-boolean'({ action, value }) {
			if (action === 'read') {
				if (value === true || value === 1 || value === '1') {
					return true;
				} else if (value === false || value === 0 || value === '0') {
					return false;
				} else if (value === null || value === '') {
					return null;
				}
			}

			return value;
		},
		async 'cast-json'({ action, value }) {
			if (action === 'read') {
				if (typeof value === 'string') {
					try {
						return parseJSON(value);
					} catch {
						return value;
					}
				}
			}

			return value;
		},
		async conceal({ action, value }) {
			if (action === 'read') return value ? SECRET_MASK : null;
			return value;
		},
		async 'user-created'({ action, value, accountability }) {
			if (action === 'create') return accountability?.user || null;
			return value;
		},
		async 'user-updated'({ action, value, accountability }) {
			if (action === 'update') return accountability?.user || null;
			return value;
		},
		async 'role-created'({ action, value, accountability }) {
			if (action === 'create') return accountability?.role || null;
			return value;
		},
		async 'role-updated'({ action, value, accountability }) {
			if (action === 'update') return accountability?.role || null;
			return value;
		},
		async 'date-created'({ action, value, helpers }) {
			if (action === 'create') return new Date(helpers.date.writeTimestamp(new Date().toISOString()));
			return value;
		},
		async 'date-updated'({ action, value, helpers }) {
			if (action === 'update') return new Date(helpers.date.writeTimestamp(new Date().toISOString()));
			return value;
		},
		async 'cast-csv'({ action, value }) {
			if (Array.isArray(value) === false && typeof value !== 'string') return;

			if (action === 'read') {
				if (Array.isArray(value)) return value;

				if (value === '') return [];

				return value.split(',');
			}

			if (Array.isArray(value)) {
				return value.join(',');
			}

			return value;
		},
		async 'folder-key'({ action, value, payload, knex }) {
			return resolveFolderKey({ action, value, name: payload['name'], knex });
		},
	};

	/**
	 * A read takes the alias map of the query level that produced the payload, so aliased concealed fields are masked.
	 * Pass `NO_QUERY_ALIASES` when every key is a canonical field name.
	 */
	processValues(action: 'read', payloads: Partial<Item>[], aliasMap: AliasMap): Promise<Partial<Item>[]>;

	processValues(action: 'read', payload: Partial<Item>, aliasMap: AliasMap): Promise<Partial<Item>>;

	processValues(action: Exclude<Action, 'read'>, payloads: Partial<Item>[]): Promise<Partial<Item>[]>;

	processValues(action: Exclude<Action, 'read'>, payload: Partial<Item>): Promise<Partial<Item>>;

	async processValues(
		action: Action,
		payload: Partial<Item> | Partial<Item>[],
		...rest: [aliasMap: AliasMap] | []
	): Promise<Partial<Item> | Partial<Item>[]> {
		const aliasMap = rest[0];

		if (action === 'read' && aliasMap == null) {
			throw new Error(
				'PayloadService.processValues requires an alias map for reads. Use NO_QUERY_ALIASES when the payload contains only canonical field names.'
			);
		}

		const processedPayload = toArray(payload);

		if (processedPayload.length === 0) return [];

		const fieldsInPayload = Object.keys(processedPayload[0]!);

		let specialFieldsInCollection = Object.entries(this.schema.collections[this.collection]!.fields).filter(
			([_name, field]) => field.special.length > 0
		);

		if (action === 'read') {
			specialFieldsInCollection = specialFieldsInCollection.filter(([name]) => {
				return fieldsInPayload.includes(name);
			});
		}

		await Promise.all(
			processedPayload.map(async (record: any) => {
				await Promise.all(
					specialFieldsInCollection.map(async ([name, field]) => {
						const newValue = await this.processField(field, record, action, this.accountability);
						if (newValue !== undefined) record[name] = newValue;
					})
				);
			})
		);

		this.processGeometries(processedPayload, action);
		this.processDates(processedPayload, action);

		if (['create', 'update'].includes(action)) {
			processedPayload.forEach((record) => {
				for (const [key, value] of Object.entries(record)) {
					if (Array.isArray(value) || (typeof value === 'object' && !(value instanceof Date) && value !== null)) {
						if (!value.isRawInstance) {
							record[key] = JSON.stringify(value);
						}
					}
				}
			});
		}

		if (action === 'read') {
			this.maskConcealedAggregates(processedPayload);
			this.maskAliasedConcealedFields(processedPayload, aliasMap!);
			this.processAggregates(processedPayload);

			// Every generic read masks, REST, GraphQL, export, and revision deltas alike.
			// The flow runtime is the only reveal path, through its own internal load.
			if (this.collection === 'directus_operations') {
				for (const record of processedPayload) {
					maskOperationOptions(record);
				}
			}
		}

		if (Array.isArray(payload)) {
			return processedPayload;
		}

		return processedPayload[0]!;
	}

	private static readonly VALUE_DERIVING_AGGREGATES = new Set([
		'min',
		'max',
		'sum',
		'sumDistinct',
		'avg',
		'avgDistinct',
	]);

	private maskConcealedAggregates(payload: Partial<Item>[]): void {
		if (payload.length === 0) return;

		const concealedFields = new Set(
			Object.entries(this.schema.collections[this.collection]?.fields ?? {})
				.filter(([_name, field]) => field.special.includes('conceal'))
				.map(([name]) => name)
		);

		if (concealedFields.size === 0) return;

		for (const item of payload) {
			for (const key of Object.keys(item)) {
				if (!key.includes('->')) continue;

				const [operation, operandField] = key.split('->');
				if (!operation || !operandField) continue;
				if (!PayloadService.VALUE_DERIVING_AGGREGATES.has(operation)) continue;
				if (!concealedFields.has(operandField)) continue;

				item[key] = item[key] == null ? null : SECRET_MASK;
			}
		}
	}

	private maskAliasedConcealedFields(payload: Partial<Item>[], aliasMap: AliasMap): void {
		if (payload.length === 0 || Object.keys(aliasMap).length === 0) return;

		const concealedFields = new Set(
			Object.entries(this.schema.collections[this.collection]?.fields ?? {})
				.filter(([_name, field]) => field.special.includes('conceal'))
				.map(([name]) => name)
		);

		if (concealedFields.size === 0) return;

		for (const [aliasKey, sourceField] of Object.entries(aliasMap)) {
			if (!concealedFields.has(sourceField)) continue;

			for (const item of payload) {
				if (!(aliasKey in item)) continue;
				item[aliasKey] = item[aliasKey] == null ? null : SECRET_MASK;
			}
		}
	}

	processAggregates(payload: Partial<Item>[]) {
		const aggregateKeys = Object.keys(payload[0]!).filter((key) => key.includes('->'));

		if (aggregateKeys.length) {
			for (const item of payload) {
				Object.assign(item, flat.unflatten(pick(item, aggregateKeys), { delimiter: '->' }));
				aggregateKeys.forEach((key) => delete item[key]);
			}
		}
	}

	async processField(
		field: SchemaOverview['collections'][string]['fields'][string],
		payload: Partial<Item>,
		action: Action,
		accountability: Accountability | null
	): Promise<any> {
		const fieldSpecials = field.special;

		let value = clone(payload[field.field]);

		for (const special of fieldSpecials) {
			if (special in this.transformers) {
				value = await this.transformers[special]!({
					action,
					value,
					payload,
					accountability,
					specials: fieldSpecials,
					helpers: this.helpers,
					knex: this.knex,
				});
			}
		}

		return value;
	}

	/**
	 * Native geometries are stored in custom binary format. We need to insert them with
	 * the function st_geomfromtext. For this to work, that function call must not be
	 * escaped. It's therefore placed as a Knex.Raw object in the payload. Thus the need
	 * to check if the value is a raw instance before stringifying it in the next step.
	 */
	processGeometries<T extends Partial<Record<string, any>>[]>(payloads: T, action: Action): T {
		const process =
			action == 'read'
				? (value: any) => (typeof value === 'string' ? wktToGeoJSON(value) : value)
				: (value: any) => this.helpers.st.fromGeoJSON(typeof value == 'string' ? parseJSON(value) : value);

		const fieldsInCollection = Object.entries(this.schema.collections[this.collection]!.fields);
		const geometryColumns = fieldsInCollection.filter(([_, field]) => field.type.startsWith('geometry'));

		for (const [name] of geometryColumns) {
			for (const payload of payloads) {
				if (payload[name]) {
					payload[name] = process(payload[name]);
				}
			}
		}

		return payloads;
	}

	/**
	 * Knex returns `datetime` and `date` columns as Date.. This is wrong for date / datetime, as those
	 * shouldn't return with time / timezone info respectively
	 */
	processDates(payloads: Partial<Record<string, any>>[], action: Action): Partial<Record<string, any>>[] {
		const fieldsInCollection = Object.entries(this.schema.collections[this.collection]!.fields);

		const dateColumns = fieldsInCollection.filter(([_name, field]) =>
			['dateTime', 'date', 'timestamp'].includes(field.type)
		);

		const timeColumns = fieldsInCollection.filter(([_name, field]) => {
			return field.type === 'time';
		});

		if (dateColumns.length === 0 && timeColumns.length === 0) return payloads;

		for (const [name, dateColumn] of dateColumns) {
			for (const payload of payloads) {
				let value: number | string | Date | null | undefined = payload[name];

				if (value === null || (typeof value === 'string' && /^[.0 :-]{10,}$/.test(value))) {
					payload[name] = null;
					continue;
				}

				if (!value) continue;

				if (action === 'read') {
					if (dateColumn.type === 'date' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
						payload[name] = value;
						continue;
					}

					if (typeof value === 'number' || typeof value === 'string') {
						value = new Date(value);
					}

					if (dateColumn.type === 'timestamp') {
						const newValue = this.helpers.date.readTimestampString(value.toISOString());
						payload[name] = newValue;
					}

					if (dateColumn.type === 'dateTime') {
						const year = String(value.getFullYear());
						const month = String(value.getMonth() + 1).padStart(2, '0');
						const day = String(value.getDate()).padStart(2, '0');
						const hours = String(value.getHours()).padStart(2, '0');
						const minutes = String(value.getMinutes()).padStart(2, '0');
						const seconds = String(value.getSeconds()).padStart(2, '0');

						const newValue = `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;
						payload[name] = newValue;
					}

					if (dateColumn.type === 'date') {
						const year = String(value.getFullYear());
						const month = String(value.getMonth() + 1).padStart(2, '0');
						const day = String(value.getDate()).padStart(2, '0');

						// Strip off the time / timezone information from a date-only value
						const newValue = `${year}-${month}-${day}`;
						payload[name] = newValue;
					}
				} else {
					if (value instanceof Date === false && typeof value === 'string') {
						if (dateColumn.type === 'date') {
							const parsedDate = parseISO(value);

							if (!isValid(parsedDate)) {
								throw new InvalidPayloadException(`Invalid Date format in field "${dateColumn.field}"`);
							}

							payload[name] = parsedDate;
						}

						if (dateColumn.type === 'dateTime') {
							const parsedDate = parseISO(value);

							if (!isValid(parsedDate)) {
								throw new InvalidPayloadException(`Invalid DateTime format in field "${dateColumn.field}"`);
							}

							payload[name] = parsedDate;
						}

						if (dateColumn.type === 'timestamp') {
							const newValue = this.helpers.date.writeTimestamp(value);
							payload[name] = newValue;
						}
					}
				}
			}
		}

		/**
		 * Some DB drivers (MS SQL f.e.) return time values as Date objects. For consistencies sake,
		 * we'll abstract those back to hh:mm:ss
		 */
		for (const [name] of timeColumns) {
			for (const payload of payloads) {
				const value = payload[name];

				if (!value) continue;

				if (action === 'read') {
					if (value instanceof Date) payload[name] = format(value, 'HH:mm:ss');
				}
			}
		}

		return payloads;
	}

	/**
	 * Recursively save/update all nested related Any-to-One items
	 */
	async processA2O(
		data: Partial<Item>,
		opts?: MutationOptions
	): Promise<{ payload: Partial<Item>; revisions: PrimaryKey[]; nestedActionEvents: ActionEventParams[] }> {
		const relations = this.schema.relations.filter((relation) => {
			return relation.collection === this.collection;
		});

		const revisions: PrimaryKey[] = [];

		const nestedActionEvents: ActionEventParams[] = [];

		const payload = cloneDeep(data);

		// Only process related records that are actually in the payload
		const relationsToProcess = relations.filter((relation) => {
			return relation.field in payload && isPlainObject(payload[relation.field]);
		});

		for (const relation of relationsToProcess) {
			// If the required a2o configuration fields are missing, this is a m2o instead of an a2o
			if (!relation.meta?.one_collection_field || !relation.meta.one_allowed_collections) continue;

			const relatedCollection = payload[relation.meta.one_collection_field];

			if (!relatedCollection) {
				throw new InvalidPayloadException(
					`Can't update nested record "${relation.collection}.${relation.field}" without field "${relation.collection}.${relation.meta.one_collection_field}" being set`
				);
			}

			const allowedCollections = relation.meta.one_allowed_collections;

			if (allowedCollections.includes(relatedCollection) === false) {
				throw new InvalidPayloadException(
					`"${relation.collection}.${relation.field}" can't be linked to collection "${relatedCollection}"`
				);
			}

			const itemsService = new ItemsService(relatedCollection, {
				accountability: this.accountability,
				knex: this.knex,
				schema: this.schema,
			});

			const relatedPrimary = this.schema.collections[relatedCollection]!.primary;
			const relatedRecord: Partial<Item> = payload[relation.field];

			if (['string', 'number'].includes(typeof relatedRecord)) continue;

			const hasPrimaryKey = relatedPrimary in relatedRecord;

			let relatedPrimaryKey: PrimaryKey = relatedRecord[relatedPrimary];

			const exists =
				hasPrimaryKey &&
				!!(await this.knex
					.select(relatedPrimary)
					.from(relatedCollection)
					.where({ [relatedPrimary]: relatedPrimaryKey })
					.first());

			if (exists) {
				const fieldsToUpdate = omit(relatedRecord, relatedPrimary);

				if (Object.keys(fieldsToUpdate).length > 0) {
					await itemsService.updateOne(relatedPrimaryKey, fieldsToUpdate, {
						onRevisionCreate: (pk) => revisions.push(pk),
						bypassEmitAction: (params) =>
							opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
						emitEvents: opts?.emitEvents,
						mutationTracker: opts?.mutationTracker,
					});
				}
			} else {
				relatedPrimaryKey = await itemsService.createOne(relatedRecord, {
					onRevisionCreate: (pk) => revisions.push(pk),
					bypassEmitAction: (params) =>
						opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
					emitEvents: opts?.emitEvents,
					mutationTracker: opts?.mutationTracker,
				});
			}

			// Overwrite the nested object with just the primary key, so the parent level can be saved correctly
			payload[relation.field] = relatedPrimaryKey;
		}

		return { payload, revisions, nestedActionEvents };
	}

	/**
	 * Save/update all nested related m2o items inside the payload
	 */
	async processM2O(
		data: Partial<Item>,
		opts?: MutationOptions
	): Promise<{ payload: Partial<Item>; revisions: PrimaryKey[]; nestedActionEvents: ActionEventParams[] }> {
		const payload = cloneDeep(data);

		// All the revisions saved on this level
		const revisions: PrimaryKey[] = [];

		const nestedActionEvents: ActionEventParams[] = [];

		// Many to one relations that exist on the current collection
		const relations = this.schema.relations.filter((relation) => {
			return relation.collection === this.collection;
		});

		// Only process related records that are actually in the payload
		const relationsToProcess = relations.filter((relation) => {
			return relation.field in payload && isObject(payload[relation.field]);
		});

		for (const relation of relationsToProcess) {
			// If no "one collection" exists, this is a A2O, not a M2O
			if (!relation.related_collection) continue;
			const relatedPrimaryKeyField = this.schema.collections[relation.related_collection]!.primary;

			// Items service to the related collection
			const itemsService = new ItemsService(relation.related_collection, {
				accountability: this.accountability,
				knex: this.knex,
				schema: this.schema,
			});

			const relatedRecord: Partial<Item> = payload[relation.field];

			if (['string', 'number'].includes(typeof relatedRecord)) continue;

			const hasPrimaryKey = relatedPrimaryKeyField in relatedRecord;

			let relatedPrimaryKey: PrimaryKey = relatedRecord[relatedPrimaryKeyField];

			const exists =
				hasPrimaryKey &&
				!!(await this.knex
					.select(relatedPrimaryKeyField)
					.from(relation.related_collection)
					.where({ [relatedPrimaryKeyField]: relatedPrimaryKey })
					.first());

			if (exists) {
				const fieldsToUpdate = omit(relatedRecord, relatedPrimaryKeyField);

				if (Object.keys(fieldsToUpdate).length > 0) {
					await itemsService.updateOne(relatedPrimaryKey, fieldsToUpdate, {
						onRevisionCreate: (pk) => revisions.push(pk),
						bypassEmitAction: (params) =>
							opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
						emitEvents: opts?.emitEvents,
						mutationTracker: opts?.mutationTracker,
					});
				}
			} else {
				relatedPrimaryKey = await itemsService.createOne(relatedRecord, {
					onRevisionCreate: (pk) => revisions.push(pk),
					bypassEmitAction: (params) =>
						opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
					emitEvents: opts?.emitEvents,
					mutationTracker: opts?.mutationTracker,
				});
			}

			// Overwrite the nested object with just the primary key, so the parent level can be saved correctly
			payload[relation.field] = relatedPrimaryKey;
		}

		return { payload, revisions, nestedActionEvents };
	}

	/**
	 * Recursively save/update all nested related o2m items
	 */
	async processO2M(
		data: Partial<Item>,
		parent: PrimaryKey,
		opts?: MutationOptions
	): Promise<{ revisions: PrimaryKey[]; nestedActionEvents: ActionEventParams[] }> {
		const revisions: PrimaryKey[] = [];

		const nestedActionEvents: ActionEventParams[] = [];

		const relations = this.schema.relations.filter((relation) => {
			return relation.related_collection === this.collection;
		});

		const payload = cloneDeep(data);

		// Only process related records that are actually in the payload
		const relationsToProcess = relations.filter((relation) => {
			if (!relation.meta?.one_field) return false;
			return relation.meta.one_field in payload;
		});

		const nestedUpdateSchema = Joi.object({
			create: Joi.array().items(Joi.object().unknown()),
			update: Joi.array().items(Joi.object().unknown()),
			delete: Joi.array().items(Joi.string(), Joi.number()),
		});

		for (const relation of relationsToProcess) {
			if (!relation.meta) continue;

			const currentPrimaryKeyField = this.schema.collections[relation.related_collection!]!.primary;
			const relatedPrimaryKeyField = this.schema.collections[relation.collection]!.primary;

			const itemsService = new ItemsService(relation.collection, {
				accountability: this.accountability,
				knex: this.knex,
				schema: this.schema,
			});

			const recordsToUpsert: Partial<Item>[] = [];
			const savedPrimaryKeys: PrimaryKey[] = [];

			// Nested array of individual items
			const field = payload[relation.meta!.one_field!];

			if (!field || Array.isArray(field)) {
				const updates = field || []; // treat falsey values as removing all children

				for (let i = 0; i < updates.length; i++) {
					const relatedRecord = updates[i];
					// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A request can update by a null key, which reaches here as the parent.
					const resolvedParent = parent ?? payload[currentPrimaryKeyField];

					if (typeof relatedRecord === 'string' || typeof relatedRecord === 'number') {
						const existingRecord = await this.knex
							.select(relatedPrimaryKeyField, relation.field)
							.from(relation.collection)
							.where({ [relatedPrimaryKeyField]: relatedRecord })
							.first();

						if (!!existingRecord === false) {
							throw new ForbiddenException();
						}

						// If the related item is already associated to the current item, and there's no
						// other updates (which is indicated by the fact that this is just the PK, we can
						// ignore updating this item. This makes sure we don't trigger any update logic
						// for items that aren't actually being updated. NOTE: We use == here, as the
						// primary key might be reported as a string instead of number, coming from the
						// http route, and or a bigInteger in the DB
						if (
							isNil(existingRecord[relation.field]) === false &&
							(existingRecord[relation.field] == parent ||
								existingRecord[relation.field] == payload[currentPrimaryKeyField])
						) {
							await this.assertNestedNoopAuthorized(relation, relatedPrimaryKeyField, relatedRecord, resolvedParent);
							savedPrimaryKeys.push(existingRecord[relatedPrimaryKeyField]);
							continue;
						}

						recordsToUpsert.push({
							[relatedPrimaryKeyField]: relatedRecord,
							[relation.field]: resolvedParent,
						});
					} else {
						const record = cloneDeep(relatedRecord);
						const childPk = record[relatedPrimaryKeyField];

						const { skip, injectReverse } = await this.resolveNestedChild(
							relation,
							relatedPrimaryKeyField,
							record,
							resolvedParent
						);

						if (skip) {
							savedPrimaryKeys.push(childPk);
							continue;
						}

						recordsToUpsert.push(injectReverse ? { ...record, [relation.field]: resolvedParent } : { ...record });
					}
				}

				savedPrimaryKeys.push(
					...(await itemsService.upsertMany(recordsToUpsert, {
						onRevisionCreate: (pk) => revisions.push(pk),
						bypassEmitAction: (params) =>
							opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
						emitEvents: opts?.emitEvents,
						mutationTracker: opts?.mutationTracker,
					}))
				);

				const query: Query = {
					filter: {
						_and: [
							{
								[relation.field]: {
									_eq: parent,
								},
							},
							{
								[relatedPrimaryKeyField]: {
									_nin: savedPrimaryKeys,
								},
							},
						],
					},
				};

				// Nullify all related items that aren't included in the current payload
				if (relation.meta.one_deselect_action === 'delete') {
					// There's no revision for a deletion
					await itemsService.deleteByQuery(query, {
						bypassEmitAction: (params) =>
							opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
						emitEvents: opts?.emitEvents,
						mutationTracker: opts?.mutationTracker,
					});
				} else {
					await itemsService.updateByQuery(
						query,
						{ [relation.field]: null },
						{
							onRevisionCreate: (pk) => revisions.push(pk),
							bypassEmitAction: (params) =>
								opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
							emitEvents: opts?.emitEvents,
							mutationTracker: opts?.mutationTracker,
						}
					);
				}
			}
			// "Updates" object w/ create/update/delete
			else {
				const alterations = field as Alterations;
				const { error } = nestedUpdateSchema.validate(alterations);
				if (error) throw new InvalidPayloadException(`Invalid one-to-many update structure: ${error.message}`);

				// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A request's alterations object can omit create, update, or delete.
				if (alterations.create) {
					const sortField = relation.meta.sort_field;
					// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A request can update by a null key, which reaches here as the parent.
					const resolvedParent = parent ?? payload[currentPrimaryKeyField];

					for (const item of alterations.create) {
						this.assertReverseFieldCompatible(relation, item, resolvedParent);
					}

					let createPayload: Alterations['create'];

					if (sortField !== null) {
						const highestOrderNumber: Record<'max', number | null> | undefined = await this.knex
							.from(relation.collection)
							.where({ [relation.field]: parent })
							.whereNotNull(sortField)
							.max(sortField, { as: 'max' })
							.first();

						createPayload = alterations.create.map((item, index) => {
							const record = cloneDeep(item);

							// add sort field value if it is not supplied in the item
							// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A request can update by a null key, which reaches here as the parent.
							if (parent !== null && record[sortField] === undefined) {
								record[sortField] = highestOrderNumber?.max ? highestOrderNumber.max + index + 1 : index + 1;
							}

							return {
								...record,
								[relation.field]: resolvedParent,
							};
						});
					} else {
						createPayload = alterations.create.map((item) => ({
							...item,
							[relation.field]: resolvedParent,
						}));
					}

					await itemsService.createMany(createPayload, {
						onRevisionCreate: (pk) => revisions.push(pk),
						bypassEmitAction: (params) =>
							opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
						emitEvents: opts?.emitEvents,
						mutationTracker: opts?.mutationTracker,
					});
				}

				// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A request's alterations object can omit create, update, or delete.
				if (alterations.update) {
					const primaryKeyField = this.schema.collections[relation.collection]!.primary;

					for (const item of alterations.update) {
						// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A request can update by a null key, which reaches here as the parent.
						const resolvedParent = parent ?? payload[currentPrimaryKeyField];
						const content = omit(item, primaryKeyField);

						const { skip, injectReverse } = await this.resolveNestedChild(
							relation,
							primaryKeyField,
							item,
							resolvedParent
						);

						if (skip) continue;

						await itemsService.updateOne(
							item[primaryKeyField],
							injectReverse ? { ...content, [relation.field]: resolvedParent } : content,
							{
								onRevisionCreate: (pk) => revisions.push(pk),
								bypassEmitAction: (params) =>
									opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
								emitEvents: opts?.emitEvents,
								mutationTracker: opts?.mutationTracker,
							}
						);
					}
				}

				// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A request's alterations object can omit create, update, or delete.
				if (alterations.delete && alterations.delete.length > 0) {
					const query: Query = {
						filter: {
							_and: [
								{
									[relation.field]: {
										_eq: parent,
									},
								},
								{
									[relatedPrimaryKeyField]: {
										_in: alterations.delete,
									},
								},
							],
						},
					};

					if (relation.meta.one_deselect_action === 'delete') {
						await itemsService.deleteByQuery(query, {
							bypassEmitAction: (params) =>
								opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
							emitEvents: opts?.emitEvents,
							mutationTracker: opts?.mutationTracker,
						});
					} else {
						await itemsService.updateByQuery(
							query,
							{ [relation.field]: null },
							{
								onRevisionCreate: (pk) => revisions.push(pk),
								bypassEmitAction: (params) =>
									opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
								emitEvents: opts?.emitEvents,
								mutationTracker: opts?.mutationTracker,
							}
						);
					}
				}
			}
		}

		return { revisions, nestedActionEvents };
	}

	private assertReverseFieldCompatible(
		relation: Relation,
		record: Record<string, any>,
		resolvedParent: PrimaryKey
	): void {
		if (relation.field in record && record[relation.field] != resolvedParent) {
			throw new InvalidPayloadException(
				`Nested "${relation.collection}.${relation.field}" conflicts with the record it is nested under`
			);
		}
	}

	private async resolveNestedChild(
		relation: Relation,
		relatedPrimaryKeyField: string,
		record: Record<string, any>,
		resolvedParent: PrimaryKey
	): Promise<{ skip: boolean; injectReverse: boolean }> {
		this.assertReverseFieldCompatible(relation, record, resolvedParent);

		const hasExplicitReverse = relation.field in record;
		const childPk = record[relatedPrimaryKeyField];

		if (isNil(childPk)) {
			return { skip: false, injectReverse: hasExplicitReverse === false };
		}

		validateKeys(this.schema, relation.collection, relatedPrimaryKeyField, childPk);

		const existingRecord = await this.knex
			.select(relation.field)
			.from(relation.collection)
			.where({ [relatedPrimaryKeyField]: childPk })
			.first();

		if (!existingRecord) {
			return { skip: false, injectReverse: hasExplicitReverse === false };
		}

		const alreadyLinked = existingRecord[relation.field] == resolvedParent;
		const injectReverse = alreadyLinked === false && hasExplicitReverse === false;

		const contentKeys = Object.keys(omit(record, relatedPrimaryKeyField, relation.field));

		if (alreadyLinked && hasExplicitReverse === false && contentKeys.length === 0) {
			await this.assertNestedNoopAuthorized(relation, relatedPrimaryKeyField, childPk, resolvedParent);
			return { skip: true, injectReverse: false };
		}

		return { skip: false, injectReverse };
	}

	private async assertNestedNoopAuthorized(
		relation: Relation,
		relatedPrimaryKeyField: string,
		childPk: PrimaryKey,
		resolvedParent: PrimaryKey
	): Promise<void> {
		if (!this.accountability || this.accountability.admin === true) return;

		const childService = new ItemsService(relation.collection, {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
		});

		if (await this.readNestedItem(childService, childPk, ['*'], 'update')) return;

		const childRecord = await this.readNestedItem(
			childService,
			childPk,
			[relatedPrimaryKeyField, relation.field],
			'read'
		);

		if (
			childRecord &&
			childRecord[relatedPrimaryKeyField] == childPk &&
			isNil(childRecord[relation.field]) === false &&
			childRecord[relation.field] == resolvedParent
		) {
			return;
		}

		const oneField = relation.meta?.one_field;

		if (relation.related_collection && oneField) {
			const parentPrimaryKeyField = this.schema.collections[relation.related_collection]!.primary;

			const parentService = new ItemsService(relation.related_collection, {
				accountability: this.accountability,
				knex: this.knex,
				schema: this.schema,
			});

			const parentRecord = await this.readNestedItem(
				parentService,
				resolvedParent,
				[parentPrimaryKeyField, `${oneField}.${relatedPrimaryKeyField}`],
				'read',
				{ [oneField]: { _filter: { [relatedPrimaryKeyField]: { _eq: childPk } } } }
			);

			if (parentRecord && parentRecord[parentPrimaryKeyField] == resolvedParent) {
				const linkedChildren = parentRecord[oneField];

				if (
					Array.isArray(linkedChildren) &&
					linkedChildren.some((entry) => {
						const entryKey = isObject(entry) ? (entry as Record<string, any>)[relatedPrimaryKeyField] : entry;
						return isNil(entryKey) === false && entryKey == childPk;
					})
				) {
					return;
				}
			}
		}

		throw new ForbiddenException();
	}

	private async readNestedItem(
		service: ItemsService,
		primaryKey: PrimaryKey,
		fields: string[],
		permissionsAction: 'read' | 'update',
		deep?: Query['deep']
	): Promise<Item | null> {
		try {
			const query: Query = deep ? { fields, deep } : { fields };
			return await service.readOne(primaryKey, query, { permissionsAction });
		} catch (error) {
			if (error instanceof ForbiddenException) return null;
			throw error;
		}
	}

	/**
	 * Transforms the input partial payload to match the output structure, to have consistency
	 * between delta and data
	 */
	async prepareDelta(data: Partial<Item>): Promise<string | null> {
		let payload = cloneDeep(data);

		for (const key in payload) {
			if (payload[key]?.isRawInstance) {
				payload[key] = payload[key].bindings[0];
			}
		}

		payload = await this.processValues('read', payload, NO_QUERY_ALIASES);

		if (Object.keys(payload).length === 0) return null;

		return JSON.stringify(payload);
	}
}
