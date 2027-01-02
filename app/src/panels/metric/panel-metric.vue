<script setup lang="ts">
import { Filter } from '@cairncms/types';
import { cssVar } from '@cairncms/utils/browser';
import { isNil } from 'lodash';
import { computed, ref, onMounted, onUpdated, onBeforeUnmount, type CSSProperties } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAutoFontFit } from '@/composables/use-auto-fit-text';
import { checkMatchingConditionalFill, type ConditionalFillFormat } from '@/utils/conditional-fill';
import { formatNumber } from '@/utils/format-number';
import type { Style, Notation, Unit } from '@/utils/format-number';
import { getMetricDisplayFormat } from './get-metric-number-format';

interface Props {
	showHeader?: boolean;
	sortField?: string;
	collection: string;
	field: string;
	function: string;
	filter?: Filter;
	data?: Record<string, any>[];
	notation?: Notation;
	numberStyle?: Style;
	unit?: Unit;
	prefix?: string | null;
	suffix?: string | null;
	minimumFractionDigits?: number;
	maximumFractionDigits?: number;
	abbreviate?: boolean;
	decimals?: number;
	conditionalFormatting?: ConditionalFillFormat[] | null;
	textAlign?: CSSProperties['text-align'];
	fontSize?: string;
	fontWeight?: number | undefined;
	fontStyle?: string | undefined;
	font?: 'sans-serif' | 'serif' | 'monospace';
}

const MIN_PADDING_REM = 0.5;

const props = withDefaults(defineProps<Props>(), {
	showHeader: false,
	sortField: undefined,
	data: () => [],
	filter: () => ({}),
	notation: undefined,
	numberStyle: 'decimal',
	unit: undefined,
	prefix: '',
	suffix: '',
	minimumFractionDigits: undefined,
	maximumFractionDigits: undefined,
	abbreviate: undefined,
	decimals: undefined,
	conditionalFormatting: () => [],
	fontSize: 'auto',
	fontWeight: 800,
	font: 'sans-serif',
	textAlign: 'center',
});

const { locale, t } = useI18n();

const labelContainer = ref<HTMLDivElement | null>(null);
const labelText = ref<HTMLParagraphElement | null>(null);

const { adjustFontSize } = useAutoFontFit(labelContainer, labelText);

let resizeObserver: ResizeObserver | null = null;

function adjustPadding() {
	const container = labelContainer.value;
	if (!container) return;

	if (props.showHeader) {
		container.style.padding = '0 0.75rem 0.75rem 0.75rem';
		return;
	}

	const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
	if (!(rootFontSize > 0)) return;

	const padding = Math.round(Math.min(container.offsetWidth, container.offsetHeight) * 0.05);
	container.style.padding = `${Math.max(MIN_PADDING_REM, padding / rootFontSize)}rem`;
}

function unmountResizeObserver() {
	if (resizeObserver) {
		resizeObserver.disconnect();
		resizeObserver = null;
	}
}

async function updateFit() {
	if (props.fontSize !== 'auto' || !props.data || props.data.length === 0) {
		unmountResizeObserver();
		return;
	}

	await document.fonts?.ready;
	adjustPadding();
	adjustFontSize();

	if (!resizeObserver) {
		const container = labelContainer.value;
		if (!container) return;

		resizeObserver = new ResizeObserver(() => {
			updateFit();
		});

		resizeObserver.observe(container);
	}

	adjustFontSize();
}

onMounted(() => {
	updateFit();
});

onUpdated(() => {
	updateFit();
});

onBeforeUnmount(() => {
	unmountResizeObserver();
});

const rawMetric = computed(() => {
	if (!props.data || props.data.length === 0) return undefined;

	if (props.field) {
		if (props.function === 'first' || props.function === 'last') return props.data[0][props.field];
		return props.data[0][props.function]?.[props.field];
	}

	return props.data[0][props.function];
});

const hasRows = computed(() => Array.isArray(props.data) && props.data.length > 0);

const metric = computed(() => {
	if (!hasRows.value) return null;
	if (typeof rawMetric.value === 'string' && ['first', 'last'].includes(props.function)) return rawMetric.value;

	const value = Number(rawMetric.value);
	return Number.isFinite(value) ? value : null;
});

const displayValue = computed(() => {
	if (isNil(metric.value)) return null;
	if (typeof metric.value === 'string') return metric.value;

	return formatNumber(metric.value, locale.value, {
		...getMetricDisplayFormat(props, metric.value),
		style: props.numberStyle,
		unit: props.unit,
		currency: props.numberStyle === 'currency' ? String(props.unit) : undefined,
	});
});

const displayText = computed(() => {
	if (isNil(displayValue.value) || displayValue.value === '') return '';
	return `${props.prefix ?? ''}${displayValue.value}${props.suffix ?? ''}`;
});

const color = computed(() => {
	if (isNil(metric.value) || isNil(rawMetric.value)) return null;

	const isNumber = typeof metric.value === 'number';
	let matchingFormat: ConditionalFillFormat | null = null;

	for (const format of props.conditionalFormatting ?? []) {
		if (checkMatchingConditionalFill(metric.value, format, isNumber)) {
			matchingFormat = format;
		}
	}

	return matchingFormat ? matchingFormat.color || cssVar('--primary') : null;
});
</script>

<template>
	<div ref="labelContainer" class="metric type-title selectable" :class="[font, { 'has-header': showHeader }]">
		<p v-if="!hasRows" class="no-data type-note">{{ t('no_data') }}</p>
		<p
			v-else
			ref="labelText"
			class="metric-text"
			:style="{ color, fontWeight, textAlign, fontStyle, fontSize: fontSize !== 'auto' ? fontSize : undefined }"
		>
			{{ displayText }}
		</p>
	</div>
</template>

<style lang="scss" scoped>
.metric-text {
	min-width: min-content;
	min-height: min-content;
	width: 100%;
}

.no-data {
	width: 100%;
	text-align: center;
}

.metric {
	display: flex;
	align-items: center;
	width: 100%;
	height: 100%;
	font-weight: 800;
	white-space: nowrap;
	line-height: 1.2;
	padding: 0.75rem;

	&.sans-serif {
		font-family: var(--family-sans-serif);
	}

	&.serif {
		font-family: var(--family-serif);
	}

	&.monospace {
		font-family: var(--family-monospace);
	}
}
</style>
