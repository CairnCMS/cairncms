<script setup lang="ts">
import chroma from 'chroma-js';
import { useI18n } from 'vue-i18n';
import { cssVar } from '@cairncms/utils/browser';
import { isNil } from 'lodash';
import { checkMatchingConditionalFill, type ConditionalFillFormat } from '@/utils/conditional-fill';
import { formatNumber } from '@/utils/format-number';
import { computed } from 'vue';
import type { Style, Notation, Unit } from '@/utils/format-number';
import { getMetricNumberFormat } from '../metric/get-metric-number-format';

export interface Group {
	[groupByField: string]: string;
}

export interface Aggregate {
	[aggregateFunction: string]: number | { [aggregateField: string]: number | null } | null;
}

type DataPoint = Aggregate & { group: Group };

const props = withDefaults(
	defineProps<{
		showHeader?: boolean;
		groupByField?: string;
		aggregateField?: string;
		aggregateFunction?: string;
		sortDirection?: string;

		notation?: Notation;
		numberStyle?: Style;
		unit?: Unit;
		prefix?: string | null;
		suffix?: string | null;
		minimumFractionDigits?: number;
		maximumFractionDigits?: number;
		conditionalFormatting?: ConditionalFillFormat[] | null;

		collection: string;
		dashboard: string;
		data?: Array<DataPoint>;
	}>(),
	{
		showHeader: false,
		groupByField: '',
		aggregateField: '',
		aggregateFunction: '',
		sortDirection: 'desc',

		notation: 'standard',
		numberStyle: 'decimal',
		unit: undefined,
		prefix: '',
		suffix: '',
		minimumFractionDigits: undefined,
		maximumFractionDigits: undefined,
		conditionalFormatting: () => [],
		data: () => [],
	}
);

const BAR_ALPHA = 0.31;

const { locale, t } = useI18n();

/** Reads a row's aggregate value: the row count for Count without a field, otherwise the chosen field's result. */
function valueOf(row: DataPoint): number | null {
	const result = props.aggregateField
		? (row[props.aggregateFunction] as Record<string, unknown> | null)?.[props.aggregateField]
		: row[props.aggregateFunction];

	if (isNil(result)) return null;

	const value = Number(result);
	return Number.isFinite(value) ? value : null;
}

const rows = computed(() => (props.data ?? []).map((row) => ({ row, value: valueOf(row) })));

const largestMagnitude = computed(() => Math.max(0, ...rows.value.map(({ value }) => Math.abs(value ?? 0))));

function widthOfRow(value: number | null) {
	if (value === null || largestMagnitude.value === 0) return '0%';
	return `${Math.min(100, (Math.abs(value) / largestMagnitude.value) * 100)}%`;
}

function displayValue(value: number | null) {
	if (value === null) return '';

	const { minimumFractionDigits, maximumFractionDigits } = getMetricNumberFormat(props);

	return formatNumber(value, locale.value, {
		notation: props.notation,
		style: props.numberStyle,
		unit: props.unit,
		minimumFractionDigits,
		maximumFractionDigits,
		currency: props.numberStyle === 'currency' ? String(props.unit) : undefined,
	});
}

function getColor(value: number | null): string {
	let matchingFormat: ConditionalFillFormat | null = null;

	for (const format of props.conditionalFormatting ?? []) {
		if (checkMatchingConditionalFill(value, format, true)) {
			matchingFormat = format;
		}
	}

	return matchingFormat?.color || cssVar('--primary');
}

function barColor(value: number | null) {
	const color = getColor(value);

	try {
		return chroma(color).alpha(BAR_ALPHA).css();
	} catch {
		return color;
	}
}

function numberColor(value: number | null) {
	const color = getColor(value);

	try {
		return chroma(color).darken(2).hex();
	} catch {
		return color;
	}
}
</script>

<template>
	<div class="metric-list" :class="{ 'has-header': showHeader }">
		<p v-if="rows.length === 0" class="no-data type-note">{{ t('no_data') }}</p>
		<div v-else>
			<v-list class="metric-list">
				<v-list-item v-for="{ row, value } in rows" :key="row['group'][groupByField]" class="metric-list-item">
					<div class="metric-row">
						<div class="metric-bar" :style="{ width: widthOfRow(value), 'background-color': barColor(value) }" />

						<div class="metric-bar-text">
							<render-template
								:item="{ [groupByField]: row['group'][groupByField] }"
								:collection="collection"
								:template="`{{${groupByField}}}`"
							/>
						</div>

						<div class="metric-bar-number" :style="{ color: numberColor(value) }">
							{{ prefix }}{{ displayValue(value) }}{{ suffix }}
						</div>
					</div>
				</v-list-item>
			</v-list>
		</div>
	</div>
</template>

<style scoped>
.metric-list {
	--v-list-padding: 0;
	--v-list-border-radius: 0;
	--v-list-item-border-radius: 0;
	--v-list-item-padding: 0.375rem;
	--v-list-item-margin: 0;
	height: 100%;
	padding: 0.375rem;
	overflow-y: auto;
	overflow-x: hidden;
}

.no-data {
	display: flex;
	align-items: center;
	justify-content: center;
	height: 100%;
}

.metric-list-item {
	height: 2.25rem;
	border-bottom: var(--border-width) solid var(--border-subdued);
}

.metric-list-item:last-child {
	border-bottom: 0;
}

.metric-row {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 0.5rem;
	width: 100%;
	height: 100%;
}

.metric-bar {
	position: absolute;
	top: 0.125rem;
	bottom: 0.125rem;
	left: 0;
	border-radius: 0.25rem;
}

.metric-bar-text {
	position: relative;
	min-width: 0;
	padding: 0 0.375rem;
	overflow: hidden;
	white-space: pre;
	text-overflow: ellipsis;
}

.metric-bar-number {
	position: relative;
	flex-shrink: 0;
	padding: 0 0.25rem;
	font-weight: 600;
	white-space: pre;
	font-size: 0.8125rem;
}
</style>
