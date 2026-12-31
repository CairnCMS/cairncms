<template>
	<sidebar-detail icon="import_export" :title="t('import_export')">
		<div class="fields">
			<template v-if="importAllowed">
				<basic-import-sidebar-detail class="full" :collection="collection" @refresh="emit('refresh')" />

				<v-divider />
			</template>

			<div class="field full">
				<v-button small full-width @click="openExportDialog">
					{{ t('export_items') }}
				</v-button>

				<button
					v-tooltip.bottom="t('presentation_text_values_cannot_be_reimported')"
					class="download-local"
					@click="$emit('download')"
				>
					{{ t('download_page_as_csv') }}
				</button>
			</div>
		</div>

		<v-drawer
			v-model="exportDialogActive"
			:title="t('export_items')"
			icon="import_export"
			persistent
			@esc="exportDialogActive = false"
			@cancel="exportDialogActive = false"
		>
			<template #actions>
				<v-button
					v-tooltip.bottom="location === 'download' ? t('download_file') : t('start_export')"
					rounded
					icon
					:loading="exporting"
					@click="startExport"
				>
					<v-icon :name="location === 'download' ? 'download' : 'start'" />
				</v-button>
			</template>
			<div class="export-fields">
				<div class="field half-left">
					<p class="type-label">{{ t('format') }}</p>
					<v-select
						v-model="format"
						:items="[
							{
								text: t('csv'),
								value: 'csv',
							},
							{
								text: t('json'),
								value: 'json',
							},
							{
								text: t('xml'),
								value: 'xml',
							},
							{
								text: t('yaml'),
								value: 'yaml',
							},
						]"
					/>
				</div>

				<div class="field half-right">
					<p class="type-label">{{ t('limit') }}</p>
					<v-input v-model="exportSettings.limit" type="number" :min="-1" :step="1" :placeholder="t('unlimited')" />
				</div>

				<div class="field half-left">
					<p class="type-label">{{ t('export_location') }}</p>
					<v-select
						v-model="location"
						:disabled="lockedToFiles !== null"
						:items="[
							{ value: 'download', text: t('download_file') },
							{ value: 'files', text: t('file_library') },
						]"
					/>
				</div>

				<div class="field half-right">
					<p class="type-label">{{ t('folder') }}</p>
					<folder-picker v-if="location === 'files'" v-model="folder" />
					<v-notice v-else>{{ t('not_available_for_local_downloads') }}</v-notice>
				</div>

				<v-notice class="full" :type="lockedToFiles ? 'warning' : 'normal'">
					<div>
						<p v-if="itemCountLoading">
							{{ t('loading') }}
						</p>

						<p v-else-if="exportCount === 0">
							{{ t('exporting_no_items_to_export') }}
						</p>

						<p v-else-if="itemCountTotal && exportCount >= itemCountTotal">
							{{
								t('exporting_all_items_in_collection', {
									total: itemCountTotal ? n(itemCountTotal) : '??',
									collection: collectionInfo?.name,
								})
							}}
						</p>

						<p v-else-if="itemCountTotal && exportCount < itemCountTotal">
							{{
								t('exporting_limited_items_in_collection', {
									count: n(exportCount),
									total: itemCountTotal ? n(itemCountTotal) : '??',
									collection: collectionInfo?.name,
								})
							}}
						</p>

						<p v-if="lockedToFiles">
							{{ t('exporting_library_hint_forced', { format: t(format) }) }}
						</p>

						<p v-else-if="location === 'files'">
							{{ t('exporting_library_hint', { format: t(format) }) }}
						</p>

						<p v-else>
							{{ t('exporting_download_hint', { format: t(format) }) }}
						</p>
					</div>
				</v-notice>

				<v-divider />

				<div class="field half-left">
					<p class="type-label">{{ t('sort_field') }}</p>
					<interface-system-field
						:value="sortField"
						:collection-name="collection"
						allow-primary-key
						@input="sortField = $event"
					/>
				</div>
				<div class="field half-right">
					<p class="type-label">{{ t('sort_direction') }}</p>
					<v-select
						v-model="sortDirection"
						:items="[
							{ value: 'ASC', text: t('sort_asc') },
							{ value: 'DESC', text: t('sort_desc') },
						]"
					/>
				</div>

				<div class="field full">
					<p class="type-label">{{ t('full_text_search') }}</p>
					<v-input v-model="exportSettings.search" :placeholder="t('search')" />
				</div>
				<div class="field full">
					<p class="type-label">{{ t('filter') }}</p>
					<interface-system-filter
						:value="exportSettings.filter"
						:collection-name="collection"
						@input="exportSettings.filter = $event"
					/>
				</div>
				<div class="field full">
					<p class="type-label">{{ t('field', 2) }}</p>
					<interface-system-fields
						:value="exportSettings.fields"
						:collection-name="collection"
						allow-select-all
						@input="exportSettings.fields = $event"
					/>
				</div>
			</div>
		</v-drawer>
	</sidebar-detail>
