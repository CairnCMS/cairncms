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
				<v-menu placement="bottom-end" show-arrow :disabled="disabled">
					<template #activator="{ toggle, active }">
						<button
							v-tooltip="t('source')"
							type="button"
							class="source"
							:disabled="disabled"
							:aria-expanded="active"
							@click="toggle"
						>
							{{ isFlowSecret ? t('interfaces.system-flow-secret.flow_secret') : t('value') }}
							<v-icon name="expand_more" :class="{ active }" />
						</button>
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
			<button type="button" class="suggest" :disabled="disabled || suggestion === null" @click="fillSuggestion">
				<v-icon name="playlist_add" small />
				{{ t('interfaces.system-flow-secret.suggest') }}
			</button>

			<small v-if="name && !isValidName" class="invalid">{{ t('interfaces.system-flow-secret.invalid_name') }}</small>

			<div v-else-if="isValidName" class="environment-variable">
				<div class="variable-name">
					<span>{{ t('interfaces.system-flow-secret.environment_variable') }}</span>
					<!-- Wrapping each part in a span prevents template whitespace from inserting spaces into the variable name. -->
					<code>
						<template v-for="(part, index) of variableParts" :key="index">
							<span>{{ part }}</span>
							<wbr v-if="index < variableParts.length - 1" />
						</template>
					</code>
				</div>

				<button
					v-if="isCopySupported"
					v-tooltip="t('copy')"
					type="button"
					class="copy"
					:aria-label="t('copy')"
					@click="copyToClipboard(variableName)"
				>
					<v-icon name="content_copy" small />
				</button>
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
const variableParts = computed(() => variableName.value.split(/(?<=_)/));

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

.source,
.suggest {
	display: inline-flex;
	gap: 4px;
	align-items: center;
	color: var(--foreground-subdued);
	font-family: var(--family-sans-serif);

	&:hover:not(:disabled) {
		--v-icon-color: var(--primary);

		color: var(--primary);
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
}

.source {
	padding-inline-start: 12px;
	white-space: nowrap;
	border-inline-start: var(--border-width) solid var(--border-normal);
}

.suggest {
	margin-top: 6px;
	font-size: 14px;
}

.invalid {
	display: block;
	margin-top: 4px;
	color: var(--danger);
}

.environment-variable {
	display: flex;
	gap: 8px;
	align-items: center;
	margin-top: 8px;
	color: var(--foreground-subdued);
	font-size: 14px;

	.variable-name {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	code {
		display: block;
		font-family: var(--family-monospace);
	}

	.copy {
		flex-shrink: 0;
		padding: 4px;
	}
}
</style>
