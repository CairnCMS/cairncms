import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref, type Component } from 'vue';
import { createI18n } from 'vue-i18n';
import type { ItemPermissions, Panel, Permission, PermissionsAction, User } from '@cairncms/types';
import { applyOptionsData } from '@cairncms/utils';
import VForm from '@/components/v-form/v-form.vue';
import lineChart from '@/panels/line-chart';
import { normalizeLineChartOptions } from '@/panels/line-chart/normalize-options';
import { useFieldsStore } from '@/stores/fields';
import { useInsightsStore, type CreatePanel } from '@/stores/insights';
import { usePermissionsStore } from '@/stores/permissions';
import { useUserStore } from '@/stores/user';

const PANEL_A = '11111111-1111-4111-8111-111111111111';
const PANEL_B = '22222222-2222-4222-8222-222222222222';
const DASH_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DASH_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const isOpen = ref(true);
vi.mock('@/composables/use-dialog-route', () => ({ useDialogRoute: () => isOpen }));

const apiGet = vi.fn<(path: string) => Promise<unknown>>(() => new Promise(() => undefined));

const apiPost = vi.fn<(path: string, body?: unknown) => Promise<unknown>>(() =>
	Promise.resolve({ data: { data: [] } })
);

const apiPatch = vi.fn<(path: string, body?: unknown) => Promise<unknown>>(() =>
	Promise.resolve({ data: { data: [] } })
);

const apiDelete = vi.fn<(path: string, config?: unknown) => Promise<unknown>>(() =>
	Promise.resolve({ data: { data: [] } })
);

vi.mock('@/api', () => ({
	default: {
		get: (path: string) => apiGet(path),
		post: (path: string, body?: unknown) => apiPost(path, body),
		patch: (path: string, body?: unknown) => apiPatch(path, body),
		delete: (path: string, config?: unknown) => apiDelete(path, config),
	},
}));

const routerPush = vi.fn();

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push: routerPush }),
	onBeforeRouteLeave: vi.fn(),
}));

const { panelTypes } = vi.hoisted(() => ({
	panelTypes: [
		{ id: 'label', name: 'Label', icon: 'title', options: null, preview: '<svg class="label-preview"></svg>' },
		{ id: 'line-chart', name: 'Line Chart', icon: 'show_chart', options: null, preview: '/previews/line-chart.png' },
		{ id: 'metric', name: 'Metric', icon: 'functions', options: null },
		{ id: 'pie-chart', name: 'Pie Chart', icon: 'pie_chart', options: null },
	],
}));

vi.mock('@/extensions', async () => {
	const { ref: r } = await import('vue');
	return { useExtensions: () => ({ panels: r(panelTypes) }) };
});

const { convertingTypes } = vi.hoisted(() => ({
	convertingTypes: {
		converted: {
			options: vi.fn((_context: Record<string, any>) => []),
			normalizeOptions: (options: Record<string, any>) => {
				const { table, ...rest } = options;
				return table === undefined ? options : { ...rest, collection: table };
			},
		},
		broken: {
			options: vi.fn((_context: Record<string, any>) => []),
			normalizeOptions: () => {
				throw new Error('cannot convert');
			},
		},
	} as Record<string, Record<string, any>>,
}));

vi.mock('@/composables/use-extension', async () => {
	const { computed, unref } = await import('vue');
	const { default: lineChart } = await import('@/panels/line-chart');

	const dimensions: Record<string, { minWidth: number; minHeight: number }> = {
		metric: { minWidth: 8, minHeight: 6 },
	};

	const types: Record<string, Record<string, any>> = { ...convertingTypes, 'line-chart': lineChart };

	return {
		useExtension: (_type: unknown, id: unknown) =>
			computed(() => {
				const key = unref(id) as string | null;
				if (!key) return null;
				return { ...(dimensions[key] ?? { minWidth: 4, minHeight: 4 }), options: null, ...types[key] };
			}),
	};
});

import PanelConfiguration from './panel-configuration.vue';

enableAutoUnmount(afterEach);

const i18n = createI18n({ legacy: false });

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;

	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});

	return { promise, resolve, reject };
}

const VButton = defineComponent({
	name: 'VButton',
	props: { disabled: { type: Boolean, default: false } },
	emits: ['click'],
	template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
});

const Field = defineComponent({
	name: 'FieldStub',
	props: {
		disabled: { type: Boolean, default: false },
		placeholder: { type: String, default: '' },
		modelValue: { type: null, default: undefined },
		options: { type: null, default: undefined },
	},
	emits: ['update:modelValue', 'input'],
	template: '<div class="field-stub" :data-placeholder="placeholder" :data-disabled="disabled" />',
});

const VDrawer = { template: '<div><slot name="actions" /><slot /></div>' };

const FormFieldStub = defineComponent({
	name: 'FormFieldStub',
	props: { field: { type: Object, required: true }, modelValue: { type: null, default: undefined } },
	emits: ['update:modelValue'],
	template: '<div class="form-field-stub" :data-field="field.field" />',
});

const stubs = {
	'v-drawer': VDrawer,
	'v-button': VButton,
	'v-icon': { props: ['name'], template: '<i :data-name="name" />' },
	'v-fancy-select': Field,
	'extension-options': Field,
	'v-checkbox': Field,
	'v-input': Field,
	'interface-select-icon': Field,
	'interface-select-color': Field,
	'v-divider': { template: '<hr />' },
};

function panelFixture(overrides: Partial<Panel> = {}): Panel {
	return {
		id: PANEL_A,
		dashboard: DASH_A,
		show_header: true,
		name: 'Existing panel',
		icon: 'functions',
		color: '#6644ff',
		note: '',
		type: 'metric',
		position_x: 1,
		position_y: 1,
		width: 8,
		height: 6,
		options: {},
		date_created: '2026-01-01T00:00:00Z',
		user_created: 'user-1',
		...overrides,
	};
}

