<template>
	<div class="v-segmented-control" role="radiogroup" :aria-label="label" :aria-disabled="disabled || undefined">
		<button
			v-for="(item, index) in items"
			:key="item.value"
			:ref="(element) => (segments[index] = element as HTMLButtonElement | null)"
			type="button"
			role="radio"
			class="segment"
			:class="{ checked: item.value === modelValue }"
			:aria-checked="item.value === modelValue"
			:tabindex="index === tabStop ? 0 : -1"
			:disabled="!isEnabled(index)"
			@click="select(index)"
			@keydown="onKeydown($event, index)"
		>
			{{ item.text }}
		</button>
	</div>
</template>

<script setup lang="ts">
import { computed } from 'vue';

export type SegmentedControlItem = { text: string; value: string | number; disabled?: boolean };

const props = defineProps<{
	/** Names the group for assistive technology. */
	label: string;
	items: SegmentedControlItem[];
	modelValue?: string | number | null;
	disabled?: boolean;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: string | number] }>();

const segments: (HTMLButtonElement | null)[] = [];

function isEnabled(index: number): boolean {
	return !props.disabled && props.items[index] !== undefined && !props.items[index]!.disabled;
}

const enabledIndexes = computed(() => props.items.map((_item, index) => index).filter(isEnabled));

// The checked segment holds the tab stop, unless it's disabled, when the first enabled segment does.
const tabStop = computed(() => {
	const checked = props.items.findIndex((item) => item.value === props.modelValue);
	return checked !== -1 && isEnabled(checked) ? checked : enabledIndexes.value[0] ?? -1;
});

function select(index: number) {
	const item = props.items[index];
	if (item === undefined || !isEnabled(index) || item.value === props.modelValue) return;
	emit('update:modelValue', item.value);
}

function neighbor(index: number, direction: 1 | -1): number | undefined {
	const enabled = enabledIndexes.value;
	if (enabled.length === 0) return undefined;

	const position = enabled.indexOf(index);
	return enabled[(position + direction + enabled.length) % enabled.length];
}

function onKeydown(event: KeyboardEvent, index: number) {
	let target: number | undefined;

	switch (event.key) {
		case 'ArrowRight':
		case 'ArrowDown':
			target = neighbor(index, 1);
			break;
		case 'ArrowLeft':
		case 'ArrowUp':
			target = neighbor(index, -1);
			break;
		case 'Home':
			target = enabledIndexes.value[0];
			break;
		case 'End':
			target = enabledIndexes.value.at(-1);
			break;
		default:
			return;
	}

	event.preventDefault();
	if (target === undefined) return;

	select(target);
	segments[target]?.focus();
}
</script>

<style lang="scss" scoped>
.v-segmented-control {
	display: inline-flex;
	gap: 2px;
	padding: 2px;
	background-color: var(--background-normal);
	border-radius: var(--border-radius);
}

.segment {
	padding: 3px 12px;
	color: var(--foreground-subdued);
	font-size: 14px;
	line-height: 22px;
	border-radius: calc(var(--border-radius) - 2px);
	transition: color var(--fast) var(--transition), background-color var(--fast) var(--transition);

	&:hover:not(:disabled, .checked) {
		color: var(--foreground-normal);
	}

	&.checked {
		color: var(--foreground-normal);
		background-color: var(--background-page);
		box-shadow: inset 0 0 0 var(--border-width) var(--foreground-subdued);
	}

	&:focus-visible {
		outline: var(--border-width) solid var(--primary);
		outline-offset: 1px;
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
}
</style>
