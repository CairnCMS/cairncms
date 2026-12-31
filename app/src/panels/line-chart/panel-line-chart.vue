<template>
	<div class="line-chart">
		<p v-if="rows.length === 0" class="message type-note">{{ t('no_data') }}</p>
		<p v-else-if="overLimit" v-tooltip="isSparkline ? limitMessage : undefined" class="message type-note">
			<v-icon v-if="isSparkline" name="warning" small />
			<template v-else>{{ limitMessage }}</template>
		</p>
		<template v-else>
			<div class="chart">
				<div ref="chartEl" class="chart-canvas" />
			</div>
			<p v-if="mayBeIncomplete" v-tooltip="incompleteMessage" class="notice type-note">
				<v-icon name="warning" x-small />
				<span v-if="!isSparkline" class="notice-text">{{ incompleteMessage }}</span>
			</p>
		</template>
	</div>
</template>

<script lang="ts" setup>
import { useFieldsStore } from '@/stores/fields';
import { useServerStore } from '@/stores/server';
import type { Filter } from '@cairncms/types';
import { abbreviateNumber } from '@cairncms/utils';
import { cssVar } from '@cairncms/utils/browser';
import ApexCharts from 'apexcharts';
import chroma from 'chroma-js';
import { isNil, isPlainObject } from 'lodash';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { monoThemeGenerator } from '../pie-chart/color-generator';

const MAX_SERIES = 100;
const MAX_POINTS = 10_000;

const props = withDefaults(
	defineProps<{
		showHeader?: boolean;
		height: number;
		width: number;
		collection: string;
		data?: Record<string, any>[];
		aggregation?: string;
		grouping?: string;
		categoryField?: string;
		measureField?: string;
		color?: string;
		filter?: Filter;
		decimals?: number;
		showAxisLabels?: string;
		showLegend?: boolean;
		showMarker?: boolean;
		curveType?: string;
		fillType?: string;
		min?: number | string | null;
		max?: number | string | null;
	}>(),
	{
		showHeader: false,
		data: () => [],
		aggregation: 'none',
		showAxisLabels: 'both',
		showLegend: false,
		showMarker: true,
		curveType: 'smooth',
		decimals: 2,
		color: 'var(--primary)',
		fillType: 'gradient',
	}
);

type Point = { x: number; y: number | null };

const { t, n } = useI18n();

const fieldsStore = useFieldsStore();
const serverStore = useServerStore();

const chartEl = ref<HTMLElement>();
const chart = ref<ApexCharts>();

const rows = computed(() => (Array.isArray(props.data) ? props.data : []));
const isRawValues = computed(() => props.aggregation === 'none');

function toNumber(value: unknown): number | null {
	if (isNil(value) || value === '') return null;

	const number = Number(value);
	return Number.isFinite(number) ? number : null;
}

function valueOf(row: Record<string, any>): number | null {
	if (isRawValues.value) return toNumber(row[props.measureField!]);
	if (!props.measureField) return toNumber(row[props.aggregation!]);
	return toNumber(row[props.aggregation!]?.[props.measureField]);
}

const chartData = computed(() => {
	const categories: unknown[] = [];

	if (isRawValues.value) {
		const data = rows.value.map((row, index) => {
			categories.push(row[props.categoryField!]);
			return { x: index, y: valueOf(row) };
		});

		return { categories, series: [{ name: props.measureField ?? '', data }] };
	}

	// ApexCharts aligns categories by index, which shifts points when a series skips a category.
	const positions = new Map<unknown, number>();
	const series = new Map<unknown, Point[]>();

	for (const row of rows.value) {
		const category = row['group']?.[props.categoryField!];

		if (!positions.has(category)) {
			positions.set(category, categories.length);
			categories.push(category);
		}

		const name = props.grouping ? row['group']?.[props.grouping] : props.measureField ?? props.aggregation;
		const points = series.get(name) ?? [];
		points.push({ x: positions.get(category)!, y: valueOf(row) });
		series.set(name, points);
	}

	return {
		categories,
		series: Array.from(series, ([name, data]) => ({ name: String(name ?? ''), data })),
	};
});