</template>

<script lang="ts" setup>
import api from '@/api';
import { useImportAllowed } from '@/composables/use-import-allowed';
import { useServerStore } from '@/stores/server';
import { downloadLocalExport } from '@/utils/download-local-export';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import BasicImportSidebarDetail from '@/views/private/components/basic-import-sidebar-detail.vue';
import FolderPicker from '@/views/private/components/folder-picker.vue';
import { useCollection } from '@cairncms/composables';
import { Filter } from '@cairncms/types';
import { getEndpoint } from '@cairncms/utils';
import { debounce, pick } from 'lodash';
import { computed, reactive, ref, toRefs, watch } from 'vue';
import { useI18n } from 'vue-i18n';

type LayoutQuery = {
	fields?: string[];
	sort?: string;
	limit?: number;
};

const props = defineProps<{
	collection: string;
	layoutQuery?: LayoutQuery;
	filter?: Filter;
	search?: string;
}>();

const emit = defineEmits(['refresh', 'download']);

const { t, n } = useI18n();

const { collection } = toRefs(props);

const importAllowed = useImportAllowed(collection);

const exportDialogActive = ref(false);

const { primaryKeyField, fields, info: collectionInfo } = useCollection(collection);

const { info } = useServerStore();

const queryLimitMax = info.queryLimit === undefined || info.queryLimit.max === -1 ? Infinity : info.queryLimit.max;
const defaultLimit = info.queryLimit !== undefined ? Math.min(25, queryLimitMax) : 25;

const exportSettings = reactive({
	limit: props.layoutQuery?.limit ?? defaultLimit,
	filter: props.filter,
	search: props.search,
	fields: props.layoutQuery?.fields ?? fields.value?.map((field) => field.field),
	sort: `${primaryKeyField.value?.field ?? ''}`,
});

watch(
	fields,
	() => {
		if (props.layoutQuery?.fields) return;
		exportSettings.fields = fields.value?.map((field) => field.field);
	},
	{ immediate: true }
);

watch(
	() => props.layoutQuery,
	() => {
		exportSettings.limit = props.layoutQuery?.limit ?? defaultLimit;

		if (props.layoutQuery?.fields) {
			exportSettings.fields = props.layoutQuery?.fields;
		}

		if (props.layoutQuery?.sort) {
			if (Array.isArray(props.layoutQuery.sort)) {
				exportSettings.sort = props.layoutQuery.sort[0];
			} else {
				exportSettings.sort = props.layoutQuery.sort;
			}
		}
	},
	{ immediate: true }
);

watch(
	[() => props.filter, () => props.search],
	([filter, search]) => {
		exportSettings.filter = filter;
		exportSettings.search = search;
	},
	{ immediate: true }
);

const format = ref('csv');
const location = ref('download');
const folder = ref<string | null>(null);

const lockedToFiles = ref<{ previousLocation: string } | null>(null);

const itemCountTotal = ref<number>();
const itemCount = ref<number>();
const itemCountLoading = ref(false);

const getItemCount = async () => {
	itemCountLoading.value = true;

	try {
		const aggregate = primaryKeyField.value?.field
			? {
					countDistinct: [primaryKeyField.value.field],
			  }
			: {
					count: ['*'],
			  };

		const response = await api.get(getEndpoint(collection.value), {
			params: {
				...pick(exportSettings, ['search', 'filter']),
				aggregate,
			},
		});

		let count;

		if (response.data.data?.[0]?.count) {
			count = Number(response.data.data[0].count);
		}

		if (response.data.data?.[0]?.countDistinct) {
			count = Number(response.data.data[0].countDistinct[primaryKeyField.value!.field]);
		}

		itemCount.value = count;
		return count;
	} finally {
		itemCountLoading.value = false;
	}
};

