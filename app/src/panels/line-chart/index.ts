import { useFieldsStore } from '@/stores/fields';
import { getCollectionFieldNames, getGroupConflict } from '@/utils/get-group-conflict';
import type { DeepPartial, Field } from '@cairncms/types';
import { definePanel } from '@cairncms/utils';
import { computed } from 'vue';
import { getLegacyOptions } from './legacy-options';
import { isVariableDrivenChart, normalizeLineChartOptions } from './normalize-options';
import PanelLineChart from './panel-line-chart.vue';
import PreviewSVG from './preview.svg?raw';

const DEFAULT_AGGREGATION = 'none';

export default definePanel({
	id: 'line-chart',
	name: '$t:panels.linechart.name',
	description: '$t:panels.linechart.description',
	icon: 'show_chart',
	preview: PreviewSVG,
	component: PanelLineChart,
	normalizeOptions: normalizeLineChartOptions,
	query: (options) => {
		if (!options?.['collection'] || !options['categoryField']) return;

		const aggregation: string = options['aggregation'] ?? DEFAULT_AGGREGATION;
		const measureField: string | undefined = options['measureField'];

		if (aggregation === 'none') {
			if (!measureField) return;

			return {
				collection: options['collection'],
				query: {
					fields: [measureField, options['categoryField']],
					filter: options['filter'] ?? {},
					limit: -1,
				},
			};
		}

		if (aggregation !== 'count' && !measureField) return;

		const groups: string[] = [options['categoryField'], options['grouping']].filter((group) => !!group);
		const { columns } = getCollectionFieldNames(options['collection']);

		// A group field without a column or read permission can fail the entire GraphQL batch.
		if (groups.some((group) => !columns.includes(group))) return;

		if (getGroupConflict({ groups, aggregateFunction: aggregation, aggregateField: measureField })) return;

		return {
			collection: options['collection'],
			query: {
				filter: options['filter'] ?? {},
				limit: -1,
				aggregate: { [aggregation]: [measureField || '*'] },
				group: groups,
				sort: groups,
			},
		};
	},
	options: ({ options }) => {
		if (isVariableDrivenChart(options ?? {})) return getLegacyOptions(options) as DeepPartial<Field>[];

		const fieldsStore = useFieldsStore();
		const collection: string | undefined = options?.['collection'];
		const aggregation: string = options?.['aggregation'] ?? DEFAULT_AGGREGATION;

		const { fields, columns }: { fields: string[]; columns: string[] } = collection
			? getCollectionFieldNames(collection)
			: { fields: [], columns: [] };

		const fieldChoices = computed<{ value: string; text: string }[]>(() => {
			if (!collection) return [];

			return fieldsStore
				.getFieldsForCollection(collection)
				.filter(({ field }) => columns.includes(field))
				.map((field) => ({ value: field.field, text: field.name }));
		});

		const isRawValues = aggregation === 'none';
		const columnless = isRawValues ? [] : fields.filter((field) => !columns.includes(field));

		return [
			{
				field: 'collection',
				type: 'string',
				name: '$t:collection',
				meta: {
					interface: 'system-collection',
					required: true,
					options: {
						includeSystem: true,
					},
					width: 'half-left',
				},
			},
			{
				field: 'categoryField',
				name: '$t:x_axis',
				type: 'string',
				meta: {
					interface: 'system-field',
					required: true,
					width: 'half',
					options: {
						collectionField: 'collection',
						allowPrimaryKey: true,
						placeholder: '$t:primary_key',
						fieldDenyList: columnless,
					},
				},
			},
			{
				field: 'measureField',
				name: '$t:y_axis',
				type: 'string',
				meta: {
					interface: 'system-field',
					required: aggregation !== 'count',
					width: 'half',
					options: {
						collectionField: 'collection',
						typeAllowList: ['integer', 'bigInteger', 'float', 'decimal'],
						allowNone: aggregation === 'count',
					},
				},
			},
			{
				field: 'aggregation',
				type: 'string',
				name: '$t:aggregation',
				schema: {
					default_value: DEFAULT_AGGREGATION,
				},
				meta: {
					width: 'half',
					interface: 'select-dropdown',
					required: true,
					options: {
						choices: [
							{ text: '$t:count', value: 'count' },
							{ text: '$t:count_distinct', value: 'countDistinct' },
							{ text: '$t:avg', value: 'avg' },
							{ text: '$t:avg_distinct', value: 'avgDistinct' },
							{ text: '$t:sum', value: 'sum' },
							{ text: '$t:sum_distinct', value: 'sumDistinct' },
							{ text: '$t:min', value: 'min' },
							{ text: '$t:max', value: 'max' },
							{ text: '$t:panels.linechart.raw_values', value: 'none' },
						],
					},
				},
			},
			{
				field: 'grouping',
				type: 'string',
				name: '$t:series_grouping',
				meta: {
					width: 'half',
					interface: 'select-dropdown',
					readonly: isRawValues,
					options: {
						choices: fieldChoices.value,
						allowNone: true,
					},
				},
			},
			{
				field: 'filter',
				type: 'json',
				name: '$t:filter',
				meta: {
					interface: 'system-filter',
					options: {
						collectionName: options?.['collection'],
					},
				},
			},
			{
				field: 'decimals',
				type: 'integer',
				name: '$t:value_decimals',
				meta: {
					interface: 'input',
					width: 'half',
					options: {
						placeholder: '$t:decimals_placeholder',
					},
				},
				schema: {
					default_value: 2,
				},
			},
			{
				field: 'color',
				name: '$t:color',
				type: 'integer',
				schema: {
					default_value: 'var(--primary)',
				},
				meta: {
					interface: 'select-color',
					display: 'color',
					width: 'half',
				},
			},
			{
				field: 'min',
				type: 'integer',
				name: '$t:min_value',
				meta: {
					interface: 'input',
					width: 'half',
					options: {
						placeholder: '$t:automatic',
					},
				},
			},
			{
				field: 'max',
				type: 'integer',
				name: '$t:max_value',
				meta: {
					interface: 'input',
					width: 'half',
					options: {
						placeholder: '$t:automatic',
					},
				},
			},
			{
				field: 'curveType',
				type: 'string',
				name: '$t:panels.linechart.curve_type',
				meta: {
					interface: 'select-dropdown',
					width: 'half',
					options: {
						choices: [
							{
								text: '$t:panels.linechart.smooth',
								value: 'smooth',
							},
							{
								text: '$t:panels.linechart.straight',
								value: 'straight',
							},
							{
								text: '$t:panels.linechart.step_line',
								value: 'stepline',
							},
						],
					},
				},
				schema: {
					default_value: 'smooth',
				},
			},
			{
				field: 'fillType',
				type: 'string',
				name: '$t:panels.time_series.fill_type',
				meta: {
					interface: 'select-dropdown',
					width: 'half',
					options: {
						choices: [
							{
								text: 'Gradient',
								value: 'gradient',
							},
							{
								text: 'Solid',
								value: 'solid',
							},
							{
								text: 'Disabled',
								value: 'disabled',
							},
						],
					},
				},
				schema: {
					default_value: 'gradient',
				},
			},
			{
				field: 'showAxisLabels',
				type: 'string',
				name: '$t:show_axis_labels',
				meta: {
					interface: 'select-dropdown',
					options: {
						choices: [
							{
								value: 'both',
								text: '$t:both',
							},
							{
								value: 'yAxis',
								text: '$t:show_y_only',
							},
							{
								value: 'xAxis',
								text: '$t:show_x_only',
							},
							{
								value: 'none',
								text: '$t:none',
							},
						],
					},
					width: 'half',
				},
				schema: {
					default_value: 'both',
				},
			},
			{
				field: 'showMarker',
				name: '$t:panels.linechart.show_marker',
				type: 'boolean',
				schema: {
					default_value: true,
				},
				meta: {
					interface: 'boolean',
					width: 'half',
				},
			},
			{
				field: 'showLegend',
				type: 'boolean',
				name: '$t:panels.linechart.show_legend',
				meta: {
					interface: 'boolean',
					width: 'half',
				},
				schema: {
					default_value: false,
				},
			},
		];
	},
	minWidth: 6,
	minHeight: 6,
});