/** Previous rows remain during a reload. Compare group keys because null is a valid group value. */
const isPending = computed(() => {
	if (isRawValues.value) return false;

	const keys = new Set([props.categoryField, props.grouping].filter((key): key is string => !!key));

	return rows.value.some((row) => {
		const group = row['group'];
		if (!isPlainObject(group)) return true;

		const present = Object.keys(group);
		return present.length !== keys.size || present.some((key) => !keys.has(key));
	});
});

const overLimit = computed(() => {
	const { series } = chartData.value;
	if (series.length < 2) return false;
	if (series.length > MAX_SERIES) return true;

	// ApexCharts iterates to the length of the longest series for every line.
	const longest = Math.max(...series.map(({ data }) => data.length));
	return series.length * longest > MAX_POINTS;
});

const rowLimit = computed(() => {
	const max = serverStore.info.queryLimit?.max;
	return max && max !== -1 ? max : null;
});

const mayBeIncomplete = computed(() => rowLimit.value !== null && rows.value.length >= rowLimit.value);

const isSparkline = computed(() => props.width < 12 || props.height < 10);
const limitMessage = computed(() => t('panels.linechart.too_many_points'));
const incompleteMessage = computed(() => t('panels.linechart.may_be_incomplete', { count: rowLimit.value }));

function toBound(value: unknown): number | undefined {
	return toNumber(value) ?? undefined;
}

const valueRange = computed(() => {
	let highest = -Infinity;
	let lowest = Infinity;

	for (const { data } of chartData.value.series) {
		for (const { y } of data) {
			if (y === null) continue;
			highest = Math.max(highest, y);
			lowest = Math.min(lowest, y);
		}
	}

	return Number.isFinite(highest) ? { highest, lowest } : null;
});

const xAxisLayout = computed(() => {
	const last = chartData.value.categories.length - 1;
	if (last < 1) return { min: -1, max: 1, tickAmount: 2 };

	const target = Math.max(1, Math.min(last, Math.floor(props.width / 3)));
	const step = Math.ceil(last / target);
	let tickAmount = Math.ceil(last / step);

	// ApexCharts can clip a series' only marker at the right edge.
	const onEdge = chartData.value.series.some(({ data }) => data.length === 1 && data[0]!.x === step * tickAmount);
	if (onEdge) tickAmount += 1;

	return { min: 0, max: step * tickAmount, tickAmount };
});

// ApexCharts can hide isolated points at the upper and lower bounds.
const HEADROOM = 0.05;

const yAxisRange = computed(() => {
	const chosenMin = toBound(props.min);
	const chosenMax = toBound(props.max);

	if (chosenMin !== undefined && chosenMax !== undefined) {
		return { min: Math.min(chosenMin, chosenMax), max: Math.max(chosenMin, chosenMax) };
	}

	const values = valueRange.value;
	if (!values) return { min: chosenMin, max: chosenMax };

	const spread = values.highest - values.lowest || Math.abs(values.highest) || 1;

	let max = chosenMax ?? values.highest + spread * HEADROOM;
	if (chosenMin !== undefined && max <= chosenMin) max = chosenMin + spread;

	let min = chosenMin;

	if (min === undefined) {
		min = values.lowest - spread * HEADROOM;
		if (values.lowest >= 0) min = chosenMax === undefined ? Math.max(0, min) : 0;
		if (min >= max) min = max - spread;
	}

	return { min, max };
});

onMounted(setUpChart);