function createPanelFixture(overrides: Partial<CreatePanel> = {}): CreatePanel {
	return {
		id: '_dup',
		dashboard: DASH_A,
		type: 'metric',
		options: {},
		width: 8,
		height: 6,
		position_x: 1,
		position_y: 1,
		show_header: true,
		name: 'Copy',
		...overrides,
	} as CreatePanel;
}

function perm(
	action: PermissionsAction,
	fields: string[] | null,
	conditional = false,
	presets: Record<string, any> | null = null
): Permission {
	return {
		role: 'role-1',
		collection: 'directus_panels',
		action,
		permissions: conditional ? { user_created: { _eq: '$CURRENT_USER' } } : {},
		fields,
		presets,
		validation: null,
	};
}

function makeUser(admin: boolean): User {
	return {
		id: 'user-1',
		status: 'active',
		first_name: 'Test',
		last_name: 'User',
		email: 'test@example.com',
		token: '',
		last_login: '',
		last_page: '',
		external_id: '',
		tfa_secret: '',
		theme: 'auto',
		role: {
			id: 'role-1',
			name: 'Role',
			key: 'role',
			description: '',
			icon: '',
			enforce_tfa: false,
			external_id: null,
			ip_whitelist: [],
			app_access: true,
			admin_access: admin,
		},
		password_reset_token: null,
		timezone: 'UTC',
		language: 'en-US',
		avatar: null,
		company: null,
		title: null,
		email_notifications: false,
	};
}

function setSavedPanels(store: ReturnType<typeof useInsightsStore>, panels: Panel[]) {
	// @ts-expect-error pinia testing exposes store getters as writable overrides
	store.panels = panels;
}

function itemCapability(update: { access: boolean; fields: string[] | null }): { data: { data: ItemPermissions } } {
	return { data: { data: { update, delete: { access: false }, share: { access: false } } } };
}

function mountEditor(
	panelKey: string,
	options: {
		permissions?: Permission[];
		admin?: boolean;
		panels?: Panel[];
		staged?: CreatePanel[];
		dashboardKey?: string;
		realStaging?: boolean;
		realOptionsForm?: boolean;
		fields?: Record<string, any>[];
	} = {}
) {
	const pinia = createTestingPinia({ createSpy: vi.fn, stubActions: false });
	setActivePinia(pinia);

	if (options.fields) useFieldsStore().fields = options.fields as any;

	const insights = useInsightsStore();
	if (options.panels !== undefined) setSavedPanels(insights, options.panels);
	for (const entry of options.staged ?? []) insights.edits.create.push(entry);

	if (options.realStaging !== true) {
		vi.spyOn(insights, 'stagePanelCreate').mockImplementation(() => undefined);
		vi.spyOn(insights, 'stagePanelUpdate').mockImplementation(() => undefined);
	}

	usePermissionsStore().permissions = options.permissions ?? [];
	useUserStore().currentUser = makeUser(options.admin ?? false);

	const formStubs: Record<string, Component | boolean> = options.realOptionsForm
		? { 'extension-options': false, 'form-field': FormFieldStub, 'v-info': true, 'validation-errors': true }
		: {};

	const wrapper = mount(PanelConfiguration, {
		props: { dashboardKey: options.dashboardKey ?? DASH_A, panelKey },
		global: {
			plugins: [i18n, pinia],
			stubs: { ...stubs, ...formStubs },
			components: options.realOptionsForm ? { 'v-form': VForm } : {},
			directives: { tooltip: {} },
		},
	});

	return { wrapper, insights };
}

function doneButton(wrapper: ReturnType<typeof mountEditor>['wrapper']) {
	return wrapper.findAllComponents(VButton).find((button) => button.html().includes('data-name="check"'))!;
}

function typeTile(wrapper: ReturnType<typeof mountEditor>['wrapper'], id: string) {
	return wrapper.findAll('button.panel-type')[panelTypes.findIndex((panelType) => panelType.id === id)]!;
}

async function chooseType(wrapper: ReturnType<typeof mountEditor>['wrapper'], id: string) {
	await typeTile(wrapper, id).trigger('click');
	await flushPromises();
}

async function clearType(wrapper: ReturnType<typeof mountEditor>['wrapper']) {
	await wrapper.find('button.panel-type.active').trigger('click');
	await flushPromises();
}

function activeTypes(wrapper: ReturnType<typeof mountEditor>['wrapper']) {
	return wrapper.findAll('button.panel-type.active').map((tile) => tile.find('v-text-overflow').attributes('text'));
}

function fieldByPlaceholder(wrapper: ReturnType<typeof mountEditor>['wrapper'], placeholder: string) {
	return wrapper.findAllComponents(Field).find((field) => field.props('placeholder') === placeholder)!;
}

function optionsField(wrapper: ReturnType<typeof mountEditor>['wrapper']) {
	return wrapper.findAllComponents(Field).find((field) => field.attributes('raw-editor-enabled') !== undefined)!;
}

beforeEach(() => {
	isOpen.value = true;
	apiGet.mockReset();
	apiGet.mockImplementation(() => new Promise(() => undefined));
	apiPost.mockClear();
	apiPatch.mockClear();
	apiDelete.mockClear();
	routerPush.mockClear();
});

