import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';
import { useServerStore } from '@/stores/server';
import { PanelQuery } from '@cairncms/types';
import { definePanel } from '@cairncms/utils';
import { computed } from 'vue';
import { getMetricNumberFormat } from '../metric/get-metric-number-format';
import { getMetricListConflict, getSentOperation, type MetricListOptions } from './get-metric-list-conflict';
import PanelMetricList from './panel-metric-list.vue';

const DEFAULT_LIMIT = 5;

/** Lists a collection's field names, and which of them are relational. */
function getCollectionNames(collection: string) {
	const fieldsStore = useFieldsStore();
	const relationsStore = useRelationsStore();

	const fields = fieldsStore.getFieldsForCollection(collection).map(({ field }) => field);
	const relations = fields.filter((field) => relationsStore.getRelationsForField(collection, field).length > 0);

	return { fields, relations };
}

/**
 * Resolves how many groups to request. A limit that isn't a positive integer falls back to the default, and the
 * result never exceeds the server's query limit, since the API rejects either while it runs the whole batch.
 */
function getLimit(limit: unknown): number {
	const requested = Number.isInteger(limit) && (limit as number) > 0 ? (limit as number) : DEFAULT_LIMIT;
	const max = useServerStore().info.queryLimit?.max;

	return max && max !== -1 ? Math.min(requested, max) : requested;
}

