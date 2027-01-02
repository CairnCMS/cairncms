<template>
	<private-view :title="t('insights')">
		<template #title-outer:prepend>
			<v-button class="header-icon" rounded disabled icon secondary>
				<v-icon name="insights" />
			</v-button>
		</template>

		<template #navigation>
			<insights-navigation @create="createDialogActive = true" />
		</template>

		<template #actions>
			<v-input
				v-if="insightsStore.dashboards.length > 0"
				v-model="search"
				class="search"
				:autofocus="insightsStore.dashboards.length > 25"
				type="search"
				:placeholder="t('search_dashboard')"
				:full-width="false"
			>
				<template #prepend>
					<v-icon name="search" />
				</template>
				<template #append>
					<v-icon v-if="search" clickable class="clear" name="close" @click.stop="search = null" />
				</template>
			</v-input>

			<v-button
				v-if="selection.length > 0"
				v-tooltip.bottom="exportAllowed ? t('export_dashboard') : t('not_allowed')"
				class="action-export"
				:disabled="!exportAllowed"
				:loading="exporting"
				rounded
				icon
				secondary
				@click="exportSelected(selection)"
			>
				<v-icon name="download" />
			</v-button>

			<v-dialog v-if="selection.length > 0" v-model="confirmBatchDelete" @esc="confirmBatchDelete = false">
				<template #activator="{ on }">
					<v-button
						v-tooltip.bottom="deleteAllowed ? t('delete_label') : t('not_allowed')"
						class="action-delete"
						:disabled="!deleteAllowed"
						rounded
						icon
						secondary
						@click="on"
					>
						<v-icon name="delete" />
					</v-button>
				</template>

				<v-card>
					<v-card-title>{{ t('batch_delete_confirm', selection.length) }}</v-card-title>

					<v-card-actions>
						<v-button secondary @click="confirmBatchDelete = false">
							{{ t('cancel') }}
						</v-button>
						<v-button danger :loading="batchDeleting" @click="batchDelete">
							{{ t('delete_label') }}
						</v-button>
					</v-card-actions>
				</v-card>
			</v-dialog>

			<dashboard-dialog v-model="createDialogActive">
				<template #activator="{ on }">
					<v-button
						v-tooltip.bottom="createAllowed ? t('create_dashboard') : t('not_allowed')"
						rounded
						icon
						:disabled="createAllowed === false"
						@click="on"
					>
						<v-icon name="add" />
					</v-button>
				</template>
			</dashboard-dialog>
		</template>

		<template #sidebar>
			<sidebar-detail icon="info" :title="t('information')" close>
				<div v-md="t('page_help_insights_overview')" class="page-description" />
			</sidebar-detail>

			<sidebar-detail v-if="importAllowed" icon="publish" :title="t('label_import')">
				<basic-import-sidebar-detail collection="directus_dashboards" @refresh="insightsStore.hydrate()" />
			</sidebar-detail>
		</template>

		<v-table
			v-if="dashboards.length > 0"
			v-model:headers="tableHeaders"
			v-model="selection"
			:items="dashboards"
			:sort="internalSort"
			show-resize
			fixed-header
			selection-use-keys
			item-key="id"
			show-select="multiple"
			@click:row="navigateToDashboard"
			@update:sort="updateSort($event)"
		>
			<template #[`item.icon`]="{ item }">
				<v-icon class="icon" :name="item.icon" :color="item.color" />
			</template>

			<template #item-append="{ item }">
				<v-menu placement="left-start" show-arrow :close-on-content-click="false">
					<template #activator="{ toggle }">
						<v-icon name="more_vert" class="ctx-toggle" @click="toggle" />
					</template>

					<template #default="{ deactivate }">
						<v-list>
							<v-list-item
								class="warning"
								:disabled="!updateAllowed"
								clickable
								@click="
									editDashboard = item;
									deactivate();
								"
							>
								<v-list-item-icon>
									<v-icon name="edit" />
								</v-list-item-icon>
								<v-list-item-content>
									{{ t('edit_dashboard') }}
								</v-list-item-content>
							</v-list-item>

							<v-list-item
								class="duplicate"
								:disabled="!createAllowed || duplicating !== null"
								clickable
								@click="duplicateDashboard(item, deactivate)"
							>
								<v-list-item-icon>
									<v-progress-circular v-if="duplicating === item.id" indeterminate small />
									<v-icon v-else name="content_copy" />
								</v-list-item-icon>
								<v-list-item-content>
									{{ t('duplicate_dashboard') }}
								</v-list-item-content>
							</v-list-item>

							<v-list-item
								class="export"
								:disabled="!exportAllowed"
								clickable
								@click="exportSelected([item.id], deactivate)"
							>
								<v-list-item-icon>
									<v-icon name="download" />
								</v-list-item-icon>
								<v-list-item-content>
									{{ t('export_dashboard') }}
								</v-list-item-content>
							</v-list-item>

							<v-list-item
								class="danger"
								:disabled="!deleteAllowed"
								clickable
								@click="
									confirmDelete = item.id;
									deactivate();
								"
							>
								<v-list-item-icon>
									<v-icon name="delete" />
								</v-list-item-icon>
								<v-list-item-content>
									{{ t('delete_dashboard') }}
								</v-list-item-content>
							</v-list-item>
						</v-list>
					</template>
				</v-menu>
			</template>
		</v-table>

		<v-info v-else-if="insightsStore.dashboards.length === 0" icon="dashboard" :title="t('no_dashboards')" center>
			{{ t('no_dashboards_copy') }}

			<template v-if="createAllowed" #append>
				<v-button @click="createDialogActive = true">{{ t('create_dashboard') }}</v-button>
			</template>
		</v-info>

		<v-info v-else icon="search" :title="t('no_results')" center>
			{{ t('no_results_copy') }}
		</v-info>

		<v-dialog :model-value="!!confirmDelete" @esc="confirmDelete = null">
			<v-card>
				<v-card-title>{{ t('dashboard_delete_confirm') }}</v-card-title>

				<v-card-actions>
					<v-button secondary @click="confirmDelete = null">
						{{ t('cancel') }}
					</v-button>
					<v-button danger :loading="deletingDashboard" @click="deleteDashboard">
						{{ t('delete_label') }}
					</v-button>
				</v-card-actions>
			</v-card>
		</v-dialog>

		<dashboard-dialog
			:model-value="!!editDashboard"
			:dashboard="editDashboard"
			@update:model-value="editDashboard = null"
		/>
	</private-view>
