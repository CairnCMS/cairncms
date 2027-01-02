import { FailedValidationException, ForbiddenException } from '@cairncms/exceptions';
import type {
	Accountability,
	Aggregate,
	Filter,
	Permission,
	PermissionsAction,
	Query,
	SchemaOverview,
} from '@cairncms/types';
import { validatePayload } from '@cairncms/utils';
import type { Knex } from 'knex';
import { cloneDeep, flatten, isArray, isEqual, isNil, merge, reduce, uniq, uniqWith } from 'lodash-es';
import { GENERATE_SPECIAL } from '../constants.js';
import getDatabase from '../database/index.js';
import type {
	AbstractServiceOptions,
	AST,
	FieldNode,
	FunctionFieldNode,
	Item,
	NestedCollectionNode,
	PrimaryKey,
} from '../types/index.js';
import { getAggregateSortColumn } from '../utils/get-aggregate-column.js';
import { getRelationInfo } from '../utils/get-relation-info.js';
import { stripFunction } from '../utils/strip-function.js';
import { ItemsService } from './items.js';
import { PayloadService } from './payload.js';

export class AuthorizationService {
	knex: Knex;
	accountability: Accountability | null;
	payloadService: PayloadService;
	schema: SchemaOverview;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.schema = options.schema;

		this.payloadService = new PayloadService('directus_permissions', {
			knex: this.knex,
			schema: this.schema,
		});
	}

	async processAST(ast: AST, action: PermissionsAction = 'read'): Promise<AST> {
		const collectionsRequested = getCollectionsFromAST(ast);

		const permissionsForCollections = uniqWith(
			this.accountability?.permissions?.filter((permission) => {
				return (
					permission.action === action &&
					collectionsRequested.map(({ collection }) => collection).includes(permission.collection)
				);
			}),
			(curr, prev) => curr.collection === prev.collection && curr.action === prev.action && curr.role === prev.role
		);

		// If the permissions don't match the collections, you don't have permission to read all of them
		const uniqueCollectionsRequestedCount = uniq(collectionsRequested.map(({ collection }) => collection)).length;

		if (uniqueCollectionsRequestedCount !== permissionsForCollections.length) {
			throw new ForbiddenException();
		}

		validateFields(ast);
		validateFilterPermissions(ast, this.schema, action, this.accountability);
		applyFilters(ast, this.accountability);

		return ast;

		/**
		 * Traverses the AST and returns an array of all collections that are being fetched
		 */
		function getCollectionsFromAST(ast: AST | NestedCollectionNode): { collection: string; field: string }[] {
			const collections = [];

			if (ast.type === 'a2o') {
				collections.push(...ast.names.map((name) => ({ collection: name, field: ast.fieldKey })));

				for (const children of Object.values(ast.children)) {
					for (const nestedNode of children) {
						if (nestedNode.type !== 'field' && nestedNode.type !== 'functionField') {
							collections.push(...getCollectionsFromAST(nestedNode));
						}
					}
				}
			} else {
				collections.push({
					collection: ast.name,
					field: ast.type === 'root' ? null : ast.fieldKey,
				});

				for (const nestedNode of ast.children) {
					if (nestedNode.type === 'functionField') {
						collections.push({
							collection: nestedNode.relatedCollection,
							field: null,
						});
					} else if (nestedNode.type !== 'field') {
						collections.push(...getCollectionsFromAST(nestedNode));
					}
				}
			}

			return collections as { collection: string; field: string }[];
		}

		function validateFields(ast: AST | NestedCollectionNode | FieldNode | FunctionFieldNode) {
			if (ast.type !== 'field' && ast.type !== 'functionField') {
				if (ast.type === 'a2o') {
					for (const [collection, children] of Object.entries(ast.children)) {
						checkFields(collection, children, ast.query[collection]?.aggregate);
					}
				} else {
					checkFields(ast.name, ast.children, ast.query.aggregate);
				}
			}

			function checkFields(
				collection: string,
				children: (NestedCollectionNode | FieldNode | FunctionFieldNode)[],
				aggregate?: Aggregate | null
			) {
				// We check the availability of the permissions in the step before this is run
				const permissions = permissionsForCollections.find((permission) => permission.collection === collection)!;
				const allowedFields = permissions.fields || [];

				if (aggregate && allowedFields.includes('*') === false) {
					for (const aliasMap of Object.values(aggregate)) {
						// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Aggregate maps come from the query string and may hold null.
						if (!aliasMap) continue;

						for (const column of Object.values(aliasMap)) {
							if (column === '*') continue;
							if (allowedFields.includes(column) === false) throw new ForbiddenException();
						}
					}
				}

				for (const childNode of children) {
					if (childNode.type !== 'field') {
						validateFields(childNode);
						continue;
					}

					if (allowedFields.includes('*')) continue;

					const fieldKey = stripFunction(childNode.name);

					if (allowedFields.includes(fieldKey) === false) {
						throw new ForbiddenException();
					}
				}
			}
		}

		function validateFilterPermissions(
			ast: AST | NestedCollectionNode | FieldNode | FunctionFieldNode,
			schema: SchemaOverview,
			action: PermissionsAction,
			accountability: Accountability | null
		) {
			let requiredFieldPermissions: Record<string, Set<string>> = {};

			if (ast.type !== 'field' && ast.type !== 'functionField') {
				if (ast.type === 'a2o') {
					for (const collection of Object.keys(ast.children)) {
						requiredFieldPermissions = mergeRequiredFieldPermissions(
							requiredFieldPermissions,
							extractRequiredFieldPermissions(collection, ast.query[collection]?.filter ?? {})
						);

						requiredFieldPermissions = mergeRequiredFieldPermissions(
							requiredFieldPermissions,
							extractRequiredFieldPermissionsFromSort(
								collection,
								ast.query[collection]?.sort ?? [],
								ast.query[collection]?.aggregate
							)
						);

						for (const child of ast.children[collection]!) {
							const childPermissions = validateFilterPermissions(child, schema, action, accountability);

							if (Object.keys(childPermissions).length > 0) {
								//Only add relational field if deep child has a filter
								if (child.type !== 'field') {
									(requiredFieldPermissions[collection] || (requiredFieldPermissions[collection] = new Set())).add(
										child.fieldKey
									);
								}

								requiredFieldPermissions = mergeRequiredFieldPermissions(requiredFieldPermissions, childPermissions);
							}
						}
					}
				} else {
					requiredFieldPermissions = mergeRequiredFieldPermissions(
						requiredFieldPermissions,
						extractRequiredFieldPermissions(ast.name, ast.query.filter ?? {})
					);

					requiredFieldPermissions = mergeRequiredFieldPermissions(
						requiredFieldPermissions,
						extractRequiredFieldPermissionsFromSort(ast.name, ast.query.sort ?? [], ast.query.aggregate)
					);

					for (const child of ast.children) {
						const childPermissions = validateFilterPermissions(child, schema, action, accountability);

						if (Object.keys(childPermissions).length > 0) {
							// Only add relational field if deep child has a filter
							if (child.type !== 'field') {
								(requiredFieldPermissions[ast.name] || (requiredFieldPermissions[ast.name] = new Set())).add(
									child.fieldKey
								);
							}

							requiredFieldPermissions = mergeRequiredFieldPermissions(requiredFieldPermissions, childPermissions);
						}
					}
				}
			}

			if (ast.type === 'root') {
				// Validate all required permissions once at the root level
				checkFieldPermissions(ast.name, schema, action, requiredFieldPermissions, ast.query.alias ?? null);
			}

			return requiredFieldPermissions;

			function extractRequiredFieldPermissions(
				collection: string,
				filter: Filter,
				parentCollection?: string,
				parentField?: string
			) {
				return reduce(
					filter,
					function (result: Record<string, Set<string>>, filterValue, filterKey) {
						if (filterKey.startsWith('_')) {
							if (filterKey === '_and' || filterKey === '_or') {
								if (isArray(filterValue)) {
									for (const filter of filterValue as Filter[]) {
										const requiredPermissions = extractRequiredFieldPermissions(
											collection,
											filter,
											parentCollection,
											parentField
										);

										result = mergeRequiredFieldPermissions(result, requiredPermissions);
									}
								}

								return result;
							}

							// Filter value is not a filter, so we should skip it
							return result;
						}
						// virtual o2m/o2a filter in the form of `$FOLLOW(...)`
						else if (collection && filterKey.startsWith('$FOLLOW')) {
							(result[collection] || (result[collection] = new Set())).add(filterKey);
							// add virtual relation to the required permissions
							const { relation } = getRelationInfo([], collection, filterKey);

							if (relation?.collection && relation.field) {
								(result[relation.collection] || (result[relation.collection] = new Set())).add(relation.field);
							}
						}
						// a2o filter in the form of `item:collection`
						else if (filterKey.includes(':')) {
							const [field, collectionScope] = filterKey.split(':');

							if (collection) {
								// Add the `item` field to the required permissions
								(result[collection] || (result[collection] = new Set())).add(field!);

								// Add the `collection` field to the required permissions
								result[collection]!.add('collection');
							} else {
								const relation = schema.relations.find((relation) => {
									return (
										(relation.collection === parentCollection && relation.field === parentField) ||
										(relation.related_collection === parentCollection && relation.meta?.one_field === parentField)
									);
								});

								// Filter key not found in parent collection
								if (!relation) throw new ForbiddenException();

								const relatedCollectionName =
									relation.related_collection === parentCollection ? relation.collection : relation.related_collection!;

								// Add the `item` field to the required permissions
								(result[relatedCollectionName] || (result[relatedCollectionName] = new Set())).add(field!);

								// Add the `collection` field to the required permissions
								result[relatedCollectionName]!.add('collection');
							}

							// Continue to parse the filter for nested `collection` afresh
							const requiredPermissions = extractRequiredFieldPermissions(collectionScope!, filterValue);
							result = mergeRequiredFieldPermissions(result, requiredPermissions);
						} else {
							if (collection) {
								(result[collection] || (result[collection] = new Set())).add(filterKey);
							} else {
								const relation = schema.relations.find((relation) => {
									return (
										(relation.collection === parentCollection && relation.field === parentField) ||
										(relation.related_collection === parentCollection && relation.meta?.one_field === parentField)
									);
								});

								// Filter key not found in parent collection
								if (!relation) throw new ForbiddenException();

								parentCollection =
									relation.related_collection === parentCollection ? relation.collection : relation.related_collection!;

								(result[parentCollection] || (result[parentCollection] = new Set())).add(filterKey);
							}

							if (typeof filterValue === 'object') {
								// Parent collection is undefined when we process the top level filter
								if (!parentCollection) parentCollection = collection;

								for (const [childFilterKey, childFilterValue] of Object.entries(filterValue)) {
									if (childFilterKey.startsWith('_')) {
										if (childFilterKey === '_and' || childFilterKey === '_or') {
											if (isArray(childFilterValue)) {
												for (const filter of childFilterValue as Filter[]) {
													const requiredPermissions = extractRequiredFieldPermissions(
														'',
														filter,
														parentCollection,
														filterKey
													);

													result = mergeRequiredFieldPermissions(result, requiredPermissions);
												}
											}
										}
									} else {
										const requiredPermissions = extractRequiredFieldPermissions(
											'',
											filterValue,
											parentCollection,
											filterKey
										);

										result = mergeRequiredFieldPermissions(result, requiredPermissions);
									}
								}
							}
						}

						return result;
					},
					{}
				);
			}

			function extractRequiredFieldPermissionsFromSort(
				collection: string,
				sort: string[],
				aggregate: Aggregate | null | undefined
			): Record<string, Set<string>> {
				const result: Record<string, Set<string>> = {};

				for (const rawOperand of sort) {
					const operand = rawOperand.startsWith('-') ? rawOperand.substring(1) : rawOperand;
					const aggregateSort = getAggregateSortColumn(schema, collection, aggregate, operand);

					if (aggregateSort) {
						if (aggregateSort.field) (result[collection] || (result[collection] = new Set())).add(aggregateSort.field);
						continue;
					}

					const segments = operand.split('.');

					let currentCollection = collection;
					let invalidPath = false;

					for (let i = 0; i < segments.length; i++) {
						const segment = segments[i]!;
						const baseName = segment.split(':')[0]!;

						if (i === segments.length - 1) {
							const fieldName = stripFunction(baseName);

							if (fieldName === schema.collections[currentCollection]?.primary) {
								continue;
							}

							(result[currentCollection] || (result[currentCollection] = new Set())).add(fieldName);
						} else {
							(result[currentCollection] || (result[currentCollection] = new Set())).add(baseName);

							const { relation, relationType } = getRelationInfo(schema.relations, currentCollection, baseName);

							if (!relation) {
								invalidPath = true;
								break;
							}

							if (relationType === 'm2o') {
								currentCollection = relation.related_collection!;
							} else if (relationType === 'a2o') {
								const pathScope = segment.split(':')[1];

								if (!pathScope) {
									invalidPath = true;
									break;
								}

								currentCollection = pathScope;
							} else {
								currentCollection = relation.collection;
							}
						}
					}

					if (invalidPath) continue;
				}

				return result;
			}

			function mergeRequiredFieldPermissions(current: Record<string, Set<string>>, child: Record<string, Set<string>>) {
				for (const collection of Object.keys(child)) {
					if (!current[collection]) {
						current[collection] = child[collection]!;
					} else {
						current[collection] = new Set([...current[collection]!, ...child[collection]!]);
					}
				}

				return current;
			}

			function checkFieldPermissions(
				rootCollection: string,
				schema: SchemaOverview,
				action: PermissionsAction,
				requiredPermissions: Record<string, Set<string>>,
				aliasMap: Record<string, string> | null
			) {
				if (accountability?.admin === true) return;

				for (const collection of Object.keys(requiredPermissions)) {
					const permission = accountability?.permissions?.find(
						(permission) => permission.collection === collection && permission.action === 'read'
					);

					let allowedFields: string[];

					// Allow the filtering of top level ID for actions such as update and delete
					if (action !== 'read' && collection === rootCollection) {
						const actionPermission = accountability?.permissions?.find(
							(permission) => permission.collection === collection && permission.action === action
						);

						if (!actionPermission || !actionPermission.fields) {
							throw new ForbiddenException();
						}

						allowedFields = permission?.fields
							? [...permission.fields, schema.collections[collection]!.primary]
							: [schema.collections[collection]!.primary];
					} else if (!permission || !permission.fields) {
						throw new ForbiddenException();
					} else {
						allowedFields = permission.fields;
					}

					if (allowedFields.includes('*')) continue;
					// Allow legacy permissions with an empty fields array, where id can be accessed
					if (allowedFields.length === 0) allowedFields.push(schema.collections[collection]!.primary);

					for (const field of requiredPermissions[collection]!) {
						if (field.startsWith('$FOLLOW')) continue;
						const fieldName = stripFunction(field);
						let originalFieldName = fieldName;

						if (collection === rootCollection && aliasMap?.[fieldName]) {
							originalFieldName = aliasMap[fieldName]!;
						}

						if (!allowedFields.includes(originalFieldName)) {
							throw new ForbiddenException();
						}
					}
				}
			}
		}

		function applyFilters(
			ast: AST | NestedCollectionNode | FieldNode | FunctionFieldNode,
			accountability: Accountability | null
		): AST | NestedCollectionNode | FieldNode | FunctionFieldNode {
			if (ast.type === 'functionField') {
				const collection = ast.relatedCollection;

				updateFilterQuery(collection, ast.query);
			} else if (ast.type !== 'field') {
				if (ast.type === 'a2o') {
					const collections = Object.keys(ast.children);

					for (const collection of collections) {
						updateFilterQuery(collection, ast.query[collection]!);
					}

					for (const [collection, children] of Object.entries(ast.children)) {
						ast.children[collection] = children.map((child) => applyFilters(child, accountability)) as (
							| NestedCollectionNode
							| FieldNode
						)[];
					}
				} else {
					const collection = ast.name;

					updateFilterQuery(collection, ast.query);

					ast.children = ast.children.map((child) => applyFilters(child, accountability)) as (
						| NestedCollectionNode
						| FieldNode
					)[];
				}
			}

			return ast;

			function updateFilterQuery(collection: string, query: Query) {
				// We check the availability of the permissions in the step before this is run
				const permissions = permissionsForCollections.find((permission) => permission.collection === collection)!;

				if (!query.filter || Object.keys(query.filter).length === 0) {
					query.filter = { _and: [] };
				} else {
					query.filter = { _and: [query.filter] };
				}

				if (permissions.permissions && Object.keys(permissions.permissions).length > 0) {
					query.filter._and.push(permissions.permissions);
				}

				if (query.filter._and.length === 0) delete query.filter;
			}
		}
	}

	/**
	 * Checks if the provided payload matches the configured permissions, and adds the presets to the payload.
	 */
	validatePayload(action: PermissionsAction, collection: string, data: Partial<Item>): Partial<Item> {
		const payload = cloneDeep(data);

		let permission: Permission | undefined;

		if (this.accountability?.admin === true) {
			permission = {
				id: 0,
				role: this.accountability.role,
				collection,
				action,
				permissions: {},
				validation: {},
				fields: ['*'],
				presets: {},
			};
		} else {
			permission = this.accountability?.permissions?.find((permission) => {
				return permission.collection === collection && permission.action === action;
			});

			if (!permission) throw new ForbiddenException();

			this.validateFields(action, collection, Object.keys(payload));
		}

		const preset = permission.presets ?? {};

		const payloadWithPresets = merge({}, preset, payload);

		const fieldValidationRules = Object.values(this.schema.collections[collection]!.fields)
			.map((field) => field.validation)
			.filter((v) => v) as Filter[];

		const hasValidationRules = !isNil(permission.validation) && Object.keys(permission.validation).length > 0;

		const hasFieldValidationRules = fieldValidationRules.length > 0;

		const requiredColumns: SchemaOverview['collections'][string]['fields'][string][] = [];

		for (const field of Object.values(this.schema.collections[collection]!.fields)) {
			const specials = field.special;

			const hasGenerateSpecial = GENERATE_SPECIAL.some((name) => specials.includes(name));

			const nullable = field.nullable || hasGenerateSpecial || field.generated;

			if (!nullable) {
				requiredColumns.push(field);
			}
		}

		if (hasValidationRules === false && hasFieldValidationRules === false && requiredColumns.length === 0) {
			return payloadWithPresets;
		}

		if (requiredColumns.length > 0) {
			permission.validation = hasValidationRules ? { _and: [permission.validation!] } : { _and: [] };

			for (const field of requiredColumns) {
				if (action === 'create' && field.defaultValue === null) {
					permission.validation._and.push({
						[field.field]: {
							_submitted: true,
						},
					});
				}

				permission.validation._and.push({
					[field.field]: {
						_nnull: true,
					},
				});
			}
		}

		if (hasFieldValidationRules) {
			if (permission.validation && Object.keys(permission.validation).length > 0) {
				permission.validation = { _and: [permission.validation, ...fieldValidationRules] };
			} else {
				permission.validation = { _and: fieldValidationRules };
			}
		}

		const validationErrors: FailedValidationException[] = [];

		// Each validation error comes from one authored rule, so identical public errors within it, such as
		// a range that fails both bounds, collapse to one.
		validationErrors.push(
			...flatten(
				validatePayload(permission.validation!, payloadWithPresets).map((error) =>
					uniqWith(
						error.details.map((details) => new FailedValidationException(details)),
						(a, b) => isEqual(a.extensions, b.extensions)
					)
				)
			)
		);

		// eslint-disable-next-line @typescript-eslint/only-throw-error -- The error handler reports each error in the array.
		if (validationErrors.length > 0) throw validationErrors;

		return payloadWithPresets;
	}

	/**
	 * Checks field permissions without validating values.
	 */
	validateFields(action: PermissionsAction, collection: string, fields: string[]): void {
		if (this.accountability?.admin === true) return;

		const permission = this.accountability?.permissions?.find((permission) => {
			return permission.collection === collection && permission.action === action;
		});

		if (!permission) throw new ForbiddenException();

		const allowedFields = permission.fields || [];

		if (allowedFields.includes('*')) return;

		const invalidFields = fields.filter((field) => allowedFields.includes(field) === false);

		if (invalidFields.length > 0) throw new ForbiddenException();
	}

	async checkAccess(action: PermissionsAction, collection: string, pk: PrimaryKey | PrimaryKey[]): Promise<void> {
		if (this.accountability?.admin === true) return;

		const itemsService = new ItemsService(collection, {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
		});

		const query: Query = {
			fields: ['*'],
		};

		if (Array.isArray(pk)) {
			const result = await itemsService.readMany(pk, { ...query, limit: pk.length }, { permissionsAction: action });
			// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A read filter can remove the result, so this denies instead of failing.
			if (!result) throw new ForbiddenException();
			if (result.length !== pk.length) throw new ForbiddenException();
		} else {
			const result = await itemsService.readOne(pk, query, { permissionsAction: action });
			// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A read filter can remove the item, so this denies instead of failing.
			if (!result) throw new ForbiddenException();
		}
	}
}