export default definePanel({
	id: 'metric-list',
	name: '$t:panels.metric_list.name',
	icon: 'format_list_numbered_rtl',
	description: '$t:panels.metric_list.description',
	component: PanelMetricList,
	query(options) {
		if (!options?.collection || !options.groupByField || !options.aggregateFunction) return [];
		if (options.aggregateFunction !== 'count' && !options.aggregateField) return [];

		const collectionsStore = useCollectionsStore();
		const collectionInfo = collectionsStore.getCollection(options.collection);

		if (!collectionInfo || collectionInfo.meta?.singleton) return [];

		const { fields, relations } = getCollectionNames(options.collection);
		if (getMetricListConflict(options, fields, relations)) return [];

		// The API checks a grouping field's permissions only while it runs the batch, so one the viewer can't read fails every panel in it
		if (!fields.includes(options.groupByField)) return [];

		const sortColumn = options.aggregateField ? `${options.aggregateFunction}.${options.aggregateField}` : 'count.*';
		const sort = [options.sortDirection === 'asc' ? sortColumn : `-${sortColumn}`];

		const aggregate = {
			[options.aggregateFunction]: [options.aggregateField || '*'],
		};

		const group = [options.groupByField];

		const panelQuery: PanelQuery = {
			collection: options.collection,
			query: {
				sort,
				limit: getLimit(options.limit),
				aggregate,
				group,
			},
		};

		if (options.filter && Object.keys(options.filter).length > 0) {
			panelQuery.query.filter = options.filter;
		}

		return panelQuery;
	},
	options: ({ options }) => {
		const fieldsStore = useFieldsStore();
		const numberFormat = getMetricNumberFormat(options ?? {});

		const fieldType = computed(() => {
			return options?.collection && options?.aggregateField
				? fieldsStore.getField(options.collection, options.aggregateField)?.type
				: null;
		});

		const fieldIsNumber = computed(() =>
			fieldType.value ? ['integer', 'bigInteger', 'float', 'decimal'].includes(fieldType.value) : false
		);

		const names = options?.collection ? getCollectionNames(options.collection) : { fields: [], relations: [] };

		const unavailable = (aggregateFunction: string) =>
			(aggregateFunction !== 'count' && !options?.aggregateField) ||
			getMetricListConflict({ ...(options as MetricListOptions), aggregateFunction }, names.fields, names.relations) !==
				null;

		const deniedGroupFields = ['group', getSentOperation(options ?? {})].filter((name): name is string => !!name);

		return [
			{
				field: 'collection',
				type: 'string',
				name: '$t:collection',
				meta: {
					interface: 'system-collection',
					options: {
						includeSystem: true,
						includeSingleton: false,
					},
					width: 'half',
				},
			},
			{
				field: 'limit',
				type: 'integer',
				name: '$t:limit',
				schema: {
					default_value: DEFAULT_LIMIT,
				},
				meta: {
					interface: 'input',
					width: 'half',
				},
			},

			{
				field: 'groupByField',
				type: 'string',
				name: 'GroupBy Field',
				meta: {
					interface: 'system-field',
					options: {
						collectionField: 'collection',
						allowPrimaryKey: true,
						allowNone: true,
						fieldDenyList: deniedGroupFields,
					},
					width: 'half',
				},
			},
			{
				field: 'aggregateField',
				type: 'string',
				name: 'Aggregated Field',
				meta: {
					interface: 'system-field',
					options: {
						collectionField: 'collection',
						allowPrimaryKey: true,
						allowNone: true,
					},
					width: 'half',
				},
			},
			{
				field: 'aggregateFunction',
				type: 'string',
				name: '$t:aggregate_function',
				meta: {
					width: 'half',
					interface: 'select-dropdown',
					options: {
						choices: [
							{
								text: 'Count',
								value: 'count',
								disabled: unavailable('count'),
							},
							{
								text: 'Count (Distinct)',
								value: 'countDistinct',
								disabled: unavailable('countDistinct'),
							},
							{
								divider: true,
							},
							{
								text: 'Average',
								value: 'avg',
								disabled: !fieldIsNumber.value || unavailable('avg'),
							},
							{
								text: 'Average (Distinct)',
								value: 'avgDistinct',
								disabled: !fieldIsNumber.value || unavailable('avgDistinct'),
							},
							{
								text: 'Sum',
								value: 'sum',
								disabled: !fieldIsNumber.value || unavailable('sum'),
							},
							{
								text: 'Sum (Distinct)',
								value: 'sumDistinct',
								disabled: !fieldIsNumber.value || unavailable('sumDistinct'),
							},
						],
					},
				},
			},
			{
				field: 'sortDirection',
				type: 'string',
				name: '$t:sort_direction',
				schema: {
					default_value: 'desc',
				},
				meta: {
					interface: 'select-dropdown',
					options: {
						choices: [
							{
								text: '$t:sort_asc',
								value: 'asc',
							},
							{
								text: '$t:sort_desc',
								value: 'desc',
							},
						],
					},
					width: 'half',
				},
			},
			{
				field: 'filter',
				type: 'json',
				name: '$t:filter',
				meta: {
					interface: 'system-filter',
					options: {
						collectionField: 'collection',
					},
				},
			},
			{
				field: 'styleDivider',
				type: 'alias',
				meta: {
					interface: 'presentation-divider',
					options: {
						icon: 'style',
						title: 'Style & Format',
					},
					special: ['alias', 'no-data'],
				},
			},
			{
				field: 'prefix',
				type: 'string',
				name: '$t:prefix',
				meta: {
					interface: 'input',
					width: 'half',
					options: {
						placeholder: '$t:prefix_placeholder',
						trim: false,
					},
				},
			},
			{
				field: 'suffix',
				type: 'string',
				name: '$t:suffix',
				meta: {
					interface: 'input',
					width: 'half',
					options: {
						placeholder: '$t:suffix_placeholder',
						trim: false,
					},
				},
			},
			{
				field: 'numberStyle',
				type: 'string',
				name: '$t:style',
				schema: {
					default_value: 'decimal',
				},
				meta: {
					interface: 'select-dropdown',
					options: {
						choices: [
							{
								text: '$t:decimal',
								value: 'decimal',
							},
							{
								text: '$t:currency',
								value: 'currency',
							},
							{
								text: '$t:percent',
								value: 'percent',
							},
							{
								text: '$t:unit',
								value: 'unit',
							},
						],
					},
					width: 'half',
				},
			},
			{
				field: 'notation',
				type: 'string',
				name: '$t:notation',
				schema: {
					default_value: 'standard',
				},
				meta: {
					interface: 'select-dropdown',
					options: {
						choices: [
							{
								text: '$t:standard',
								value: 'standard',
							},
							{
								text: '$t:scientific',
								value: 'scientific',
							},
							{
								text: '$t:engineering',
								value: 'engineering',
							},
							{
								text: '$t:compact',
								value: 'compact',
							},
						],
					},
					width: 'half',
				},
			},
			{
				field: 'unit',
				type: 'string',
				name: '$t:unit',
				schema: {
					default_value: '',
				},
				meta: {
					interface: 'input',
					hidden: options?.numberStyle !== 'unit' && options?.numberStyle !== 'currency',
				},
			},
			{
				field: 'minimumFractionDigits',
				type: 'integer',
				name: '$t:minimum_fraction_digits',
				meta: {
					interface: 'input',
					width: 'half',
					options: {
						placeholder: '$t:decimals_placeholder',
					},
				},
				schema: {
					default_value: numberFormat.minimumFractionDigits,
				},
			},
			{
				field: 'maximumFractionDigits',
				type: 'integer',
				name: '$t:maximum_fraction_digits',
				meta: {
					interface: 'input',
					width: 'half',
					options: {
						placeholder: '$t:decimals_placeholder',
					},
				},
				schema: {
					default_value: numberFormat.maximumFractionDigits,
				},
			},
			{
				field: 'conditionalFormatting',
				type: 'json',
				name: '$t:conditional_styles',
				meta: {
					interface: 'list',
					width: 'full',
					options: {
						template: '{{color}} {{operator}} {{value}}',
						fields: [
							{
								field: 'operator',
								name: '$t:operator',
								type: 'string',
								schema: {
									default_value: '=',
								},
								meta: {
									interface: 'select-dropdown',
									options: {
										choices: [
											{
												text: '$t:operators.eq',
												value: '=',
											},
											{
												text: '$t:operators.neq',
												value: '!=',
											},
											{
												text: '$t:operators.gt',
												value: '>',
											},
											{
												text: '$t:operators.gte',
												value: '>=',
											},
											{
												text: '$t:operators.lt',
												value: '<',
											},
											{
												text: '$t:operators.lte',
												value: '<=',
											},
										],
									},
									width: 'half',
								},
							},
							{
								field: 'value',
								name: '$t:value',
								type: 'string',
								schema: {
									default_value: 0,
								},
								meta: {
									interface: 'input',
									width: 'half',
								},
							},
							{
								field: 'color',
								name: '$t:color',
								type: 'string',
								meta: {
									interface: 'select-color',
									display: 'color',
								},
							},
						],
					},
				},
			},
		];
	},
	minWidth: 12,
	minHeight: 6,
});