describe('panel configuration permission gating', () => {
	it('does not fetch item permissions for an admin and leaves controls editable', async () => {
		const { wrapper } = mountEditor(PANEL_A, { admin: true, panels: [panelFixture()] });
		await flushPromises();

		expect(apiGet).not.toHaveBeenCalled();
		expect(doneButton(wrapper).props('disabled')).toBe(false);
		expect(fieldByPlaceholder(wrapper, 'panel_name_placeholder').props('disabled')).toBe(false);
	});

	it('does not fetch for an unconditional update and gates on the granted fields', async () => {
		const { wrapper } = mountEditor(PANEL_A, { permissions: [perm('update', ['name'])], panels: [panelFixture()] });
		await flushPromises();

		expect(apiGet).not.toHaveBeenCalled();
		expect(doneButton(wrapper).props('disabled')).toBe(false);
	});

	it('disables the editor for a foreign panel under a conditional grant', async () => {
		const capability = deferred<{ data: { data: ItemPermissions } }>();
		apiGet.mockReturnValue(capability.promise);

		const { wrapper, insights } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture()],
		});

		await flushPromises();
		expect(apiGet).toHaveBeenCalledWith(`/permissions/me/directus_panels/${PANEL_A}`);
		expect(doneButton(wrapper).props('disabled')).toBe(true);

		capability.resolve(itemCapability({ access: false, fields: [] }));
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(true);

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();
		expect(insights.stagePanelUpdate).not.toHaveBeenCalled();
		expect(routerPush).not.toHaveBeenCalled();
	});

	it('stages only the writable content for an own panel under a conditional subset grant', async () => {
		const capability = deferred<{ data: { data: ItemPermissions } }>();
		apiGet.mockReturnValue(capability.promise);

		const { wrapper, insights } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture()],
		});

		await flushPromises();

		capability.resolve(itemCapability({ access: true, fields: ['name'] }));
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(false);
		expect(fieldByPlaceholder(wrapper, 'panel_note_placeholder').props('disabled')).toBe(true);

		fieldByPlaceholder(wrapper, 'panel_name_placeholder').vm.$emit('update:modelValue', 'Renamed');
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(insights.stagePanelUpdate).toHaveBeenCalledWith({ id: PANEL_A, edits: { name: 'Renamed' } });
	});

	it('keeps the editor unavailable when the capability fetch fails', async () => {
		const capability = deferred<{ data: { data: ItemPermissions } }>();
		apiGet.mockReturnValue(capability.promise);

		const { wrapper } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture()],
		});

		await flushPromises();

		capability.reject(new Error('network'));
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(true);
	});

	it('does not treat an identity or layout only grant as editable content', async () => {
		const { wrapper } = mountEditor(PANEL_A, { permissions: [perm('update', ['width'])], panels: [panelFixture()] });
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(true);
	});

	it('requires an effective type value for a create even as an admin', async () => {
		const { wrapper } = mountEditor('+', { admin: true });
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(true);

		await chooseType(wrapper, 'metric');

		expect(doneButton(wrapper).props('disabled')).toBe(false);
	});

	it('disables a create again when the chosen type is cleared', async () => {
		const { wrapper } = mountEditor('+', { admin: true });
		await flushPromises();

		await chooseType(wrapper, 'metric');
		expect(doneButton(wrapper).props('disabled')).toBe(false);

		await clearType(wrapper);
		expect(activeTypes(wrapper)).toEqual([]);
		expect(doneButton(wrapper).props('disabled')).toBe(true);
	});

	it('does not restore a preset type when its tile is cleared in a create', async () => {
		const presets = { type: 'metric', dashboard: DASH_A, position_x: 1, position_y: 1, width: 8, height: 6 };

		const { wrapper } = mountEditor('+', { permissions: [perm('create', ['type', 'name'], false, presets)] });
		await flushPromises();
		expect(activeTypes(wrapper)).toEqual(['Metric']);
		expect(doneButton(wrapper).props('disabled')).toBe(false);

		await clearType(wrapper);
		expect(activeTypes(wrapper)).toEqual([]);
		expect(doneButton(wrapper).props('disabled')).toBe(true);

		await chooseType(wrapper, 'metric');
		expect(doneButton(wrapper).props('disabled')).toBe(false);
	});

	it('does not restore a staged type when its tile is cleared on reopen', async () => {
		const { wrapper } = mountEditor('_dup', { admin: true, staged: [createPanelFixture({ id: '_dup' })] });
		await flushPromises();
		expect(activeTypes(wrapper)).toEqual(['Metric']);
		expect(doneButton(wrapper).props('disabled')).toBe(false);

		await clearType(wrapper);
		expect(activeTypes(wrapper)).toEqual([]);
		expect(doneButton(wrapper).props('disabled')).toBe(true);

		await chooseType(wrapper, 'metric');
		expect(doneButton(wrapper).props('disabled')).toBe(false);
	});

	it('keeps a saved panel type when its tile is clicked again', async () => {
		const { wrapper, insights } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'])],
			panels: [panelFixture()],
		});

		await flushPromises();

		await clearType(wrapper);

		expect(activeTypes(wrapper)).toEqual(['Metric']);
		expect(doneButton(wrapper).props('disabled')).toBe(false);

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();
		expect(insights.stagePanelUpdate).not.toHaveBeenCalled();
	});

	it('keeps the header fields on a saved panel whose type the role cannot read, and saves a name-only edit', async () => {
		const { type: _type, ...unreadable } = panelFixture();

		const { wrapper, insights } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['name'])],
			panels: [unreadable as Panel],
			realStaging: true,
		});

		await flushPromises();

		expect(activeTypes(wrapper)).toEqual([]);
		expect(optionsField(wrapper)).toBeUndefined();
		expect(fieldByPlaceholder(wrapper, 'panel_name_placeholder').props('disabled')).toBe(false);

		fieldByPlaceholder(wrapper, 'panel_name_placeholder').vm.$emit('update:modelValue', 'Renamed');
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(false);

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		await insights.saveChanges();

		const patchBody = apiPatch.mock.calls.find(([path]) => path === '/panels')?.[1] as Record<string, unknown>[];
		expect(patchBody).toEqual([{ id: PANEL_A, name: 'Renamed' }]);
	});

	it('blocks a create whose presets do not cover the required columns', async () => {
		const { wrapper } = mountEditor('+', { permissions: [perm('create', [], false, { type: 'metric' })] });
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(true);
	});

	it('treats a null preset set as no presets for create validity', async () => {
		const denied = mountEditor('+', { permissions: [perm('create', [], false, null)] });
		await flushPromises();
		expect(doneButton(denied.wrapper).props('disabled')).toBe(true);

		const allowed = mountEditor('+', { permissions: [perm('create', ['*'], false, null)] });
		await flushPromises();
		expect(doneButton(allowed.wrapper).props('disabled')).toBe(true);
	});

	it('allows a preset-only create whose presets cover every required column', async () => {
		const presets = {
			type: 'metric',
			dashboard: DASH_B,
			position_x: 1,
			position_y: 1,
			width: 4,
			height: 4,
		};

		const { wrapper, insights } = mountEditor('+', { permissions: [perm('create', [], false, presets)] });
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(false);

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(insights.stagePanelCreate).toHaveBeenCalled();
	});

	it('disables the editor when no fields are writable', async () => {
		const capability = deferred<{ data: { data: ItemPermissions } }>();
		apiGet.mockReturnValue(capability.promise);

		const { wrapper } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture()],
		});

		await flushPromises();

		capability.resolve(itemCapability({ access: true, fields: [] }));
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(true);
	});

	it('gates the create route on the create permission', async () => {
		const denied = mountEditor('+', { permissions: [perm('update', ['*'])], panels: [] });
		await flushPromises();
		expect(doneButton(denied.wrapper).props('disabled')).toBe(true);

		const allowed = mountEditor('+', { permissions: [perm('create', ['*'])], panels: [] });
		await flushPromises();
		expect(doneButton(allowed.wrapper).props('disabled')).toBe(true);

		await chooseType(allowed.wrapper, 'metric');
		expect(doneButton(allowed.wrapper).props('disabled')).toBe(false);

		doneButton(allowed.wrapper).vm.$emit('click');
		await flushPromises();
		expect(allowed.insights.stagePanelCreate).toHaveBeenCalled();
	});

	it('treats a re-opened staged panel as unavailable without a matching staged entry', async () => {
		const missing = mountEditor('_missing', { permissions: [perm('create', ['*'])], panels: [] });
		await flushPromises();
		expect(doneButton(missing.wrapper).props('disabled')).toBe(true);
	});

	it('does not stage when invoked while the editor is closed', async () => {
		const { wrapper, insights } = mountEditor(PANEL_A, { admin: true, panels: [panelFixture()] });
		await flushPromises();

		isOpen.value = false;
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(insights.stagePanelUpdate).not.toHaveBeenCalled();
	});

	it('resets the draft when the target changes so it cannot be staged under the new panel', async () => {
		const { wrapper, insights } = mountEditor(PANEL_A, {
			admin: true,
			panels: [panelFixture(), panelFixture({ id: PANEL_B, name: 'Second' })],
		});

		await flushPromises();

		fieldByPlaceholder(wrapper, 'panel_name_placeholder').vm.$emit('update:modelValue', 'Draft edit');
		await flushPromises();

		await wrapper.setProps({ panelKey: PANEL_B });
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(insights.stagePanelUpdate).not.toHaveBeenCalled();
	});

	it('stages a create with type-derived dimensions and the route dashboard, then POSTs it filtered', async () => {
		apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

		const { wrapper, insights } = mountEditor('+', { admin: true, dashboardKey: DASH_A, realStaging: true });
		await flushPromises();

		await chooseType(wrapper, 'metric');

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		const staged = insights.edits.create[0]!;
		expect(staged).toMatchObject({ type: 'metric', dashboard: DASH_A, width: 8, height: 6, options: {} });

		await insights.saveChanges();

		expect(apiPost).toHaveBeenCalledWith('/panels', [
			{ type: 'metric', dashboard: DASH_A, width: 8, height: 6, position_x: 1, position_y: 1, options: {} },
		]);
	});

	it('keeps a reopened staged create editable so admins can restage it unchanged', async () => {
		apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

		const { wrapper, insights } = mountEditor('+', { admin: true, dashboardKey: DASH_A, realStaging: true });
		await flushPromises();

		await chooseType(wrapper, 'metric');
		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		const stagedId = insights.edits.create[0]!.id;

		await wrapper.setProps({ panelKey: stagedId });
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(false);

		routerPush.mockClear();
		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(routerPush).toHaveBeenCalledWith(`/insights/${DASH_A}`);
		expect(insights.edits.create[0]).toMatchObject({ id: stagedId, type: 'metric', dashboard: DASH_A });
	});

	it.each([
		{
			label: 'options writable',
			fields: ['name', 'options'],
			presetOptions: { a: 1, b: { x: 1, y: 2 } } as Record<string, unknown> | undefined,
			optionsEdit: { a: 99 } as Record<string, unknown> | undefined,
			expectedPreviewOptions: { a: 99, b: { x: 1, y: 2 } } as Record<string, unknown>,
			expectedBody: [{ name: 'Original', options: { a: 99, b: { x: 1, y: 2 } } }] as Record<string, unknown>[],
		},
		{
			label: 'options not writable',
			fields: ['name'],
			presetOptions: undefined,
			optionsEdit: undefined,
			expectedPreviewOptions: {} as Record<string, unknown>,
			expectedBody: [{ name: 'Original' }] as Record<string, unknown>[],
		},
	])('reconciles a restricted duplicate reopen and persists the filtered POST ($label)', async (scenario) => {
		apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

		const presets: Record<string, unknown> = {
			type: 'metric',
			dashboard: DASH_B,
			position_x: 1,
			position_y: 1,
			width: 8,
			height: 6,
		};

		if (scenario.presetOptions !== undefined) presets.options = scenario.presetOptions;

		const { wrapper, insights } = mountEditor('+', {
			permissions: [perm('create', scenario.fields, false, presets)],
			dashboardKey: DASH_A,
			realStaging: true,
		});

		await flushPromises();

		insights.edits.create.push(
			createPanelFixture({
				id: '_source',
				dashboard: DASH_A,
				type: 'time-series',
				options: { custom: true },
				name: 'Original',
				note: 'kept',
			})
		);

		insights.stagePanelDuplicate('_source');
		const dupId = insights.edits.create.at(-1)!.id;
		insights.stagePanelDelete('_source');

		await wrapper.setProps({ panelKey: dupId });
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(false);

		if (scenario.optionsEdit !== undefined) {
			optionsField(wrapper).vm.$emit('update:modelValue', scenario.optionsEdit);
			await flushPromises();
		}

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		const preview = insights.edits.create.find((entry) => entry.id === dupId)!;
		expect(preview).toMatchObject({ id: dupId, dashboard: DASH_B, type: 'metric', name: 'Original' });
		expect(preview.options).toEqual(scenario.expectedPreviewOptions);
		expect(preview).not.toHaveProperty('note');

		await insights.saveChanges();

		const body = apiPost.mock.calls.find(([path]) => path === '/panels')?.[1] as Record<string, unknown>[];
		expect(body).toEqual(scenario.expectedBody);
	});

	it('preserves a non-writable preset dashboard in the preview and drops it from the POST', async () => {
		apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

		const presets = { type: 'metric', dashboard: DASH_B, position_x: 1, position_y: 1, width: 8, height: 6 };

		const { wrapper, insights } = mountEditor('+', {
			permissions: [perm('create', ['name'], false, presets)],
			dashboardKey: DASH_A,
			realStaging: true,
		});

		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(false);

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(insights.edits.create[0]).toMatchObject({ dashboard: DASH_B });

		await insights.saveChanges();

		const body = apiPost.mock.calls.find(([path]) => path === '/panels')?.[1] as Record<string, unknown>[];
		expect(body[0]).not.toHaveProperty('dashboard');
	});

	it('follows the route dashboard when the target dashboard changes for a create', async () => {
		const { wrapper, insights } = mountEditor('+', { admin: true, dashboardKey: DASH_A });
		await flushPromises();

		await chooseType(wrapper, 'metric');
		expect(doneButton(wrapper).props('disabled')).toBe(false);

		await wrapper.setProps({ dashboardKey: DASH_B });
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(true);

		await chooseType(wrapper, 'metric');

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(insights.stagePanelCreate).toHaveBeenCalledWith(
			expect.objectContaining({ dashboard: DASH_B, type: 'metric' }),
			['*']
		);
	});

	it('discards a stale in-flight capability response when the target switches', async () => {
		const responses: Array<ReturnType<typeof deferred<{ data: { data: ItemPermissions } }>>> = [];

		apiGet.mockImplementation((path: string) => {
			if (!path.includes('/permissions/me')) return Promise.resolve({ data: { data: [] } });
			const d = deferred<{ data: { data: ItemPermissions } }>();
			responses.push(d);
			return d.promise;
		});

		const { wrapper } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture(), panelFixture({ id: PANEL_B, name: 'Second' })],
		});

		await flushPromises();

		await wrapper.setProps({ panelKey: PANEL_B });
		await flushPromises();

		responses[0]!.resolve(itemCapability({ access: true, fields: ['*'] }));
		await flushPromises();
		expect(doneButton(wrapper).props('disabled')).toBe(true);

		responses[1]!.resolve(itemCapability({ access: true, fields: ['*'] }));
		await flushPromises();
		expect(doneButton(wrapper).props('disabled')).toBe(false);
	});

	it('discards a stale response when the same target is refreshed mid-flight', async () => {
		const responses: Array<ReturnType<typeof deferred<{ data: { data: ItemPermissions } }>>> = [];

		apiGet.mockImplementation((path: string) => {
			if (!path.includes('/permissions/me')) return Promise.resolve({ data: { data: [] } });
			const d = deferred<{ data: { data: ItemPermissions } }>();
			responses.push(d);
			return d.promise;
		});

		const { wrapper, insights } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture()],
		});

		await flushPromises();

		setSavedPanels(insights, [panelFixture({ name: 'Refreshed' })]);
		await flushPromises();

		responses[0]!.resolve(itemCapability({ access: true, fields: ['*'] }));
		await flushPromises();
		expect(doneButton(wrapper).props('disabled')).toBe(true);

		responses[1]!.resolve(itemCapability({ access: true, fields: ['name'] }));
		await flushPromises();

		expect(doneButton(wrapper).props('disabled')).toBe(false);
		expect(fieldByPlaceholder(wrapper, 'panel_name_placeholder').props('disabled')).toBe(false);
		expect(fieldByPlaceholder(wrapper, 'panel_note_placeholder').props('disabled')).toBe(true);
	});

	it('preserves an in-progress draft when the underlying record refreshes mid-edit', async () => {
		const responses: Array<ReturnType<typeof deferred<{ data: { data: ItemPermissions } }>>> = [];

		apiGet.mockImplementation((path: string) => {
			if (!path.includes('/permissions/me')) return Promise.resolve({ data: { data: [] } });
			const d = deferred<{ data: { data: ItemPermissions } }>();
			responses.push(d);
			return d.promise;
		});

		const { wrapper, insights } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture({ name: 'Stored' })],
			realStaging: true,
		});

		await flushPromises();

		responses[0]!.resolve(itemCapability({ access: true, fields: ['name'] }));
		await flushPromises();

		fieldByPlaceholder(wrapper, 'panel_name_placeholder').vm.$emit('update:modelValue', 'My Draft');
		await flushPromises();

		setSavedPanels(insights, [panelFixture({ name: 'Refreshed Stored' })]);
		await flushPromises();

		responses[1]!.resolve(itemCapability({ access: true, fields: ['name'] }));
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		await insights.saveChanges();

		const patchBody = apiPatch.mock.calls.find(([path]) => path === '/panels')?.[1] as Record<string, unknown>[];
		expect(patchBody).toEqual([{ id: PANEL_A, name: 'My Draft' }]);
	});

	it('carries writable content from the editor through the store to a filtered PATCH', async () => {
		apiGet.mockImplementation((path: string) =>
			path.includes('/permissions/me')
				? Promise.resolve(itemCapability({ access: true, fields: ['name'] }))
				: Promise.resolve({ data: { data: [] } })
		);

		const { wrapper, insights } = mountEditor(PANEL_A, {
			permissions: [perm('update', ['*'], true)],
			panels: [panelFixture(), panelFixture({ id: PANEL_B, name: 'Other' })],
			realStaging: true,
		});

		await flushPromises();

		insights.stagePanelUpdate({ id: PANEL_B, edits: { note: 'Second' } });

		fieldByPlaceholder(wrapper, 'panel_name_placeholder').vm.$emit('update:modelValue', 'Renamed');
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		await insights.saveChanges();

		const patchBody = apiPatch.mock.calls.find(([path]) => path === '/panels')?.[1] as Record<string, unknown>[];

		expect(patchBody).toEqual(
			expect.arrayContaining([
				{ id: PANEL_A, name: 'Renamed' },
				{ id: PANEL_B, note: 'Second' },
			])
		);
	});
});

