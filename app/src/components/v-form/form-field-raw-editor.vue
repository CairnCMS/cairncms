<template>
	<v-dialog :model-value="showModal" persistent @esc="$emit('cancel')">
		<v-card>
			<v-card-title>{{ disabled ? t('view_raw_value') : t('edit_raw_value') }}</v-card-title>
			<v-card-text>
				<interface-input-code
					v-if="type === 'object'"
					:value="internalValue"
					:disabled="disabled"
					:line-number="false"
					:alt-options="{ gutters: false }"
					:placeholder="t('enter_raw_value')"
					language="json"
					@input="internalValue = $event"
				/>
				<interface-system-raw-editor
					v-else
					:value="internalValue"
					:type="type === 'string' ? 'text' : type"
					:disabled="disabled"
					language="plaintext"
					:placeholder="t('enter_raw_value')"
					@input="internalValue = $event"
				/>
			</v-card-text>
			<v-card-actions>
				<v-button secondary @click="$emit('cancel')">{{ t('cancel') }}</v-button>
				<v-button @click.prevent="setRawValue">{{ t('done') }}</v-button>
			</v-card-actions>
		</v-card>
	</v-dialog>
</template>

<script setup lang="ts">
import { getJSType } from '@/utils/get-js-type';
import { getStringifiedValue } from '@/utils/get-stringified-value';
import { keepFlowSecretReference } from '@/utils/keep-flow-secret-reference';
import { isValidJSON, parseJSON } from '@cairncms/utils';
import { computed, inject, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { FormField } from './types';

interface Props {
	field: FormField;
	showModal?: boolean;
	disabled?: boolean;
	currentValue?: unknown;
}

const props = withDefaults(defineProps<Props>(), {
	showModal: false,
	disabled: false,
	currentValue: undefined,
});

const emit = defineEmits(['cancel', 'setRawValue']);

const { t } = useI18n();
const rawEditorEnabled = inject('rawEditorEnabled', ref(false));
const internalValue = ref<string | null>();
let openedText: string | undefined;

const type = computed(() => {
	return getJSType(props.field);
});

const isJSONLike = computed(() => {
	const fieldType = props.field.type;
	return fieldType === 'json' || fieldType === 'csv' || fieldType?.startsWith('geometry') === true;
});

const isRelational = computed(
	() =>
		props.field.meta?.special?.find((special) =>
			['file', 'files', 'm2o', 'o2m', 'm2m', 'm2a', 'translations'].includes(special)
		) !== undefined
);

watch(
	() => props.showModal,
	(isActive) => {
		if (!isActive) return;

		openedText = displayText(props.currentValue);
		internalValue.value = openedText;
	}
);

function displayText(value: unknown): string {
	if (type.value === 'object' && typeof value === 'string') return JSON.stringify(value);
	return getStringifiedValue(value, type.value === 'object');
}

function setObjectValue(text: string) {
	if (text === '') {
		if (isJSONLike.value && !isRelational.value) emit('setRawValue', null);
		return;
	}

	if (isValidJSON(text)) {
		emit('setRawValue', parseJSON(text));
	} else if (rawEditorEnabled.value) {
		emit('setRawValue', text);
	}
}

const setRawValue = () => {
	if ((internalValue.value ?? '') === openedText) {
		emit('cancel');
		return;
	}

	switch (type.value) {
		case 'string':
			emit(
				'setRawValue',
				internalValue.value ? keepFlowSecretReference(props.currentValue, internalValue.value) : internalValue.value
			);

			break;
		case 'number':
			emit('setRawValue', Number(internalValue.value));
			break;
		case 'boolean':
			emit('setRawValue', internalValue.value === 'true');
			break;
		case 'object':
			setObjectValue(internalValue.value ?? '');
			break;
		default:
			emit('setRawValue', internalValue.value);
			break;
	}
};
</script>

<style lang="scss" scoped>
.v-card-text {
	.input-code {
		:deep(.CodeMirror),
		:deep(.CodeMirror-scroll) {
			max-height: var(--input-height-tall);
		}
	}
}
</style>