</template>

<script setup lang="ts">
import api, { type RequestError } from '@/api';
import { Header, Sort } from '@/components/v-table/types';
import { useImportAllowed } from '@/composables/use-import-allowed';
import { router } from '@/router';
import { useFieldsStore } from '@/stores/fields';
import { useInsightsStore } from '@/stores/insights';
import { usePermissionsStore } from '@/stores/permissions';
import { useUserStore } from '@/stores/user';
import { Dashboard } from '@/types/insights';
import { SnackbarRaw } from '@/types/notifications';
import { exportDashboards } from '@/utils/export-dashboards';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import BasicImportSidebarDetail from '@/views/private/components/basic-import-sidebar-detail.vue';
import type { AxiosResponse } from 'axios';
import { isPlainObject, sortBy } from 'lodash';
import { computed, ref, Ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import DashboardDialog from '../components/dashboard-dialog.vue';
import InsightsNavigation from '../components/navigation.vue';

const { t } = useI18n();

const insightsStore = useInsightsStore();
const permissionsStore = usePermissionsStore();
const userStore = useUserStore();
const fieldsStore = useFieldsStore();

const confirmDelete = ref<string | null>(null);
const deletingDashboard = ref(false);
const editDashboard = ref<Dashboard | null>(null);

const createDialogActive = ref(false);

const selection = ref<string[]>([]);
const search = ref<string | null>(null);

const createAllowed = computed<boolean>(() => {
	return permissionsStore.hasPermission('directus_dashboards', 'create');
});

const updateAllowed = computed<boolean>(() => {
	return permissionsStore.hasPermission('directus_dashboards', 'update');
});

const deleteAllowed = computed<boolean>(() => {
	return permissionsStore.hasPermission('directus_dashboards', 'delete');
});

const exportAllowed = computed<boolean>(() => {
	return (
		permissionsStore.hasPermission('directus_dashboards', 'read') &&
		permissionsStore.hasPermission('directus_panels', 'read')
	);
});

const importAllowed = useImportAllowed(ref('directus_dashboards'));

const nameWritable = computed<boolean>(() => {
	if (userStore.isAdmin) return true;
	const fields = permissionsStore.getPermissionsForUser('directus_dashboards', 'create')?.fields ?? [];
	return fields.includes('*') || fields.includes('name');
});

/**
 * Names the copy only when the role can write the name and the whole translated name fits the column. Otherwise the
 * server keeps the source name or the role's preset.
 */
function copyNameBody(dashboard: Dashboard): { name?: string } {
	if (!nameWritable.value || typeof dashboard.name !== 'string') return {};

	const name = t('dashboard_copy_name', { name: dashboard.name });
	const maxLength = fieldsStore.getField('directus_dashboards', 'name')?.schema?.max_length;

	return typeof maxLength === 'number' && Array.from(name).length > maxLength ? {} : { name };
}

const tableHeaders = ref<Header[]>([
	{
		text: '',
		value: 'icon',
		width: 42,
		sortable: false,
		align: 'left',
		description: null,
	},
	{
		text: t('name'),
		value: 'name',
		width: 240,
		sortable: true,
		align: 'left',
		description: null,
	},
	{
		text: t('note'),
		value: 'note',
		width: 360,
		sortable: false,
		align: 'left',
		description: null,
	},
]);

const internalSort: Ref<Sort> = ref({ by: 'name', desc: false });

function updateSort(sort: Sort | null) {
	internalSort.value = sort ?? { by: 'name', desc: false };
}

const dashboards = computed(() => {
	const query = search.value?.toLowerCase();

	const found = query
		? insightsStore.dashboards.filter((dashboard) => (dashboard.name ?? '').toLowerCase().includes(query))
		: insightsStore.dashboards;

	const sorted = sortBy(found, [internalSort.value.by]);
	return internalSort.value.desc ? sorted.reverse() : sorted;
});

watch(dashboards, (shown) => {
	const ids = new Set(shown.map((dashboard) => dashboard.id));
	const kept = selection.value.filter((id) => ids.has(id));

	if (kept.length !== selection.value.length) selection.value = kept;
});

function navigateToDashboard({ item: dashboard }: { item: Dashboard }) {
	router.push(`/insights/${dashboard.id}`);
}

const duplicating = ref<string | null>(null);

type DuplicateOutcome = { notice: SnackbarRaw } | { refusal: RequestError };

/**
 * Never sends the copy again. A response that doesn't prove the outcome leaves the user to check before retrying.
 */
async function duplicateDashboard(dashboard: Dashboard, close: () => void) {
	duplicating.value = dashboard.id;

	try {
		const outcome = await api
			.post(`/dashboards/${dashboard.id}/duplicate`, copyNameBody(dashboard))
			.then(copiedOutcome, failedOutcome);

		if ('refusal' in outcome) {
			unexpectedError(outcome.refusal);
			return;
		}

		notify(outcome.notice);
		await insightsStore.hydrate();
	} finally {
		duplicating.value = null;
		close();
	}
}

function copiedOutcome(response: AxiosResponse): DuplicateOutcome {
	if (response.status === 204 || (response.status === 200 && isPlainObject(response.data?.data))) {
		return { notice: { title: t('item_create_success', 1) } };
	}

	return unknownOutcome();
}

function failedOutcome(error: any): DuplicateOutcome {
	const failure = error?.response?.data?.errors?.[0];
	const status = error?.response?.status;

	if (failure?.extensions?.code === 'DASHBOARD_DUPLICATE_POST_COMMIT_FAILED') {
		const guidance: Record<string, string> = {
			cache: t('duplicate_dashboard_saved_cache'),
			read: t('duplicate_dashboard_saved_read'),
		};

		return {
			notice: {
				title: t('errors.DASHBOARD_DUPLICATE_POST_COMMIT_FAILED'),
				text: guidance[failure.extensions.phase],
				type: 'warning',
				dialog: true,
			},
		};
	}

	if (failure && typeof status === 'number' && status >= 400 && status < 500) return { refusal: error };

	return unknownOutcome();
}

function unknownOutcome(): DuplicateOutcome {
	return {
		notice: {
			title: t('unexpected_error'),
			text: t('duplicate_dashboard_unknown_copy'),
			type: 'warning',
			dialog: true,
		},
	};
}

const exporting = ref(false);

async function exportSelected(ids: string[], close?: () => void) {
	exporting.value = true;

	try {
		await exportDashboards(ids);
	} catch (error) {
		unexpectedError(error);
	} finally {
		exporting.value = false;
		close?.();
	}
}

async function deleteDashboard() {
	if (!confirmDelete.value) return;

	deletingDashboard.value = true;

	try {
		await api.delete(`/dashboards/${confirmDelete.value}`);
		await insightsStore.hydrate();
		confirmDelete.value = null;
	} catch (err) {
		unexpectedError(err);
	} finally {
		deletingDashboard.value = false;
	}
}

const confirmBatchDelete = ref(false);
const batchDeleting = ref(false);

async function batchDelete() {
	batchDeleting.value = true;

	try {
		await api.delete('/dashboards', { data: selection.value });
		selection.value = [];
		await insightsStore.hydrate();
	} catch (error) {
		unexpectedError(error);
	} finally {
		confirmBatchDelete.value = false;
		batchDeleting.value = false;
	}
}
</script>

<style lang="scss" scoped>
.v-input.search {
	--border-radius: calc(var(--v-button-height) / 2);

	width: 12.5rem;
	height: var(--v-button-height);
	margin-left: auto;

	@media (min-width: 600px) {
		width: 18.75rem;
	}
}

.action-delete {
	--v-button-background-color-hover: var(--danger) !important;
	--v-button-color-hover: var(--white) !important;
}

.v-table {
	padding: var(--content-padding);
	padding-top: 0;
}

.ctx-toggle {
	--v-icon-color: var(--foreground-subdued);
	--v-icon-color-hover: var(--foreground-normal);
}

.v-list-item.danger {
	--v-list-item-color: var(--danger);
	--v-list-item-color-hover: var(--danger);
	--v-list-item-icon-color: var(--danger);
}

.header-icon {
	--v-button-color-disabled: var(--foreground-normal);
}
</style>