describe('panel configuration preset merge', () => {
	const optionsPresets = {
		type: 'metric',
		dashboard: DASH_B,
		position_x: 1,
		position_y: 1,
		width: 8,
		height: 6,
		options: { a: 1, b: { x: 1, y: 2 } },
	};

	function createPostBody() {
		return apiPost.mock.calls.find(([path]) => path === '/panels')?.[1] as Record<string, unknown>[];
	}

	it('merges a partial options edit under the preset so the preview matches the effective saved value', async () => {
		apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

		const { wrapper, insights } = mountEditor('+', {
			permissions: [perm('create', ['options'], false, optionsPresets)],
			dashboardKey: DASH_A,
			realStaging: true,
		});

		await flushPromises();
		expect(doneButton(wrapper).props('disabled')).toBe(false);

		optionsField(wrapper).vm.$emit('update:modelValue', { a: 99, c: 3 });
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		const preview = insights.edits.create.at(-1)!;
		expect(preview.options).toEqual({ a: 99, b: { x: 1, y: 2 }, c: 3 });

		await insights.saveChanges();

		const body = createPostBody();
		expect((body[0] as { options: unknown }).options).toEqual({ a: 99, b: { x: 1, y: 2 }, c: 3 });
	});

	it('preserves an explicit null options member through the preview and the POST', async () => {
		apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

		const { wrapper, insights } = mountEditor('+', {
			permissions: [perm('create', ['options'], false, optionsPresets)],
			dashboardKey: DASH_A,
			realStaging: true,
		});

		await flushPromises();

		optionsField(wrapper).vm.$emit('update:modelValue', { a: 1, b: null });
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		const preview = insights.edits.create.at(-1)!;
		expect(preview.options).toEqual({ a: 1, b: null });

		await insights.saveChanges();

		const body = createPostBody();
		expect((body[0] as { options: unknown }).options).toEqual({ a: 1, b: null });
	});
});

