<template>
	<div class="system-flow-secret" @input.capture="formatInput">
		<v-input
			:model-value="isFlowSecret ? name : text"
			:placeholder="isFlowSecret ? t('interfaces.system-flow-secret.name_placeholder') : placeholder"
			:disabled="disabled"
			:class="{ 'flow-secret': isFlowSecret }"
			@update:model-value="isFlowSecret ? setName($event) : setText($event)"
		/>

		<div class="source-row">
			<v-segmented-control
				:label="t('source')"
				:items="sources"
				:model-value="mode"
				:disabled="disabled"
				@update:model-value="setMode($event as Mode)"
			/>

			<div v-if="isFlowSecret" class="actions">
				<button
					v-tooltip.left="t('interfaces.system-flow-secret.suggest')"
					type="button"
					class="suggest"
					:aria-label="t('interfaces.system-flow-secret.suggest')"
					:disabled="disabled || suggestion === null"
					@click="fillSuggestion"
				>
					<v-icon name="playlist_add" />
				</button>

				<button
					v-if="isValidName && isCopySupported"
					v-tooltip.bottom.start="t('copy')"
					type="button"
					class="copy"
					:aria-label="t('interfaces.system-flow-secret.copy_variable_name')"
					@click="copyToClipboard(variableName)"
				>
					<v-icon name="content_copy" />
				</button>
			</div>
		</div>

		<small v-if="isFlowSecret && name && !isValidName" class="invalid">
			{{ t('interfaces.system-flow-secret.invalid_name') }}
		</small>
	</div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
	inheritAttrs: false,
});
</script>

<script setup lang="ts">
import { useClipboard } from '@/composables/use-clipboard';
import {
	FLOW_SECRET_MARKER,
	getFlowSecretVariableName,
	hasFlowSecretMarker,
	isFlowSecretName,
} from '@cairncms/constants';
import { computed, inject, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { flowSecretNamingKey, suggestFlowSecretName } from './context';

type Mode = 'value' | 'flowSecret';

const props = defineProps<{
	value: unknown;
	field?: string;
	disabled?: boolean;
	placeholder?: string;
	/** The field in the same row that names this one, such as a header's name. */
	nameFrom?: string;
}>();

const emit = defineEmits(['input']);

const { t } = useI18n();
const { isCopySupported, copyToClipboard } = useClipboard();

const values = inject('values', ref<Record<string, unknown>>({}));
const naming = inject(flowSecretNamingKey, ref({ flowName: null, stepName: null }));

const mode = ref<Mode>('value');
const text = ref<string | number | null>(null);
const name = ref('');

const isFlowSecret = computed(() => mode.value === 'flowSecret');
const isValidName = computed(() => isFlowSecretName(name.value));
const variableName = computed(() => getFlowSecretVariableName(name.value));

const sources = computed(() => [
	{ text: t('value'), value: 'value' },
	{ text: t('interfaces.system-flow-secret.flow_secret'), value: 'flowSecret' },
]);

const suggestion = computed(() => {
	const fieldName = props.nameFrom === undefined ? props.field : values.value[props.nameFrom];

	return suggestFlowSecretName([
		naming.value.flowName,
		naming.value.stepName,
		typeof fieldName === 'string' ? fieldName : null,
	]);
});

watch(
	() => props.value,
	(value) => {
		if (hasFlowSecretMarker(value)) {
			const stored = value[FLOW_SECRET_MARKER];
			mode.value = 'flowSecret';
			name.value = typeof stored === 'string' ? stored : '';
		} else if (typeof value === 'string' || typeof value === 'number') {
			// Paste Raw Value parses JSON, so a pasted number arrives as a number and stays one.
			mode.value = 'value';
			text.value = value;
		} else {
			// Only a clear that arrives while a flow secret is shown forgets its name, so Value and back keeps it.
			if (mode.value === 'flowSecret') name.value = '';
			mode.value = 'value';
			text.value = null;
		}
	},
	{ immediate: true }
);

/** Formats the typed name before VInput reads it, keeping the length so the selection can stay where it was. */
function formatInput(event: Event) {
	const input = event.target;
	if (!isFlowSecret.value || !(input instanceof HTMLInputElement)) return;

	const formatted = input.value.replace(/[a-z]/g, (letter) => letter.toUpperCase()).replace(/[ -]/g, '_');
	if (formatted === input.value) return;

	const { selectionStart, selectionEnd } = input;
	input.value = formatted;
	input.setSelectionRange(selectionStart, selectionEnd);
}

function setText(next: string | number | null) {
	text.value = next;
	emit('input', next);
}

// An unfinished or invalid name is still emitted as a reference, so the step drawer can refuse to save it.
function setName(next: string | null) {
	name.value = next ?? '';
	emit('input', { [FLOW_SECRET_MARKER]: name.value });
}

function setMode(next: Mode) {
	if (mode.value === next) return;

	mode.value = next;

	if (next === 'value') setText(text.value);
	else setName(name.value);
}

function fillSuggestion() {
	if (suggestion.value !== null) setName(suggestion.value);
}
</script>

<style lang="scss" scoped>
.flow-secret {
	--v-input-font-family: var(--family-monospace);
}

.source-row {
	display: flex;
	gap: 8px;
	align-items: center;
	justify-content: space-between;
	margin-top: 8px;
}

.actions {
	display: flex;
	gap: 4px;
}

.suggest,
.copy {
	--v-icon-color: var(--foreground-subdued);

	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 32px;
	height: 32px;
	border-radius: var(--border-radius);

	&:hover:not(:disabled) {
		--v-icon-color: var(--foreground-normal);
	}

	&:focus-visible {
		outline: var(--border-width) solid var(--primary);
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
}

.invalid {
	display: block;
	margin-top: 4px;
	color: var(--danger);
}
</style>
