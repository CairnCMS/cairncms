import api from '@/api';
import { usePermissionsStore } from '@/stores/permissions';
import { normalizePanelOptions } from '@/utils/normalize-panel-options';
import { isSendableQuery, queryToGqlString } from '@/utils/query-to-gql-string';
import { unexpectedError } from '@/utils/unexpected-error';
import { Item, Panel, PanelConfig, Query } from '@cairncms/types';
import { toArray, applyOptionsData } from '@cairncms/utils';
import { AxiosResponse } from 'axios';
import { assign, clone, get, isEqual, isObjectLike, isUndefined, omit, omitBy, pull, uniq } from 'lodash';
import { nanoid } from 'nanoid';
import { acceptHMRUpdate, defineStore } from 'pinia';
import { computed, reactive, ref, unref } from 'vue';
import { Dashboard } from '@/types/insights';
import { fetchAll } from '@/utils/fetch-all';
import { pickWritable } from '@/utils/pick-writable';
import escapeStringRegexp from 'escape-string-regexp';
import { useExtensions } from '@/extensions';

export type CreatePanel = Partial<Panel> &
	Pick<Panel, 'id' | 'width' | 'height' | 'position_x' | 'position_y' | 'type' | 'options'>;

const MAX_CACHE_SIZE = 3; // Max number of dashboards to keep in cache at a time

type PanelRequest = { collection: string; query: Query };

/** One started load of a panel's data. Its object identity is the load's identity. */
type PanelLoad = { requests: PanelRequest[]; pending: boolean };

type BatchRequest = PanelRequest & { panel: string; load: PanelLoad; index: number; length: number };

/** Checks that a panel's request names a collection and has a query the batch can send. */
function isSendableRequest(request: unknown): request is PanelRequest {
	if (!isNonArrayObject(request)) return false;

	const { collection, query } = request as Partial<PanelRequest>;

	return (
		typeof collection === 'string' && collection.trim() !== '' && isNonArrayObject(query) && isSendableQuery(query!)
	);
}

/** Accepts any object a panel can build its request from, including class instances, but not an array. */
function isNonArrayObject(value: unknown): value is object {
	return isObjectLike(value) && !Array.isArray(value);
}

