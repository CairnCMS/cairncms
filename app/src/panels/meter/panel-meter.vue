<template>
	<div class="panel-meter" :class="[{ 'has-header': showHeader }, `size-${size}`]">
		<output>{{ displayValue }}</output>
		<svg :width="svgSize.width" :height="svgSize.height">
			<circle
				cx="50%"
				:cy="size === 'half' ? '100%' : '50%'"
				fill="none"
				:stroke-width="strokeWidth"
				:stroke-linecap="roundedStroke ? 'round' : 'inherit'"
				:r="radius"
				stroke="var(--background-subdued)"
			/>
			<circle
				cx="50%"
				:cy="size === 'half' ? '100%' : '50%'"
				fill="none"
				:stroke-width="strokeWidth"
				:stroke-linecap="roundedStroke ? 'round' : 'inherit'"
				:r="radius"
				:stroke="conditionalColor"
			/>
		</svg>
	</div>
</template>

<script lang="ts" setup>
import { BaseConditionalFillOperators, PanelFunction } from '@/types/panels';
import { checkMatchingConditionalFill } from '@/utils/conditional-fill';
import { isNil } from 'lodash';
import { computed, unref } from 'vue';
import { useI18n } from 'vue-i18n';

interface Props {
	showHeader: boolean;
	collection: string;
	field: string;
	width: number;
	height: number;
	fn: PanelFunction;
	data?: { [fn: string]: { [field: string]: number } }[];
	size?: 'full' | 'half';
	decimals?: number;
	strokeWidth?: number;
	roundedStroke?: boolean;
	showPercentage?: boolean;
	color?: string;
	max?: number;
	conditionalFill?: { operator: BaseConditionalFillOperators; color: string; value: number | string | null }[] | null;
}

const props = withDefaults(defineProps<Props>(), {
	decimals: 0,
	data: () => [],
	strokeWidth: 20,
	roundedStroke: false,
	showPercentage: true,
	color: 'var(--primary)',
	max: 100,
	conditionalFill: () => [],
	size: 'full',
});

const { n } = useI18n();

const percent = computed(() => {
	if (props.data.length === 0) return 0;
	if (!props.fn || !props.field) return 0;
	return Number(props.data[0][props.fn][props.field]) / Number(props.max);
});

const displayValue = computed(() => {
	const percentDecimal = Number((unref(percent) * 100).toFixed(1));
	return props.showPercentage ? n(percentDecimal) + '%' : '';
});

const radius = computed(() => {
	// 24 is 12*2 padding, 4 is 2*2 border
	const widthPx = props.width * 20 - 24 - 4;
	let heightPx = props.height * 20 - 24 - 4;

	// Adjust for header if enabled, v-workspace-tile header has a fixed height of 42px
	if (props.showHeader) heightPx = heightPx - 42;

	const stroke = props.strokeWidth;

	// The SVG is the diameter plus the stroke wide, and for a half circle the radius plus the stroke tall
	if (props.size === 'half') return Math.max(0, Math.min((widthPx - stroke) / 2, heightPx - stroke));

	return Math.max(0, (Math.min(widthPx, heightPx) - stroke) / 2);
});

const svgSize = computed(() => {
	const width = unref(radius) * 2 + props.strokeWidth;

	if (props.size === 'half') {
		return {
			width,
			height: unref(radius) + props.strokeWidth,
		};
	}

	return {
		width,
		height: unref(radius) * 2 + props.strokeWidth,
	};
});

const circumference = computed(() => {
	return unref(radius) * 2 * Math.PI;
});

const dashOffset = computed(() => {
	const full = unref(circumference) - unref(percent) * unref(circumference);
	if (props.size === 'half') return full / 2;
	return full;
});

const conditionalColor = computed(() => {
	const defaultColor = props.color ?? 'var(--primary)';
	const rules = props.conditionalFill ?? [];

	if (props.data.length === 0 || rules.length === 0) return defaultColor;
	if (!props.fn || !props.field || isNil(props.data[0]?.[props.fn]?.[props.field])) return defaultColor;

	const percentValue = unref(percent) * 100;

	return rules.find((format) => checkMatchingConditionalFill(percentValue, format, true))?.color ?? defaultColor;
});

const fontSize = computed(() => Math.min(Math.ceil(unref(circumference) / 100) * 7, 48) + 'px');

const halfSizeOutputOffset = computed(() => unref(radius) / 4 + props.strokeWidth / 2 + 'px');
</script>

<style scoped>
.panel-meter {
	width: 100%;
	height: 100%;
	position: relative;
	padding: 0.75rem;
	display: grid;
	align-items: center;
	justify-items: center;
	justify-content: center;
}

.panel-meter > * {
	grid-column: 1;
	grid-row: 1;
}

.panel-meter.has-header {
	padding-top: 0;
}

.panel-meter output {
	z-index: 1;
	font-weight: 800;
	font-size: v-bind(fontSize);
	line-height: 3.25rem;
}

.panel-meter.size-half output {
	position: relative;
	top: v-bind(halfSizeOutputOffset);
}

.panel-meter svg circle:last-child {
	transform-origin: center center;
	transform: rotate(-90deg);
	stroke-dasharray: v-bind(circumference) v-bind(circumference);
	stroke-dashoffset: v-bind(dashOffset);
}

.panel-meter.size-half svg circle:last-child {
	transform-origin: bottom;
	transform: rotate(0deg);
}
</style>
