<template>
	<v-drawer
		:model-value="isOpen"
		:title="t(operationId === '+' ? 'create_operation' : 'edit_operation')"
		:subtitle="flow.name"
		icon="offline_bolt"
		persistent
		@cancel="$emit('cancel')"
	>
		<template #actions>
			<v-button v-tooltip.bottom="t('done')" icon rounded :disabled="saveDisabled" @click="saveOperation">
				<v-icon name="check" />
			</v-button>
		</template>

		<div class="content">
			<div class="grid">
				<div class="field half">
					<div class="type-label">
						{{ t('name') }}
					</div>
					<v-input v-model="operationName" autofocus :placeholder="generatedName">
						<template #append>
							<v-icon name="title" />
						</template>
					</v-input>
				</div>
				<div class="field half">
					<div class="type-label">
						{{ t('key') }}
					</div>
					<v-input v-model="operationKey" db-safe :placeholder="generatedKey">
						<template #append>
							<v-icon name="vpn_key" />
						</template>
					</v-input>
					<small v-if="!isOperationKeyUnique" class="error selectable">{{ t('operation_key_unique_error') }}</small>
				</div>
			</div>

			<v-divider />

			<v-fancy-select v-model="operationType" class="select" :items="displayOperations" />

			<v-notice v-if="operationType && !selectedOperation" class="not-found" type="danger">
				{{ t('operation_not_found', { operation: operationType }) }}
				<div class="spacer" />
				<button @click="operationType = null">{{ t('reset_interface') }}</button>
			</v-notice>

			<v-notice v-if="malformedFlowSecretMessage" class="flow-secret-notice" type="danger">
				{{ malformedFlowSecretMessage }}
			</v-notice>

			<extension-options
				v-if="operationType && selectedOperation && operationOptions"
				v-model="options"
				:extension="operationType"
				:options="operationOptions"
				raw-editor-enabled
				type="operation"
			></extension-options>
			<component
				:is="`operation-options-${operationType}`"
				v-else-if="operationType && selectedOperation"
				:options="operation"
			/>
		</div>
	</v-drawer>
</template>

<script setup lang="ts">
import { useDialogRoute } from '@/composables/use-dialog-route';
import { flowSecretNamingKey, toFlowSecretNaming } from '@/interfaces/_system/system-flow-secret/context';
import ExtensionOptions from '@/modules/settings/routes/data-model/field-detail/shared/extension-options.vue';
import { translate } from '@/utils/translate-object-values';
import { CORE_OPERATIONS, readStoredFlowSecrets } from '@cairncms/constants';
import { FlowRaw } from '@cairncms/types';
import slugify from '@sindresorhus/slugify';
import { computed, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useExtensions } from '@/extensions';
import { useExtension } from '@/composables/use-extension';
import { customAlphabet } from 'nanoid/non-secure';

const generateSuffix = customAlphabet('abcdefghijklmnopqrstuvwxyz1234567890', 5);

const props = withDefaults(
	defineProps<{
		primaryKey: string;
		operationId: string;
		operation?: Record<string, any>;
		existingOperationKeys?: string[];
		flow: FlowRaw;
	}>(),
	{
		operation: undefined,
		existingOperationKeys: undefined,
	}
);

const emit = defineEmits(['save', 'cancel']);

const isOpen = useDialogRoute();
const { t } = useI18n();

const options = ref<Record<string, any>>(props.operation?.options ?? {});
const operationType = ref<string | null>(props.operation?.type ?? null);
const operationKey = ref<string | null>(props.operation?.key ?? null);
const operationName = ref<string | null>(props.operation?.name ?? null);

const saving = ref(false);

const isOperationKeyUnique = computed(
	() =>
		saving.value ||
		operationKey.value === null ||
		!(props.operation?.key !== operationKey.value && props.existingOperationKeys?.includes(operationKey.value))
);

// Checks the options themselves, so a closed header row or the raw editor can't save a malformed reference.
const malformedFlowSecretPath = computed(() => {
	const metadata = CORE_OPERATIONS.find(({ id }) => id === operationType.value);
	const stored = readStoredFlowSecrets(metadata, options.value);
	return 'malformedAt' in stored ? stored.malformedAt : null;
});

const saveDisabled = computed(() => {
	return !operationType.value || !isOperationKeyUnique.value || malformedFlowSecretPath.value !== null;
});

watch(
	() => props.operation,
	(operation) => {
		if (!operation) return;

		options.value = operation.options;
		operationType.value = operation.type;
		operationKey.value = operation.key;
		operationName.value = operation.name;
	},
	{ immediate: true, deep: true }
);

watch(operationType, () => {
	options.value = {};
});

watch(
	operationName,
	(newName, oldName) => {
		if (
			newName === null ||
			operationKey.value ===
				slugify(oldName ?? '', {
					separator: '_',
				})
		)
			operationKey.value = slugify(newName ?? '', {
				separator: '_',
			});
	},
	{ immediate: true }
);

const selectedOperation = useExtension('operation', operationType);

const generatedName = computed(() => (selectedOperation.value ? selectedOperation.value?.name : t('operation_name')));

provide(
	flowSecretNamingKey,
	computed(() => toFlowSecretNaming(props.flow.name, operationName.value, generatedName.value))
);

const generatedKey = computed(() =>
	selectedOperation.value
		? slugify(selectedOperation.value?.id + '_' + generateSuffix(), { separator: '_' })
		: t('operation_key')
);

const { operations } = useExtensions();

const displayOperations = computed(() => {
	return operations.value.map((operation) => ({
		value: operation.id,
		icon: operation.icon,
		text: operation.name,
		description: operation.description,
	}));
});

const operationOptions = computed(() => {
	if (typeof selectedOperation.value?.options === 'function') {
		return translate(selectedOperation.value.options(options.value));
	} else if (typeof selectedOperation.value?.options === 'object') {
		return selectedOperation.value.options;
	}

	return undefined;
});

const malformedFlowSecretMessage = computed(() => {
	const path = malformedFlowSecretPath.value;
	if (path === null) return null;

	const [field, row] = path;

	const fields = Array.isArray(operationOptions.value)
		? (operationOptions.value as { field?: string; name?: string }[])
		: [];

	const fieldName = fields.find((option) => option.field === field)?.name ?? String(field);

	return typeof row === 'number'
		? t('operation_flow_secret_invalid_row', { field: fieldName, row: row + 1 })
		: t('operation_flow_secret_invalid', { field: fieldName });
});

function saveOperation() {
	saving.value = true;

	emit('save', {
		flow: props.primaryKey,
		name: operationName.value || generatedName.value,
		key: operationKey.value || generatedKey.value,
		type: operationType.value,
		options: options.value,
	});
}
</script>

<style lang="scss" scoped>
@import '@/styles/mixins/form-grid';

.content {
	padding: var(--content-padding);
	padding-top: 0;
	padding-bottom: var(--content-padding-bottom);

	.grid {
		@include form-grid;
	}
}

.v-divider {
	margin: 3.25rem 0;
}
.type-label {
	margin-bottom: 0.5rem;
}

.type-title,
.select {
	margin-bottom: 2rem;
}

.not-found {
	.spacer {
		flex-grow: 1;
	}

	button {
		text-decoration: underline;
	}
}

.v-notice {
	margin-bottom: 2.25rem;
}

.required {
	--v-icon-color: var(--primary);

	margin-top: -0.75rem;
	margin-left: -0.25rem;
}

.error {
	display: block;
	margin-top: 0.25rem;
	color: var(--danger);
	font-style: italic;
}
</style>