describe('panel configuration for types that convert their saved options', () => {
	const saved = () => panelFixture({ type: 'converted', options: { table: 'orders', color: 'red' } });

	function stagedEdits(insights: ReturnType<typeof useInsightsStore>) {
		return insights.edits.update.find(({ id }) => id === PANEL_A);
	}

	it('opens the converted options and builds the settings from them', async () => {
		const { wrapper } = mountEditor(PANEL_A, { admin: true, panels: [saved()] });
		await flushPromises();

		expect(optionsField(wrapper).props('modelValue')).toEqual({ collection: 'orders', color: 'red' });

		expect(convertingTypes['converted']!['options']).toHaveBeenLastCalledWith(
			expect.objectContaining({ options: { collection: 'orders', color: 'red' } })
		);
	});

	it('saves the converted options once they are edited', async () => {
		const { wrapper, insights } = mountEditor(PANEL_A, { admin: true, panels: [saved()], realStaging: true });
		await flushPromises();

		optionsField(wrapper).vm.$emit('update:modelValue', { collection: 'orders', color: 'blue' });
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(stagedEdits(insights)?.options).toEqual({ collection: 'orders', color: 'blue' });
	});

	it.each([
		['with full access', [perm('update', ['*'])]],
		['with only the name writable', [perm('update', ['name'])]],
	])('never writes the options of a panel that is only renamed %s', async (_name, permissions) => {
		const { wrapper, insights } = mountEditor(PANEL_A, { permissions, panels: [saved()], realStaging: true });
		await flushPromises();

		fieldByPlaceholder(wrapper, 'panel_name_placeholder').vm.$emit('update:modelValue', 'Renamed');
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		expect(stagedEdits(insights)).toMatchObject({ name: 'Renamed' });
		expect(stagedEdits(insights)).not.toHaveProperty('options');
	});

	it('opens the saved options when the normalizer throws', async () => {
		const { wrapper } = mountEditor(PANEL_A, {
			admin: true,
			panels: [panelFixture({ type: 'broken', options: { table: 'orders' } })],
		});

		await flushPromises();

		expect(optionsField(wrapper).props('modelValue')).toEqual({ table: 'orders' });
	});
});