watch(
	[
		() => props.data,
		() => props.aggregation,
		() => props.grouping,
		() => props.categoryField,
		() => props.measureField,
		() => props.color,
		() => props.fillType,
		() => props.curveType,
		() => props.decimals,
		() => props.min,
		() => props.max,
		() => props.width,
		() => props.height,
		() => props.showHeader,
		() => props.showAxisLabels,
		() => props.showLegend,
		() => props.showMarker,
	],
	setUpChart,
	{ deep: true, flush: 'post' }
);

onUnmounted(() => {
	chart.value?.destroy();
});

function setUpChart() {
	if (isPending.value) return;

	chart.value?.destroy();
	chart.value = undefined;

	if (!chartEl.value || rows.value.length === 0 || overLimit.value) return;

	const { categories, series } = chartData.value;

	const primary = cssVar('--primary');

	const color =
		(props.color?.startsWith('var(--') ? cssVar(props.color.substring(4, props.color.length - 1)) : props.color) ||
		primary;

	// Browsers accept CSS colours that chroma-js cannot parse.
	const colors =
		series.length === 1 ? [color] : monoThemeGenerator(chroma.valid(color) ? color : primary, series.length);

	const sparkline = isSparkline.value;

	const categoryAt = (position: number) => {
		const index = Math.round(position);
		return Math.abs(position - index) < 0.001 ? String(categories[index] ?? '') : '';
	};

	chart.value = new ApexCharts(chartEl.value, {
		colors,
		chart: {
			type: props.fillType === 'disabled' ? 'line' : 'area',
			animation: {
				enabled: false,
			},
			height: '100%',
			width: '100%',
			dropShadow: {
				enabled: false,
			},
			toolbar: {
				show: false,
			},
			selection: {
				enabled: false,
			},
			zoom: {
				enabled: false,
			},
			fontFamily: 'var(--family-sans-serif)',
			foreColor: 'var(--foreground-subdued)',
			sparkline: {
				enabled: sparkline,
			},
		},
		series,
		stroke: {
			curve: props.curveType,
			width: 2,
			lineCap: 'round',
		},
		tooltip: {
			theme: 'light',
			marker: {
				show: props.showMarker,
			},
			x: {
				formatter: (position: number) => `${categoryAt(position)}:`,
			},
			y: {
				title: {
					formatter: (seriesName: string | number) => {
						// Numeric formatting would merge distinct group labels such as "001" and "1".
						if (props.grouping && !isRawValues.value) return `${seriesName}:`;
						if (!seriesName) return;

						const field = fieldsStore.getField(props.collection, String(seriesName));
						if (field) return field.name;

						if (isNaN(Number(seriesName))) return `${t(String(seriesName))}:`;
						return `${n(Number(seriesName))}:`;
					},
				},
				formatter(value: number) {
					if (isNil(value)) return;

					return n(value, 'decimal', { minimumFractionDigits: 0, maximumFractionDigits: props.decimals } as any);
				},
			},
		},
		dataLabels: {
			enabled: false,
		},
		grid: {
			borderColor: 'var(--border-subdued)',
			padding: sparkline
				? {
						top: props.showHeader ? 0 : 5,
						bottom: 5,
						left: 0,
						right: 0,
				  }
				: {
						top: props.showHeader ? -20 : -2,
						bottom: 0,
						left: 12,
						right: 12,
				  },
		},
		markers: {
			colors,
			strokeColors: colors,
		},
		fill: {
			// ApexCharts adds 0.000001 to the last point of a flat series with a gradient fill.
			type: series.map(({ data }) =>
				props.fillType === 'disabled' || data.every(({ y }) => y === data[0]!.y) ? 'solid' : props.fillType
			),
			gradient: {
				colorStops: colors.map((color) => {
					return [
						{
							offset: 0,
							color,
							opacity: 0.25,
						},
						{
							offset: 100,
							color,
							opacity: 0,
						},
					];
				}),
			},
		},
		xaxis: {
			type: 'numeric',
			min: xAxisLayout.value.min,
			max: xAxisLayout.value.max,
			tickAmount: xAxisLayout.value.tickAmount,
			toolbar: false,
			tooltip: {
				enabled: false,
			},
			axisTicks: {
				show: false,
			},
			axisBorder: {
				show: false,
			},
			labels: {
				show: ['both', 'xAxis'].includes(props.showAxisLabels),
				offsetY: -4,
				formatter: (position: string | number) => categoryAt(Number(position)),
				style: {
					fontFamily: 'var(--family-sans-serif)',
					foreColor: 'var(--foreground-subdued)',
					fontWeight: 600,
					fontSize: '10px',
				},
			},
			crosshairs: {
				stroke: {
					color: 'var(--border-normal)',
				},
			},
		},
		yaxis: {
			show: ['both', 'yAxis'].includes(props.showAxisLabels),
			// ApexCharts can round the axis maximum below the highest point.
			forceNiceScale: false,
			tickAmount: props.height - 4,
			axisBorder: {
				show: false,
			},
			axisTicks: {
				show: false,
			},
			min: yAxisRange.value.min,
			max: yAxisRange.value.max,
			labels: {
				show: ['both', 'yAxis'].includes(props.showAxisLabels),
				formatter: (value: number) => {
					return value > 10000
						? abbreviateNumber(value, 1)
						: n(value, 'decimal', {
								minimumFractionDigits: 0,
								maximumFractionDigits: props.decimals,
						  } as any);
				},
				style: {
					fontFamily: 'var(--family-sans-serif)',
					foreColor: 'var(--foreground-subdued)',
					fontWeight: 600,
					fontSize: '10px',
				},
			},
		},
		legend: {
			show: props.showLegend && !sparkline,
			position: 'bottom',
			offsetY: -4,
			markers: {
				width: 8,
				height: 8,
			},
			fontFamily: 'var(--family-sans-serif)',
			foreColor: 'var(--foreground-normal)',
			fontWeight: 600,
			fontSize: '10px',
		},
	});

	chart.value.render();
}
</script>