watch([() => exportSettings.search, () => exportSettings.filter], debounce(getItemCount, 250));

watch(
	() => exportSettings.limit,
	() => {
		if (exportSettings.limit < -1) {
			exportSettings.limit = -1;
		}

		if (
			exportSettings.limit !== null &&
			!Number.isNaN(exportSettings.limit) &&
			!Number.isInteger(exportSettings.limit)
		) {
			exportSettings.limit = Math.round(exportSettings.limit);
		}
	}
);

const exportCount = computed(() => {
	const limit = exportSettings.limit === null || exportSettings.limit === -1 ? Infinity : exportSettings.limit;
	return itemCount.value !== undefined ? Math.min(itemCount.value, limit) : limit;
});

watch(
	exportCount,
	() => {
		const queryLimitThreshold = exportCount.value > queryLimitMax;
		const batchThreshold = exportCount.value >= 2500;

		if (queryLimitThreshold || batchThreshold) {
			lockedToFiles.value = {
				previousLocation: lockedToFiles.value?.previousLocation ?? location.value,
			};

			location.value = 'files';
		} else if (lockedToFiles.value) {
			location.value = lockedToFiles.value.previousLocation;
			lockedToFiles.value = null;
		}
	},
	{ immediate: true }
);

watch(primaryKeyField, (newVal) => {
	exportSettings.sort = newVal?.field ?? '';
});

const sortDirection = computed({
	get() {
		return exportSettings.sort.startsWith('-') ? 'DESC' : 'ASC';
	},
	set(newDirection: 'ASC' | 'DESC') {
		if (newDirection === 'ASC') {
			if (exportSettings.sort.startsWith('-')) {
				exportSettings.sort = exportSettings.sort.substring(1);
			}
		} else {
			if (exportSettings.sort.startsWith('-') === false) {
				exportSettings.sort = `-${exportSettings.sort}`;
			}
		}
	},
});

const sortField = computed({
	get() {
		if (exportSettings.sort.startsWith('-')) return exportSettings.sort.substring(1);
		return exportSettings.sort;
	},
	set(newSortField: string) {
		exportSettings.sort = newSortField;
	},
});

const exporting = ref(false);

async function openExportDialog() {
	itemCountTotal.value = await getItemCount();
	exportDialogActive.value = true;
}

function startExport() {
	if (location.value === 'download') {
		exportDataLocal();
	} else {
		exportDataFiles();
	}
}

async function exportDataLocal() {
	exporting.value = true;

	try {
		await downloadLocalExport(collection.value, format.value, exportSettings, queryLimitMax);
	} catch (err) {
		unexpectedError(err);
	} finally {
		exporting.value = false;
	}
}

async function exportDataFiles() {
	exporting.value = true;

	try {
		await api.post(`/utils/export/${collection.value}`, {
			query: {
				...exportSettings,
				...(exportSettings.sort && exportSettings.sort !== '' && { sort: [exportSettings.sort] }),
			},
			format: format.value,
			file: {
				folder: folder.value,
			},
		});

		exportDialogActive.value = false;

		notify({
			title: t('export_started'),
			text: t('export_started_copy'),
			type: 'success',
			icon: 'file_download',
		});
	} catch (err: any) {
		unexpectedError(err);
	} finally {
		exporting.value = false;
	}
}
</script>

<style lang="scss" scoped>
@import '@/styles/mixins/form-grid';

.fields,
.export-fields {
	@include form-grid;

	.v-divider {
		grid-column: 1 / span 2;
	}
}

.fields {
	--form-vertical-gap: 1.5rem;

	.type-label {
		font-size: 0.875rem;
	}
}

.export-fields {
	--folder-picker-background-color: var(--background-subdued);
	--folder-picker-color: var(--background-normal);

	margin-top: 1.5rem;
	padding: var(--content-padding);
}

.v-checkbox {
	width: 100%;
	margin-top: 0.5rem;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}

:deep(.v-button) .button:disabled {
	--v-button-background-color-disabled: var(--background-normal-alt);
}

.download-local {
	color: var(--foreground-subdued);
	text-align: center;
	display: block;
	width: 100%;
	margin-top: 0.5rem;
	transition: color var(--fast) var(--transition);

	&:hover {
		color: var(--primary);
	}
}
</style>
