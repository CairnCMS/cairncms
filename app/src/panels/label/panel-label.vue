<script setup lang="ts">
import { onMounted, onBeforeUnmount, onUpdated, ref, type CSSProperties, type Ref } from 'vue';
import { useAutoFontFit } from '@/composables/use-auto-fit-text';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
	defineProps<{
		showHeader?: boolean;
		text?: string | null;
		whiteSpace?: CSSProperties['white-space'];
		color?: string | undefined;
		textAlign?: CSSProperties['text-align'];
		fontSize?: string;
		fontWeight?: number | undefined;
		fontStyle?: string | undefined;
		font?: 'sans-serif' | 'serif' | 'monospace';
	}>(),
	{
		showHeader: false,
		text: '',
		color: undefined,
		whiteSpace: 'normal',
		textAlign: 'center',
		fontSize: 'auto',
		fontWeight: 800,
		fontStyle: undefined,
		font: 'sans-serif',
	}
);

const MIN_PADDING_REM = 0.75;

const labelContainer: Ref<HTMLDivElement | null> = ref(null);
const labelText: Ref<HTMLParagraphElement | null> = ref(null);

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
	if (props.fontSize !== 'auto' || !props.text) {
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
</script>

<template>
	<div
		ref="labelContainer"
		class="label type-title selectable"
		:class="[font, { 'has-header': showHeader }]"
		:style="{ color: color }"
	>
		<p
			ref="labelText"
			class="label-text"
			:style="{ whiteSpace, fontWeight, textAlign, fontStyle, fontSize: fontSize !== 'auto' ? fontSize : undefined }"
		>
			{{ text }}
		</p>
	</div>
</template>

<style lang="scss" scoped>
.label-text {
	min-width: min-content;
	min-height: min-content;
	width: 100%;
}

.label {
	display: flex;
	align-items: center;
	width: 100%;
	height: 100%;
	color: var(--foreground-normal);
	font-weight: 500;
	line-height: 1.2;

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