export const useInsightsStore = defineStore('insightsStore', () => {
	/** All available dashboards in the platform */
	const dashboards = ref<Dashboard[]>([]);

	/** All available panels */
	const panels = ref<Panel[]>([]);

	/** Panels that are currently loading */
	const loading = ref<string[]>([]);

	/** Panels that errored while fetching data */
	const errors = ref<{ [id: string]: Error }>({});

	/** Cache/store for the panel data */
	const data = ref<{ [panel: string]: Item | Item[] }>({});

	/** Runtime filter values */
	const variables = ref<{ [field: string]: any }>({});

	/** Staged edits  */
	const edits = reactive<{ create: CreatePanel[]; update: Partial<Panel>[]; delete: string[] }>({
		create: [],
		update: [],
		delete: [],
	});

	// Missing entries allow all fields. An explicit null allows none.
	const createWritable = new Map<string, string[] | null>();

	// A response applies to a panel only while it belongs to that panel's current load
	const currentLoads = new Map<string, PanelLoad>();

	const refreshIntervals = {} as { [dashboard: string]: number };

	const saving = ref(false);

	/** Last MAX_CACHE_SIZE dashboards that we've loaded into data. Used to purge caches once too much data is loaded */
	const lastLoaded: string[] = [];

	/** If there's any unsaved staged changes */
	const hasEdits = computed(() => edits.create.length > 0 || edits.update.length > 0 || edits.delete.length > 0);

	/** Raw panels modified to assign the edits */
	const panelsWithEdits = computed(() => {
		return [
			...unref(panels)
				.filter((panel) => edits.delete.includes(panel.id) === false)
				.map((panel) => {
					const updates = edits.update.find((updated) => updated.id === panel.id);

					if (updates) {
						return assign({}, panel, updates);
					}

					return panel;
				}),
			...edits.create,
		];
	});

	const { panels: panelTypes } = useExtensions();

	return {
		dashboards,
		panels: panelsWithEdits,
		loading,
		errors,
		data,
		hasEdits,
		saving,
		edits,
		variables,
		hydrate,
		dehydrate,
		clearCache,
		clearEdits,
		getDashboard,
		getPanelsForDashboard,
		refresh,
		stagePanelCreate,
		stagePanelUpdate,
		stagePanelDuplicate,
		stagePanelDelete,
		saveChanges,
		refreshIntervals,
		getVariable,
		setVariable,
	};

	async function hydrate() {
		const permissionsStore = usePermissionsStore();

		if (
			permissionsStore.hasPermission('directus_dashboards', 'read') &&
			permissionsStore.hasPermission('directus_panels', 'read')
		) {
			try {
				const [dashboardsResponse, panelsResponse] = await Promise.all([
					fetchAll<Dashboard>('/dashboards', {
						params: { fields: ['*'], sort: ['name'] },
					}),
					fetchAll<Panel>('/panels', { params: { fields: ['*'], sort: ['dashboard'] } }),
				]);

				dashboards.value = dashboardsResponse;
				panels.value = panelsResponse;
			} catch {
				dashboards.value = [];
				panels.value = [];
			}
		}

		const variableDefaults: Record<string, any> = {};

		panels.value.forEach((panel) => {
			const panelType = unref(panelTypes).find((panelType) => panelType.id === panel.type);

			if (panelType?.variable === true && panel.options?.field) {
				variableDefaults[panel.options.field] = panel.options?.defaultValue;
			}
		});

		variables.value = assign({}, variableDefaults, variables.value);
	}

	function dehydrate() {
		dashboards.value = [];
		panels.value = [];

		clearCache();
		clearEdits();
	}

	function clearCache() {
		lastLoaded.splice(0);
		currentLoads.clear();
		loading.value = [];
		errors.value = {};
		data.value = {};
	}

	function clearEdits() {
		changeStagedPanels(() => {
			edits.create = [];
			edits.update = [];
			edits.delete = [];
			createWritable.clear();
		});
	}

	/**
	 * Applies a change to the staged panels. A panel whose type it changes returns to its never-loaded state, so
	 * the new type never renders the old type's data. Returns the IDs of those panels.
	 */
	function changeStagedPanels(change: () => void): string[] {
		const typesBefore = new Map(unref(panelsWithEdits).map(({ id, type }) => [id, type]));

		change();

		const changed = unref(panelsWithEdits)
			.filter(({ id, type }) => typesBefore.has(id) && typesBefore.get(id) !== type)
			.map(({ id }) => id);

		for (const id of changed) showWithoutData(id);

		return changed;
	}

	function describeQuery(
		type: string,
		options: Panel['options'] | undefined,
		values: Record<string, any>
	): string | undefined | Error {
		const panelType = unref(panelTypes).find(({ id }) => id === type);

		try {
			return JSON.stringify(buildQuery(panelType, options, values));
		} catch (error) {
			return error instanceof Error ? error : new Error(String(error));
		}
	}

	function buildQuery(
		panelType: PanelConfig | undefined,
		options: Panel['options'] | undefined,
		values: Record<string, any>
	) {
		if (!panelType?.query) return undefined;

		const filled = applyOptionsData(options ?? {}, values, panelType.skipUndefinedKeys);
		return panelType.query(normalizePanelOptions(panelType, filled));
	}

	function getDashboard(id: string) {
		return unref(dashboards).find((dashboard) => dashboard.id === id);
	}

	function getPanelsForDashboard(dashboard: string) {
		return unref(panelsWithEdits).filter((panel) => panel.dashboard === dashboard);
	}

	/** Reloads a dashboard's panels. Set `replacePending` after a write, so no load from before it answers. */
	async function refresh(dashboard: string, { replacePending = false }: { replacePending?: boolean } = {}) {
		// The dashboard counts as the most recent before its load starts, so a slower load elsewhere can't evict it
		pull(lastLoaded, dashboard);
		lastLoaded.push(dashboard);

		while (lastLoaded.length > MAX_CACHE_SIZE) {
			const removed = lastLoaded.shift();

			const removedPanels = unref(panels)
				.filter((panel) => panel.dashboard === removed)
				.map(({ id }) => id);

			data.value = omit(data.value, ...removedPanels);
			forget(...removedPanels);
		}

		await loadPanelData(getPanelsForDashboard(dashboard), { replacePending });
	}

	function emptyRelations() {
		return unref(panels)
			.filter(({ type }) => type === 'relational-variable')
			.filter(({ options }) => get(unref(variables), options.field) == undefined)
			.map(({ options }) => options.field)
			.filter((fieldName) => typeof fieldName === 'string' && fieldName.length > 0);
	}

	function hasEmptyRelation(panel: Pick<Panel, 'options' | 'type'>) {
		const stringOptions = JSON.stringify(panel.options);

		for (const relationVar of emptyRelations()) {
			const fieldRegex = new RegExp(`{{\\s*?${escapeStringRegexp(relationVar)}\\s*?}}`);
			if (fieldRegex.test(stringOptions)) return true;
		}

		return false;
	}

	/** Forgets panels' current loads, so no response still in flight can apply to them or end their loading. */
	function forget(...panelIds: string[]) {
		for (const id of panelIds) currentLoads.delete(id);

		if (panelIds.some((id) => unref(loading).includes(id))) {
			loading.value = pull([...unref(loading)], ...panelIds);
		}
	}

	/** Shows a panel's empty state. */
	function showNoData(panel: string) {
		forget(panel);
		data.value = assign({}, data.value, { [panel]: {} });
		errors.value = omit(errors.value, panel);
	}

	/** Returns a panel that needs no data to the state of one that was never loaded. */
	function showWithoutData(panel: string) {
		forget(panel);
		if (panel in unref(data)) data.value = omit(data.value, panel);
		if (panel in unref(errors)) errors.value = omit(errors.value, panel);
	}

	/** Shows the error that stopped a panel's request from being prepared. */
	function showPreparationError(panel: string, error: unknown) {
		forget(panel);
		errors.value = assign({}, errors.value, { [panel]: error });
	}

	/**
	 * Loads panels' data in one batch. An identical load already in flight is shared, unless `replacePending` is
	 * set because the data may have changed since that load started.
	 */
	async function loadPanelData(
		panels: Pick<Panel, 'id' | 'options' | 'type'> | Pick<Panel, 'id' | 'options' | 'type'>[],
		{ replacePending = false }: { replacePending?: boolean } = {}
	) {
		panels = toArray(panels);

		const requests: BatchRequest[] = [];

		for (const panel of panels) {
			let panelRequests: PanelRequest[];

			try {
				const prepared = prepareQuery(panel);

				if (!prepared) {
					showWithoutData(panel.id);
					continue;
				}

				if (hasEmptyRelation(panel)) {
					showNoData(panel.id);
					continue;
				}

				panelRequests = toArray(prepared);

				// A panel with nothing the batch can send renders without data, as one that needs no data does
				if (panelRequests.length === 0 || !panelRequests.every(isSendableRequest)) {
					showWithoutData(panel.id);
					continue;
				}
			} catch (error) {
				showPreparationError(panel.id, error);
				continue;
			}

			const current = currentLoads.get(panel.id);
			if (!replacePending && current?.pending && isEqual(current.requests, panelRequests)) continue;

			const load: PanelLoad = { requests: panelRequests, pending: true };
			currentLoads.set(panel.id, load);

			panelRequests.forEach(({ collection, query }, index) => {
				requests.push({ panel: panel.id, load, index, length: panelRequests.length, collection, query });
			});
		}

		if (requests.length === 0) return;

		loading.value = uniq([...loading.value, ...requests.map(({ panel }) => panel)]);

		// Aliases are positions in the batch: identical batches send identical text, and the API reads an
		// eight-character alias to name a failing panel
		const byAlias = new Map(requests.map((request, index) => [`query_${String(index).padStart(8, '0')}`, request]));

		const queryFor = (system: boolean) =>
			queryToGqlString(
				Array.from(byAlias)
					.filter(([, { collection }]) => collection.startsWith('directus_') === system)
					.map(([key, { collection, query }]) => ({ key, collection, query }))
			);

		const isCurrent = ({ panel, load }: BatchRequest) => currentLoads.get(panel) === load;

		try {
			const gqlString = queryFor(false);
			const systemGqlString = queryFor(true);

			const calls: Promise<AxiosResponse<any, any>>[] = [];

			if (gqlString) calls.push(api.post(`/graphql`, { query: gqlString }));
			if (systemGqlString) calls.push(api.post(`/graphql/system`, { query: systemGqlString }));

			const responses = await Promise.all(calls);

			const results = new Map<string, unknown[]>();

			for (const { data: response } of responses) {
				for (const [alias, value] of Object.entries(response.data ?? {})) {
					const request = byAlias.get(alias);
					if (!request || !isCurrent(request)) continue;

					const panelResults = results.get(request.panel) ?? new Array(request.length);
					panelResults[request.index] = value;
					results.set(request.panel, panelResults);
				}

				if (Array.isArray(response.errors)) {
					setErrorsFromResponseData(response.errors);
				}
			}

			const loaded = Object.fromEntries(
				Array.from(results, ([panel, values]) => [panel, values.length === 1 ? values[0] : values])
			);

			data.value = assign({}, data.value, loaded);
			errors.value = omit(errors.value, ...results.keys());
		} catch (err: any) {
			/**
			 * A thrown error means the request failed completely. This can happen for a wide variety
			 * of reasons, but there's one common one we need to account for: misconfigured panels. A
			 * GraphQL validation error will throw a 400 rather than a 200+partial data, so we need to
			 * retry the request without the failed panels */

			if (err.response?.status === 400 && Array.isArray(err.response.data?.errors)) {
				const failedIDs = setErrorsFromResponseData(err.response.data.errors);

				// The failed batch's loads are released first, so the retry isn't shared with them
				release(requests);

				const panelsToTryAgain = panels.filter(
					({ id }) => !failedIDs.includes(id) && requests.some((request) => request.panel === id && isCurrent(request))
				);

				// Make sure we don't end in an infinite loop of retries
				if (failedIDs.length > 0) {
					await loadPanelData(panelsToTryAgain);
				} else {
					unexpectedError(err);
				}
			} else {
				unexpectedError(err);
			}
		} finally {
			release(requests);
			forget(...uniq(requests.filter(isCurrent).map(({ panel }) => panel)));
		}

		/**
		 * Set the error objects based on the gqlError paths, returns the panel IDs of the panels that failed
		 */
		function setErrorsFromResponseData(responseErrors: any[]): string[] {
			const failedIDs: string[] = [];

			for (const gqlError of responseErrors) {
				const alias = gqlError?.extensions?.graphqlErrors?.[0]?.path?.[0];
				const request = alias ? byAlias.get(alias) : undefined;
				if (!request) continue;

				failedIDs.push(request.panel);

				if (isCurrent(request)) errors.value = assign({}, errors.value, { [request.panel]: gqlError });
			}

			return failedIDs;
		}
	}

	function release(requests: BatchRequest[]) {
		for (const { load } of requests) load.pending = false;
	}

	function prepareQuery(panel: Pick<Panel, 'options' | 'type'>) {
		const panelType = unref(panelTypes).find((panelType) => panelType.id === panel.type);
		return buildQuery(panelType, panel.options, unref(variables));
	}

	function stagePanelCreate(panel: CreatePanel, writableFields?: string[] | null) {
		edits.create.push(panel);
		if (writableFields !== undefined) createWritable.set(panel.id, writableFields);
		loadPanelData(panel);
	}

	function stagePanelUpdate({
		id,
		edits: panelEdits,
		writableFields,
	}: {
		id: string;
		edits: Partial<Panel>;
		writableFields?: string[] | null;
	}) {
		panelEdits = omitBy(panelEdits, isUndefined);

		const isNew = id.startsWith('_');
		const arr = isNew ? edits.create : edits.update;

		if (isNew && writableFields !== undefined) createWritable.set(id, writableFields);

		const before = unref(panelsWithEdits).find((panel) => panel.id === id);

		const oldQuery =
			before && 'options' in panelEdits ? describeQuery(before.type, before.options, unref(variables)) : undefined;

		const typeChanged = changeStagedPanels(() => {
			if (arr.map(({ id }) => id).includes(id)) {
				const updatedArr = arr.map((currentEdit) => {
					if (currentEdit.id === id) {
						return assign({}, currentEdit, panelEdits);
					}

					return currentEdit;
				});

				if (isNew) edits.create = updatedArr as CreatePanel[];
				else edits.update = updatedArr;
			} else {
				arr.push({ id, ...panelEdits });
			}
		}).includes(id);

		const panel = unref(panelsWithEdits).find((panel) => panel.id === id)!;

		if (typeChanged) {
			loadPanelData(panel);
		} else if ('options' in panelEdits) {
			const newQuery = describeQuery(panel.type, panelEdits.options, unref(variables));
			if (oldQuery !== newQuery) loadPanelData(panel);
		}

		// Clear relational variable cache if collection was changed
		if (
			'options' in panelEdits &&
			panel.type === 'relational-variable' &&
			panelEdits.options?.collection &&
			panel.options?.field
		) {
			variables.value[panel.options.field] = undefined;
		}
	}

	function stagePanelDuplicate(panelKey: string, overrides?: Partial<Panel>) {
		const panel = unref(panelsWithEdits).find((panel) => panel.id === panelKey);
		if (!panel) return;

		const newPanel = clone(panel);

		newPanel.id = `_${nanoid()}`;
		newPanel.position_x = (newPanel.position_x ?? 0) + 2;
		newPanel.position_y = (newPanel.position_y ?? 0) + 2;

		// In case width/height is totally unknown (which it shouldn't be) fallback to 4x4 as a last-resort
		newPanel.width ??= 4;
		newPanel.height ??= 4;

		if (overrides) {
			assign(newPanel, overrides);
		}

		stagePanelCreate(newPanel as CreatePanel);
	}

	function stagePanelDelete(panelKey: string) {
		forget(panelKey);
		data.value = omit(data.value, panelKey);

		if (edits.create.some((created) => created.id === panelKey)) {
			edits.create = edits.create.filter((created) => created.id !== panelKey);
			createWritable.delete(panelKey);
			return;
		}

		edits.update = edits.update.filter((updated) => updated.id !== panelKey);
		edits.delete.push(panelKey);
	}

	async function saveChanges() {
		saving.value = true;

		try {
			const requests: Promise<AxiosResponse<any, any>>[] = [];

			if (edits.create) {
				// Keep the full object for preview, but submit only writable fields.
				requests.push(
					api.post(
						`/panels`,
						edits.create.map((create) =>
							pickWritable(omit(create, 'id'), createWritable.has(create.id) ? createWritable.get(create.id)! : ['*'])
						)
					)
				);
			}

			if (edits.update) {
				requests.push(api.patch(`/panels`, edits.update));
			}

			if (edits.delete) {
				requests.push(api.delete(`/panels`, { data: edits.delete }));
			}

			await Promise.all(requests);
			await hydrate();

			// Remove cached data for the newly created panels
			data.value = omit(data.value, ...edits.create.map(({ id }) => id));

			// Fetch data for panels that now exist in the dashboard (from create) but haven't been fetched yet
			const panelsToLoad = unref(panelsWithEdits).filter(({ id }) => id in unref(data) === false);
			loadPanelData(panelsToLoad);

			clearEdits();
		} catch (err: any) {
			unexpectedError(err);
		} finally {
			saving.value = false;
		}
	}

	function getVariable(field: string) {
		return get(unref(variables), field);
	}

	function setVariable(field: string, value: unknown) {
		const newVariables = assign({}, variables.value, { [field]: value });

		// Find all panels that are using this variable in their options
		const regex = new RegExp(`{{\\s*?${escapeStringRegexp(field)}\\s*?}}`);

		// A panel on a cached dashboard may have no data because the old value left it without a query
		const isCached = (panel: (typeof panelsWithEdits.value)[number]) =>
			panel.id in unref(data) ||
			currentLoads.has(panel.id) ||
			(!!panel.dashboard && lastLoaded.includes(panel.dashboard) && panel.id in unref(errors) === false);

		const needReload = unref(panelsWithEdits).filter((panel) => {
			if (!isCached(panel)) return false;

			const optionsString = JSON.stringify(panel.options ?? {});
			const containsVariable = regex.test(optionsString);
			if (!containsVariable) return false;

			const panelType = unref(panelTypes).find((panelType) => panelType.id === panel.type);
			if (!panelType) return false;

			// A query that throws counts as changed, so the reload shows its error and the other panels still reload
			return (
				describeQuery(panel.type, panel.options, unref(variables)) !==
				describeQuery(panel.type, panel.options, unref(newVariables))
			);
		});

		variables.value = newVariables;

		if (needReload.length > 0) {
			loadPanelData(needReload);
		}
	}
});

if (import.meta.hot) {
	import.meta.hot.accept(acceptHMRUpdate(useInsightsStore, import.meta.hot));
}
