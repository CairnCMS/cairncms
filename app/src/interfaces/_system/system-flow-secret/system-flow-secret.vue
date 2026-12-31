<template>
	<div class="system-flow-secret">
		<v-input
			:model-value="isFlowSecret ? name : text"
			:placeholder="isFlowSecret ? t('interfaces.system-flow-secret.name_placeholder') : placeholder"
			:disabled="disabled"
			:class="{ 'flow-secret': isFlowSecret }"
			@update:model-value="isFlowSecret ? setName($event) : setText($event)"
		>
			<template #append>
				<v-icon
					v-if="isFlowSecret"
					v-tooltip="t('interfaces.system-flow-secret.suggest')"
					class="suggest"
					name="playlist_add"
					:clickable="!disabled && suggestion !== null"
					:disabled="disabled || suggestion === null"
					@click="fillSuggestion"
				/>

				<v-menu placement="bottom-end" show-arrow :disabled="disabled">
					<template #activator="{ toggle }">
						<v-icon
							v-tooltip="t('interfaces.system-flow-secret.source')"
							class="source"
							:name="isFlowSecret ? 'key' : 'text_fields'"
							clickable
							:disabled="disabled"
							@click="toggle"
						/>
					</template>

					<v-list>
						<v-list-item class="use-value" clickable :active="!isFlowSecret" @click="setMode('value')">
							<v-list-item-content>{{ t('value') }}</v-list-item-content>
						</v-list-item>
						<v-list-item class="use-flow-secret" clickable :active="isFlowSecret" @click="setMode('flowSecret')">
							<v-list-item-content>{{ t('interfaces.system-flow-secret.flow_secret') }}</v-list-item-content>
						</v-list-item>
					</v-list>
				</v-menu>
			</template>
		</v-input>

		<template v-if="isFlowSecret">
			<small v-if="name && !isValidName" class="invalid">{{ t('interfaces.system-flow-secret.invalid_name') }}</small>

			<div v-else-if="isValidName" class="variable">
				<i18n-t keypath="interfaces.system-flow-secret.set_variable" scope="global" tag="span">
					<template #variable>
						<code>{{ variableName }}</code>
					</template>
				</i18n-t>

				<v-icon
					v-if="isCopySupported"
					v-tooltip="t('copy')"
					class="copy"
					name="content_copy"
					small
					clickable
					@click="copyToClipboard(variableName)"
				/>
			</div>
		</template>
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

const mode = ref<'value' | 'flowSecret'>('value');
const text = ref<string | null>(null);
const name = ref('');

const isFlowSecret = computed(() => mode.value === 'flowSecret');
const isValidName = computed(() => isFlowSecretName(name.value));
const variableName = computed(() => getFlowSecretVariableName(name.value));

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
		} else if (typeof value === 'string') {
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

function setText(next: string | null) {
	text.value = next;
	emit('input', next);
}

// An unfinished or invalid name is still emitted as a reference, so the step drawer can refuse to save it.
function setName(next: string | null) {
	name.value = next ?? '';
	emit('input', { [FLOW_SECRET_MARKER]: name.value });
}

function setMode(next: 'value' | 'flowSecret') {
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

.suggest,
.source {
	margin-left: 4px;
}

.invalid {
	display: block;
	margin-top: 4px;
	color: var(--danger);
}

.variable {
	display: flex;
	gap: 4px;
	align-items: center;
	margin-top: 4px;
	color: var(--foreground-subdued);
	font-size: 14px;

	code {
		font-family: var(--family-monospace);
	}
}
</style>
