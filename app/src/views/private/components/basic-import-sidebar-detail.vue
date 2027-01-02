<template>
	<div v-if="importAllowed" class="fields">
		<div class="field full">
			<div v-if="uploading || importing" class="uploading">
				<div class="type-text">
					<span>{{ importing ? t('import_data_indeterminate') : t('upload_file_indeterminate') }}</span>
					<span v-if="!importing">{{ progress }}%</span>
				</div>
				<v-progress-linear :indeterminate="importing" :value="progress" rounded />
			</div>
			<template v-else>
				<p class="type-label">{{ t('label_import') }}</p>
				<v-input clickable>
					<template #prepend>
						<div class="preview" :class="{ 'has-file': file }">
							<span v-if="fileExtension" class="extension">{{ fileExtension }}</span>
							<v-icon v-else name="folder_open" />
						</div>
					</template>
					<template #input>
						<input
							id="import-file"
							ref="fileInput"
							type="file"
							accept="text/csv, application/json"
							hidden
							@change="onChange"
						/>
						<label v-tooltip="file && file.name" for="import-file" class="import-file-label"></label>
						<span class="import-file-text" :class="{ 'no-file': !file }">
							{{ file ? file.name : t('import_data_input_placeholder') }}
						</span>
					</template>
					<template #append>
						<template v-if="file">
							<v-icon v-tooltip="t('deselect')" class="deselect" name="close" @click.stop="clearFileInput" />
						</template>
						<v-icon v-else name="attach_file" />
					</template>
				</v-input>
			</template>
		</div>

		<div class="field full">
			<v-button small full-width :disabled="!file" :loading="uploading || importing" @click="importData">
				{{ t('import_data_button') }}
			</v-button>
		</div>
	</div>
</template>

<script lang="ts" setup>
import api from '@/api';
import { useImportAllowed } from '@/composables/use-import-allowed';
import { notify } from '@/utils/notify';
import { readableMimeType } from '@/utils/readable-mime-type';
import { unexpectedError } from '@/utils/unexpected-error';
import type { AxiosProgressEvent } from 'axios';
import { computed, ref, toRefs, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
	collection: string;
}>();

const emit = defineEmits(['refresh']);

const { t, te } = useI18n();

const { collection } = toRefs(props);

const importAllowed = useImportAllowed(collection);

const fileInput = ref<HTMLInputElement | null>(null);

const file = ref<File | null>(null);
const { uploading, progress, importing, uploadFile } = useUpload();

const fileExtension = computed(() => {
	if (file.value === null) return null;
	return readableMimeType(file.value.type, true);
});

function onChange(event: Event) {
	const files = (event.target as HTMLInputElement)?.files;

	if (files && files.length > 0) {
		file.value = files.item(0)!;
	}
}

function clearFileInput() {
	if (fileInput.value) fileInput.value.value = '';
	file.value = null;
}

watch(collection, clearFileInput);

function importData() {
	uploadFile(file.value!);
}

function useUpload() {
	const uploading = ref(false);
	const importing = ref(false);
	const progress = ref(0);

	return { uploading, progress, importing, uploadFile };

	async function uploadFile(file: File) {
		uploading.value = true;
		importing.value = false;
		progress.value = 0;

		const formData = new FormData();
		formData.append('file', file);

		try {
			await api.post(`/utils/import/${collection.value}`, formData, {
				onUploadProgress: (progressEvent: AxiosProgressEvent) => {
					const percentCompleted = Math.floor((progressEvent.loaded * 100) / progressEvent.total!);
					progress.value = percentCompleted;
					importing.value = percentCompleted === 100 ? true : false;
				},
			});

			clearFileInput();

			emit('refresh');

			notify({
				title: t('import_data_success', { filename: file.name }),
			});
		} catch (err: any) {
			const code = err?.response?.data?.errors?.[0]?.extensions?.code;

			notify({
				title: te(`errors.${code}`) ? t(`errors.${code}`) : t('import_data_error'),
				type: 'error',
			});

			if (code === 'INTERNAL_SERVER_ERROR') {
				unexpectedError(err);
			}
		} finally {
			uploading.value = false;
			importing.value = false;
			progress.value = 0;
		}
	}
}
</script>

<style lang="scss" scoped>
@import '@/styles/mixins/form-grid';

.fields {
	@include form-grid;

	--form-vertical-gap: 1.5rem;

	.type-label {
		font-size: 0.875rem;
	}
}

.uploading {
	--v-progress-linear-color: var(--white);
	--v-progress-linear-background-color: rgb(255 255 255 / 0.25);

	display: flex;
	flex-direction: column;
	justify-content: center;
	height: var(--input-height);
	padding: var(--input-padding);
	padding-top: 0px;
	padding-bottom: 0px;
	color: var(--white);
	background-color: var(--primary);
	border: var(--border-width) solid var(--primary);
	border-radius: var(--border-radius);

	.type-text {
		display: flex;
		justify-content: space-between;
		margin-bottom: 0.25rem;
		color: var(--white);
	}

	.v-progress-linear {
		margin-bottom: 0.25rem;
	}
}

.preview {
	--v-icon-color: var(--foreground-subdued);

	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: calc(var(--input-height) - 2 * var(--border-width));
	height: calc(var(--input-height) - 2 * var(--border-width));
	margin-left: -0.5rem;
	overflow: hidden;
	background-color: var(--background-normal);
	border-radius: var(--border-radius);

	&.has-file {
		background-color: var(--primary-alt);
	}
}

.extension {
	color: var(--primary);
	font-weight: 600;
	font-size: 0.6875rem;
	text-transform: uppercase;
}

.import-file-label {
	position: absolute;
	top: 0;
	left: 0;
	display: block;
	width: 100%;
	height: 100%;
	cursor: pointer;
	opacity: 0;
	appearance: none;
}

.import-file-text {
	flex-grow: 1;
	overflow: hidden;
	line-height: normal;
	white-space: nowrap;
	text-overflow: ellipsis;

	&.no-file {
		color: var(--foreground-subdued);
	}
}

:deep(.v-button) .button:disabled {
	--v-button-background-color-disabled: var(--background-normal-alt);
}
</style>