describe('panel configuration for saved line charts', () => {
	const chartFields = ['id', 'period', 'region', 'amount'].map((field) => ({
		collection: 'orders',
		field,
		name: field,
		type: field === 'amount' ? 'integer' : 'string',
	}));

	async function saveColourOnly(options: Record<string, any>) {
		const { wrapper, insights } = mountEditor(PANEL_A, {
			admin: true,
			panels: [panelFixture({ type: 'line-chart', options })],
			realStaging: true,
			fields: chartFields,
		});

		await flushPromises();

		const opened = optionsField(wrapper).props('modelValue') as Record<string, any>;
		const fields = (optionsField(wrapper).props('options') as { field: string }[]).map(({ field }) => field);

		optionsField(wrapper).vm.$emit('update:modelValue', { ...opened, color: '#ff0000' });
		await flushPromises();

		doneButton(wrapper).vm.$emit('click');
		await flushPromises();

		const saved = insights.edits.update.find(({ id }) => id === PANEL_A)!.options as Record<string, any>;
		return { opened, fields, saved };
	}

	function queryFor(options: Record<string, any>, variables: Record<string, any> = {}) {
		return lineChart.query!(normalizeLineChartOptions(applyOptionsData(options, variables)));
	}

	it('keeps a chart that switches with a variable in its saved shape and settings through a colour-only save', async () => {
		const stored = { collection: 'orders', group: '{{ split }}', function: 'sum', xAxis: 'period', yAxis: 'amount' };
		const { opened, fields, saved } = await saveColourOnly(stored);

		expect(opened).toEqual(stored);
		expect(fields).toContain('group');
		expect(fields).not.toContain('aggregation');
		expect(saved).toEqual({ ...stored, color: '#ff0000' });

		expect(queryFor(stored, { split: 'region' })).toMatchObject({
			query: { aggregate: { sum: ['period'] }, group: ['region'] },
		});

		expect(queryFor(saved, { split: 'region' })).toEqual(queryFor(stored, { split: 'region' }));
		expect(queryFor(stored, { split: null })).toMatchObject({ query: { fields: ['amount', 'period'] } });
		expect(queryFor(saved, { split: null })).toEqual(queryFor(stored, { split: null }));
	});

	const savedCharts: [string, Record<string, any>, Record<string, unknown>][] = [
		[
			'a grouped chart',
			{ collection: 'orders', group: 'region', function: 'sum', xAxis: 'amount' },
			{ aggregate: { sum: ['amount'] }, group: ['region'] },
		],
		[
			'a raw values chart',
			{ collection: 'orders', xAxis: 'period', yAxis: 'amount' },
			{ fields: ['amount', 'period'] },
		],
		[
			'a raw values chart switched from a Time Series',
			{ collection: 'orders', valueField: 'total', dateField: 'created', xAxis: 'period', yAxis: 'amount' },
			{ fields: ['amount', 'period'] },
		],
		[
			'a row count',
			{ collection: 'orders', group: 'region', function: 'count' },
			{ aggregate: { count: ['*'] }, group: ['region'] },
		],
		[
			'a field count',
			{ collection: 'orders', group: 'region', function: 'count', xAxis: 'amount' },
			{ aggregate: { count: ['amount'] }, group: ['region'] },
		],
	];

	it.each(savedCharts)(
		'converts %s on a colour-only save, which still sends the same query',
		async (_name, stored, query) => {
			const { saved } = await saveColourOnly(stored);

			expect(saved).not.toHaveProperty('group');
			expect(saved).not.toHaveProperty('function');
			expect(saved['aggregation']).toBeDefined();
			expect(queryFor(stored)).toMatchObject({ query });
			expect(queryFor(saved)).toEqual(queryFor(stored));
		}
	);

	describe('through the real settings form', () => {
		const EARLIER_NAMES = ['group', 'function', 'xAxis', 'yAxis'];

		const earlierNamesIn = (options: Record<string, any>) =>
			Object.keys(options).filter((key) => EARLIER_NAMES.includes(key));

		function formField(wrapper: ReturnType<typeof mountEditor>['wrapper'], name: string) {
			return wrapper.findAllComponents(FormFieldStub).find((field) => field.props('field')['field'] === name)!;
		}

		async function fill(wrapper: ReturnType<typeof mountEditor>['wrapper'], values: [string, unknown][]) {
			for (const [name, value] of values) {
				formField(wrapper, name).vm.$emit('update:modelValue', value);
				await flushPromises();
			}
		}

		async function saveColourThroughForm(stored: Record<string, any>) {
			apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

			const { wrapper, insights } = mountEditor(PANEL_A, {
				admin: true,
				panels: [panelFixture({ type: 'line-chart', options: stored })],
				realStaging: true,
				realOptionsForm: true,
				fields: chartFields,
			});

			await flushPromises();
			await fill(wrapper, [['color', '#ff0000']]);

			doneButton(wrapper).vm.$emit('click');
			await flushPromises();
			await insights.saveChanges();

			const body = apiPatch.mock.calls.find(([path]) => path === '/panels')?.[1] as Record<string, any>[];
			return body[0]!['options'] as Record<string, any>;
		}

		it.each(savedCharts)(
			'saves a colour edit to %s under names the earlier chart does not read',
			async (_name, stored, query) => {
				const persisted = await saveColourThroughForm(stored);

				expect(persisted['color']).toBe('#ff0000');
				expect(earlierNamesIn(persisted)).toEqual([]);
				expect(queryFor(stored)).toMatchObject({ query });
				expect(queryFor(persisted)).toEqual(queryFor(stored));
			}
		);

		it('keeps both sets of axes on a raw values chart left at the default after an earlier version edited it', async () => {
			const stored = {
				collection: 'orders',
				categoryField: 'period',
				measureField: 'amount',
				xAxis: 'amount',
				yAxis: 'period',
			};

			const persisted = await saveColourThroughForm(stored);

			expect(persisted).toEqual({ ...stored, color: '#ff0000' });
			expect(queryFor(persisted)).toMatchObject({ query: { fields: ['amount', 'period'] } });
		});

		it.each([
			[
				'the X-Axis first, leaving raw values',
				[
					['collection', 'orders'],
					['categoryField', 'period'],
					['measureField', 'amount'],
				],
				{ fields: ['amount', 'period'] },
			],
			[
				'the aggregation first',
				[
					['collection', 'orders'],
					['aggregation', 'sum'],
					['categoryField', 'period'],
					['measureField', 'amount'],
					['grouping', 'region'],
				],
				{ aggregate: { sum: ['amount'] }, group: ['period', 'region'] },
			],
		] as [string, [string, unknown][], Record<string, unknown>][])(
			'creates a chart filled in with %s, which keeps its settings when reopened',
			async (_name, values, query) => {
				apiGet.mockImplementation(() => Promise.resolve({ data: { data: [] } }));

				const { wrapper, insights } = mountEditor('+', {
					admin: true,
					dashboardKey: DASH_A,
					realStaging: true,
					realOptionsForm: true,
					fields: chartFields,
				});

				await flushPromises();

				await chooseType(wrapper, 'line-chart');
				await fill(wrapper, values);

				doneButton(wrapper).vm.$emit('click');
				await flushPromises();

				const staged = insights.edits.create[0]!;
				const options = staged.options as Record<string, any>;

				expect(earlierNamesIn(options)).toEqual([]);
				expect(queryFor(options)).toMatchObject({ query });

				await wrapper.setProps({ panelKey: staged.id });
				await flushPromises();

				expect(wrapper.findComponent(VForm).props('modelValue')).toEqual(options);
			}
		);
	});
});