<style scoped>
.line-chart {
	display: flex;
	flex-direction: column;
	padding: 0;
	height: 100%;
	width: 100%;
}

.chart {
	flex: 1;
	min-height: 0;
}

.chart-canvas {
	height: 100%;
}

.message {
	display: flex;
	align-items: center;
	justify-content: center;
	height: 100%;
	padding: 0 0.75rem;
	overflow: hidden;
	text-align: center;
}

.notice {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: 0.25rem;
	padding: 0 0.75rem 0.25rem;
	white-space: nowrap;
}

.notice-text {
	overflow: hidden;
	text-overflow: ellipsis;
}
</style>

<style>
.apexcharts-tooltip.apexcharts-theme-light {
	border-color: var(--border-normal) !important;
}

.apexcharts-tooltip.apexcharts-theme-light .apexcharts-tooltip-title {
	border-color: var(--border-normal) !important;
	margin-bottom: 0;
	padding: 0 0.25rem;
	font-weight: 600 !important;
	font-size: 0.625rem !important;
	background-color: var(--background-subdued) !important;
}

.apexcharts-tooltip-y-group {
	padding: 0 0 0 0px;
	font-weight: 600 !important;
	font-size: 0.625rem !important;
}

.apexcharts-tooltip-series-group {
	background-color: var(--background-normal-alt) !important;
	padding: 0;
}

.apexcharts-tooltip-series-group.apexcharts-active,
.apexcharts-tooltip-series-group:last-child {
	padding: 0 0.25rem !important;
	padding-bottom: 0px !important;
}

.apexcharts-tooltip-text {
	line-height: 0.5 !important;
	color: var(--foreground-normal);
}

.apexcharts-tooltip-marker {
	height: 0.5rem !important;
	width: 0.5rem !important;
	padding: 0.25rem !important;
}

.apexcharts-yaxistooltip {
	padding: 0 !important;
}
</style>