describe('panel type picker', () => {
	function setWindowWidth(width: number) {
		Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
	}

	afterEach(() => {
		setWindowWidth(1024);
	});

	function settingsRow(wrapper: ReturnType<typeof mountEditor>['wrapper']) {
		return wrapper
			.find('.panel-settings')
			.attributes('style')
			?.match(/grid-row: (\d+)/)?.[1];
	}

	it('lists the panel types in the order given, each with its preview or its icon', async () => {
		const { wrapper } = mountEditor('+', { admin: true });
		await flushPromises();

		const tiles = wrapper.findAll('button.panel-type');

		expect(tiles.map((tile) => tile.find('v-text-overflow').attributes('text'))).toEqual([
			'Label',
			'Line Chart',
			'Metric',
			'Pie Chart',
		]);

		expect(tiles[0]!.find('.svg svg.label-preview').exists()).toBe(true);
		expect(tiles[1]!.find('img').attributes('src')).toBe('/previews/line-chart.png');
		expect(tiles[2]!.find('.fallback i').attributes('data-name')).toBe('functions');
	});

	it('chooses, switches and clears the type of a new panel, graying the other tiles', async () => {
		const { wrapper } = mountEditor('+', { admin: true });
		await flushPromises();

		const pressed = () => wrapper.findAll('button.panel-type').map((tile) => tile.attributes('aria-pressed'));

		expect(pressed()).toEqual(['false', 'false', 'false', 'false']);

		await chooseType(wrapper, 'metric');
		expect(activeTypes(wrapper)).toEqual(['Metric']);
		expect(pressed()).toEqual(['false', 'false', 'true', 'false']);
		expect(wrapper.findAll('button.panel-type.gray')).toHaveLength(3);

		await chooseType(wrapper, 'label');
		expect(activeTypes(wrapper)).toEqual(['Label']);
		expect(pressed()).toEqual(['true', 'false', 'false', 'false']);

		await chooseType(wrapper, 'label');
		expect(activeTypes(wrapper)).toEqual([]);
		expect(pressed()).toEqual(['false', 'false', 'false', 'false']);
		expect(wrapper.findAll('button.panel-type.gray')).toHaveLength(0);
	});

	it('shows no settings for a new panel until a type is chosen', async () => {
		const { wrapper } = mountEditor('+', { admin: true });
		await flushPromises();

		expect(wrapper.find('.panel-settings').exists()).toBe(false);
		expect(fieldByPlaceholder(wrapper, 'panel_name_placeholder')).toBeUndefined();

		await chooseType(wrapper, 'metric');

		expect(optionsField(wrapper).exists()).toBe(true);
		expect(fieldByPlaceholder(wrapper, 'panel_name_placeholder').exists()).toBe(true);
	});

	it.each([
		['a saved panel whose type the role cannot update', PANEL_A, [perm('update', ['name'])], 'Metric'],
		[
			'a new panel whose type comes from a preset the role cannot write',
			'+',
			[perm('create', ['name'], false, { type: 'metric', dashboard: DASH_A })],
			'Metric',
		],
	])('keeps the type of %s from clicks and keys', async (_name, panelKey, permissions, active) => {
		const { wrapper } = mountEditor(panelKey, { permissions, panels: [panelFixture()] });
		await flushPromises();

		const tile = typeTile(wrapper, 'label');

		expect(wrapper.findAll('button.panel-type').every((each) => each.attributes('disabled') !== undefined)).toBe(true);

		await tile.trigger('click');
		await tile.trigger('keydown', { key: 'Enter' });
		await tile.trigger('keyup', { key: ' ' });
		await flushPromises();

		expect(activeTypes(wrapper)).toEqual([active]);
	});

	it.each([
		[399, '4', '5'],
		[400, '3', '3'],
		[599, '3', '3'],
		[600, '2', '3'],
		[839, '2', '3'],
		[840, '2', '2'],
	])('opens the settings after the chosen row at a %ipx window', async (width, thirdRow, fourthRow) => {
		setWindowWidth(width);

		const { wrapper } = mountEditor('+', { admin: true });
		await flushPromises();

		await chooseType(wrapper, 'metric');
		expect(settingsRow(wrapper)).toBe(thirdRow);

		await chooseType(wrapper, 'pie-chart');
		expect(settingsRow(wrapper)).toBe(fourthRow);
	});

	it('moves the settings when the window is resized', async () => {
		setWindowWidth(1024);

		const { wrapper } = mountEditor('+', { admin: true });
		await flushPromises();

		await chooseType(wrapper, 'pie-chart');
		expect(settingsRow(wrapper)).toBe('2');

		setWindowWidth(500);
		window.dispatchEvent(new Event('resize'));
		await flushPromises();

		expect(settingsRow(wrapper)).toBe('3');
	});
});
