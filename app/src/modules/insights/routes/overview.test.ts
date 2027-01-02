import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { saveAs } from 'file-saver';
import { getActivePinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, type Component } from 'vue';
import { createI18n } from 'vue-i18n';
import RealCheckbox from '@/components/v-checkbox.vue';
import VError from '@/components/v-error.vue';
import RealTable from '@/components/v-table/v-table.vue';
import { useFieldsStore } from '@/stores/fields';
import { useInsightsStore } from '@/stores/insights';
import { useNotificationsStore } from '@/stores/notifications';
import { usePermissionsStore } from '@/stores/permissions';
import { useServerStore } from '@/stores/server';
import { useUserStore } from '@/stores/user';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import BasicImportSidebarDetail from '@/views/private/components/basic-import-sidebar-detail.vue';
import NotificationDialogs from '@/views/private/components/notification-dialogs.vue';
import NotificationsGroup from '@/views/private/components/notifications-group.vue';
import Overview from './overview.vue';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));

vi.mock('@/api', () => ({ default: api }));
vi.mock('@/router', () => ({ router: { push: vi.fn() } }));
vi.mock('@/utils/notify', () => ({ notify: vi.fn() }));
vi.mock('@/utils/unexpected-error', () => ({ unexpectedError: vi.fn() }));
vi.mock('file-saver', () => ({ saveAs: vi.fn() }));

enableAutoUnmount(afterEach);

const SALES = { id: 'd1', name: 'Sales', icon: 'paid', color: null, note: null };
const SUPPORT = { id: 'd2', name: 'support', icon: 'help', color: null, note: null };
const ARCHIVE = { id: 'd3', name: 'Archive', icon: 'inventory', color: null, note: null };

const deactivate = vi.fn();

const i18n = createI18n({
	legacy: false,
	locale: 'en-US',
	missingWarn: false,
	fallbackWarn: false,
	messages: {
		'en-US': {
			dashboard_copy_name: '{name} (copy)',
			item_create_success: 'Item Created | Items Created',
			unexpected_error: 'Unexpected Error',
			errors: { DASHBOARD_DUPLICATE_POST_COMMIT_FAILED: 'Copied, do not retry' },
			duplicate_dashboard_saved_cache: 'Cache guidance',
			duplicate_dashboard_saved_read: 'Read guidance',
			duplicate_dashboard_unknown_copy: 'Check with an administrator',
			batch_delete_confirm: 'none | Delete this one? | Delete these {count}?',
		},
	},
});

const VTable = defineComponent({
	name: 'VTable',
	props: { items: { type: Array as () => any[], default: () => [] }, modelValue: Array, sort: Object },
	emits: ['update:modelValue', 'update:sort', 'click:row'],
	template:
		'<div class="table"><div v-for="item in items" :key="item.id" :class="`row-${item.id}`"><slot name="item-append" :item="item" /></div></div>',
});

const VMenu = defineComponent({
	name: 'VMenu',
	setup: () => ({ deactivate }),
	template: '<div><slot name="activator" :toggle="() => {}" /><slot :deactivate="deactivate" /></div>',
});

const VListItem = defineComponent({
	name: 'VListItem',
	props: { disabled: Boolean },
	emits: ['click'],
	template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
});

const VButton = defineComponent({
	name: 'VButton',
	props: { disabled: Boolean, loading: Boolean },
	emits: ['click'],
	template: '<button :disabled="disabled" :data-loading="loading" @click="$emit(\'click\')"><slot /></button>',
});

const VDialog = defineComponent({
	name: 'VDialog',
	props: { modelValue: Boolean },
	emits: ['update:modelValue', 'esc'],
	template:
		'<div><slot name="activator" :on="() => $emit(\'update:modelValue\', true)" /><div v-if="modelValue" class="dialog"><slot /></div></div>',
});

const VInput = defineComponent({
	name: 'VInput',
	props: { modelValue: { type: String, default: null } },
	emits: ['update:modelValue'],
	template: '<input class="search" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
});

type Access = {
	admin?: boolean;
	granted?: string[];
	createFields?: string[];
	realTable?: boolean;
	realStores?: boolean;
};

function mountOverview(
	dashboards: Record<string, any>[],
	{ admin = false, granted, createFields = ['*'], realTable = false, realStores = false }: Access = {}
) {
	const pinia = createTestingPinia({ createSpy: vi.fn, stubActions: !realStores });
	setActivePinia(pinia);

	(useUserStore() as any).currentUser = { role: { id: 'role-1', admin_access: admin } };
	useServerStore().info.queryLimit = { default: 100, max: 100 };

	const allowed =
		granted ??
		['read', 'create', 'update', 'delete'].flatMap((action) => [
			`directus_dashboards.${action}`,
			`directus_panels.${action}`,
		]);

	const permissions = usePermissionsStore();

	vi.mocked(permissions.hasPermission).mockImplementation(
		(collection, action) => admin || allowed.includes(`${collection}.${action}`)
	);

	vi.mocked(permissions.getPermissionsForUser).mockImplementation((collection, action) =>
		collection === 'directus_dashboards' && action === 'create'
			? ({ fields: createFields } as any)
			: ({ fields: ['*'] } as any)
	);

	const store = useInsightsStore();
	store.dashboards = dashboards as any;

	const table: Record<string, Component | boolean> = realTable
		? { VTable: false, TableHeader: false, TableRow: false, draggable: false, 'v-checkbox': RealCheckbox }
		: { 'v-table': VTable };

	return mount(Overview, {
		shallow: true,
		global: {
			plugins: [i18n, pinia],
			components: realTable ? { VTable: RealTable } : {},
			stubs: {
				...table,
				'private-view': { template: '<div><slot name="actions" /><slot name="sidebar" /><slot /></div>' },
				'sidebar-detail': { template: '<section class="sidebar-detail"><slot /></section>' },
				'v-info': {
					props: ['title'],
					template: '<div class="info"><h1>{{ title }}</h1><slot /><slot name="append" /></div>',
				},
				'v-card': { template: '<div><slot /></div>' },
				'v-card-title': { template: '<h2><slot /></h2>' },
				'v-card-actions': { template: '<div><slot /></div>' },
				'v-list': { template: '<div><slot /></div>' },
				'v-progress-circular': { template: '<span class="spinner" />' },
				'v-menu': VMenu,
				'v-list-item': VListItem,
				'v-button': VButton,
				'v-dialog': VDialog,
				'v-input': VInput,
			},
			directives: { tooltip: {}, md: {} },
		},
	});
}

const names = (wrapper: ReturnType<typeof mountOverview>) =>
	(wrapper.findComponent(VTable).props('items') as { name: string }[]).map(({ name }) => name);

const rowItem = (wrapper: ReturnType<typeof mountOverview>, id: string, action: string) =>
	wrapper
		.find(`.row-${id}`)
		.findAll('button')
		.find((button) => button.classes().includes(action))!;

async function select(wrapper: ReturnType<typeof mountOverview>, ids: string[]) {
	wrapper.findComponent(VTable).vm.$emit('update:modelValue', ids);
	await flushPromises();
}

async function searchFor(wrapper: ReturnType<typeof mountOverview>, value: string) {
	await wrapper.find('input.search').setValue(value);
	await flushPromises();
}

beforeEach(() => {
	api.get.mockReset();
	api.post.mockReset();
	api.delete.mockReset();
	deactivate.mockClear();
	vi.mocked(notify).mockReset();
	vi.mocked(unexpectedError).mockReset();
	vi.mocked(saveAs).mockClear();
});

describe('search', () => {
	it('filters dashboards by name, ignoring case', async () => {
		const wrapper = mountOverview([SALES, SUPPORT, ARCHIVE]);

		await searchFor(wrapper, 'sal');
		expect(names(wrapper)).toEqual(['Sales']);

		await searchFor(wrapper, 'SUPPORT');
		expect(names(wrapper)).toEqual(['support']);
	});

	it('shows the no-results state for a search with no matches, and keeps the search', async () => {
		const wrapper = mountOverview([SALES]);

		await searchFor(wrapper, 'zzz');

		expect(wrapper.findComponent(VTable).exists()).toBe(false);
		expect(wrapper.find('.info h1').text()).toBe('no_results');
		expect(wrapper.find('input.search').exists()).toBe(true);
	});

	it('hides the search and offers to create one when there are no dashboards', () => {
		const wrapper = mountOverview([]);

		expect(wrapper.find('input.search').exists()).toBe(false);
		expect(wrapper.find('.info h1').text()).toBe('no_dashboards');
		expect(wrapper.find('.info').text()).toContain('create_dashboard');
	});

	it('acts only on the selected dashboards the search still shows', async () => {
		const wrapper = mountOverview([SALES, SUPPORT, ARCHIVE]);
		api.delete.mockResolvedValue({});

		await select(wrapper, ['d1', 'd2']);
		await searchFor(wrapper, 'sales');

		await wrapper.find('.action-delete').trigger('click');
		await flushPromises();

		expect(wrapper.find('.dialog h2').text()).toBe('Delete this one?');

		await wrapper.find('.dialog').findAll('button')[1]!.trigger('click');
		await flushPromises();

		expect(api.delete).toHaveBeenCalledWith('/dashboards', { data: ['d1'] });
	});

	it('hides the bulk actions when every selected dashboard is hidden by the search', async () => {
		const wrapper = mountOverview([SALES, SUPPORT]);

		await select(wrapper, ['d2']);
		await searchFor(wrapper, 'sales');

		expect(wrapper.find('.action-delete').exists()).toBe(false);
		expect(wrapper.find('.action-export').exists()).toBe(false);
	});

	it('keeps Select All in step with the rows the search shows, so one click selects the visible row', async () => {
		const wrapper = mountOverview([SALES, SUPPORT], { realTable: true });
		const header = () => wrapper.find('thead .v-checkbox');
		const rows = () => wrapper.findAll('tbody .v-checkbox');

		await rows()[0]!.trigger('click');
		await flushPromises();
		expect(rows().map((row) => row.attributes('aria-pressed'))).toEqual(['true', 'false']);

		await searchFor(wrapper, 'support');

		expect(header().attributes('aria-pressed')).toBe('false');
		expect(rows().map((row) => row.attributes('aria-pressed'))).toEqual(['false']);
		expect(wrapper.find('.action-delete').exists()).toBe(false);

		await header().trigger('click');
		await flushPromises();

		expect(header().attributes('aria-pressed')).toBe('true');
		expect(rows().map((row) => row.attributes('aria-pressed'))).toEqual(['true']);
		expect(wrapper.findComponent(RealTable).props('modelValue')).toEqual(['d2']);
	});
});

describe('sort', () => {
	it('sorts by name, reverses for descending, and returns to name order when cleared', async () => {
		const wrapper = mountOverview([SALES, SUPPORT, ARCHIVE]);

		expect(names(wrapper)).toEqual(['Archive', 'Sales', 'support']);

		wrapper.findComponent(VTable).vm.$emit('update:sort', { by: 'name', desc: true });
		await flushPromises();
		expect(names(wrapper)).toEqual(['support', 'Sales', 'Archive']);

		wrapper.findComponent(VTable).vm.$emit('update:sort', null);
		await flushPromises();
		expect(names(wrapper)).toEqual(['Archive', 'Sales', 'support']);
	});
});

describe('bulk delete', () => {
	it('confirms, deletes the selection in one request, clears it and refreshes', async () => {
		const wrapper = mountOverview([SALES, SUPPORT]);
		api.delete.mockResolvedValue({});

		await select(wrapper, ['d1', 'd2']);
		await wrapper.find('.action-delete').trigger('click');
		await flushPromises();

		expect(api.delete).not.toHaveBeenCalled();
		expect(wrapper.find('.dialog h2').text()).toBe('Delete these 2?');

		await wrapper.find('.dialog').findAll('button')[1]!.trigger('click');
		await flushPromises();

		expect(api.delete).toHaveBeenCalledTimes(1);
		expect(api.delete).toHaveBeenCalledWith('/dashboards', { data: ['d1', 'd2'] });
		expect(wrapper.findComponent(VTable).props('modelValue')).toEqual([]);
		expect(useInsightsStore().hydrate).toHaveBeenCalled();
	});

	it('keeps the selection and reports a failed delete', async () => {
		const wrapper = mountOverview([SALES]);
		const error = new Error('refused');
		api.delete.mockRejectedValue(error);

		await select(wrapper, ['d1']);
		await wrapper.find('.action-delete').trigger('click');
		await flushPromises();
		await wrapper.find('.dialog').findAll('button')[1]!.trigger('click');
		await flushPromises();

		expect(unexpectedError).toHaveBeenCalledWith(error);
		expect(wrapper.findComponent(VTable).props('modelValue')).toEqual(['d1']);
	});
});

describe('duplicate', () => {
	it.each([
		['an administrator', { admin: true }, { name: 'Sales (copy)' }],
		['a role that can write the name', { createFields: ['name', 'icon'] }, { name: 'Sales (copy)' }],
		['a role whose create grant leaves out the name', { createFields: ['icon'] }, {}],
	])(
		'posts to the duplicate endpoint for %s, naming the copy only when the name is writable',
		async (_name, access, body) => {
			api.post.mockResolvedValue({ status: 200, data: { data: { id: 'd9' } } });
			const wrapper = mountOverview([SALES], access);

			await rowItem(wrapper, 'd1', 'duplicate').trigger('click');
			await flushPromises();

			expect(api.post).toHaveBeenCalledWith('/dashboards/d1/duplicate', body);
		}
	);

	const wide = String.fromCodePoint(0x1d11e);

	it.each([
		['fits the column exactly', 'a'.repeat(248), true],
		['fits the column in characters, though not in UTF-16 units', wide.repeat(248), true],
		['would overflow the column by one character', 'a'.repeat(249), false],
	])('names the copy only when its whole translated name %s', async (_name, source, named) => {
		api.post.mockResolvedValue({ status: 200, data: { data: { id: 'd9' } } });
		const wrapper = mountOverview([{ ...SALES, name: source }], { admin: true });
		vi.mocked(useFieldsStore().getField).mockReturnValue({ schema: { max_length: 255 } } as any);

		await rowItem(wrapper, 'd1', 'duplicate').trigger('click');
		await flushPromises();

		expect(api.post).toHaveBeenCalledWith('/dashboards/d1/duplicate', named ? { name: `${source} (copy)` } : {});
	});

	async function duplicateSales(settle: (post: typeof api.post) => void, access: Access = {}) {
		settle(api.post);
		const wrapper = mountOverview([SALES], access);

		await rowItem(wrapper, 'd1', 'duplicate').trigger('click');
		await flushPromises();

		return wrapper;
	}

	const created = { title: 'Item Created' };

	it('confirms a copy answered with 200, then refreshes the list, clears the spinner and closes the menu', async () => {
		let resolve!: (value: unknown) => void;
		api.post.mockReturnValue(new Promise((done) => (resolve = done)));
		const wrapper = mountOverview([SALES]);

		await rowItem(wrapper, 'd1', 'duplicate').trigger('click');
		expect(wrapper.find('.row-d1 .spinner').exists()).toBe(true);

		resolve({ status: 200, data: { data: { id: 'd9', name: 'Sales (copy)' } } });
		await flushPromises();

		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith(created);
		expect(useInsightsStore().hydrate).toHaveBeenCalledTimes(1);
		expect(wrapper.find('.row-d1 .spinner').exists()).toBe(false);
		expect(deactivate).toHaveBeenCalledTimes(1);
	});

	it('confirms a copy the role can read only part of, even without its id', async () => {
		await duplicateSales((post) => post.mockResolvedValue({ status: 200, data: { data: { name: 'Sales (copy)' } } }));

		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith(created);
		expect(useInsightsStore().hydrate).toHaveBeenCalledTimes(1);
	});

	it('confirms a copy answered with 204 the same way', async () => {
		await duplicateSales((post) => post.mockResolvedValue({ status: 204, data: '' }));

		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith(created);
		expect(useInsightsStore().hydrate).toHaveBeenCalledTimes(1);
		expect(deactivate).toHaveBeenCalledTimes(1);
	});

	it('still confirms the copy when the refresh after it fails', async () => {
		api.get.mockRejectedValue(new Error('Network Error'));

		await duplicateSales((post) => post.mockResolvedValue({ status: 200, data: { data: { id: 'd9' } } }), {
			realStores: true,
		});

		expect(api.get).toHaveBeenCalled();
		expect(useInsightsStore().dashboards).toEqual([]);
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith(created);
	});

	it.each([
		['a 400', 400, 'INVALID_PAYLOAD', 'Would change the copy.'],
		['a 403', 403, 'FORBIDDEN', "You don't have permission to access this."],
	])(
		'reports a copy refused with %s through the standard error handler, without a refresh',
		async (_name, status, code, message) => {
			const error = { response: { status, data: { errors: [{ message, extensions: { code } }] } } };
			const wrapper = await duplicateSales((post) => post.mockRejectedValue(error));

			expect(api.post).toHaveBeenCalledTimes(1);
			expect(unexpectedError).toHaveBeenCalledTimes(1);
			expect(unexpectedError).toHaveBeenCalledWith(error);
			expect(notify).not.toHaveBeenCalled();
			expect(useInsightsStore().hydrate).not.toHaveBeenCalled();
			expect(wrapper.find('.row-d1 .spinner').exists()).toBe(false);
			expect(deactivate).toHaveBeenCalledTimes(1);
		}
	);

	const unknown = { title: 'Unexpected Error', text: 'Check with an administrator', type: 'warning', dialog: true };

	it.each([
		['a request that got no response', (post: typeof api.post) => post.mockRejectedValue(new Error('Network Error'))],
		[
			'a gateway timeout page',
			(post: typeof api.post) =>
				post.mockRejectedValue({ response: { status: 504, data: '<html>Gateway Timeout</html>' } }),
		],
		[
			'a server error',
			(post: typeof api.post) =>
				post.mockRejectedValue({
					response: {
						status: 500,
						data: { errors: [{ message: 'Internal', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] },
					},
				}),
		],
		[
			'a login page answered with 200',
			(post: typeof api.post) => post.mockResolvedValue({ status: 200, data: '<html>Sign in</html>' }),
		],
		[
			'a JSON body without a dashboard, answered with 200',
			(post: typeof api.post) => post.mockResolvedValue({ status: 200, data: { data: null } }),
		],
	])('warns that the copy may have been saved after %s, and refreshes once', async (_name, settle) => {
		const wrapper = await duplicateSales(settle);

		expect(api.post).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith(unknown);
		expect(unexpectedError).not.toHaveBeenCalled();
		expect(useInsightsStore().hydrate).toHaveBeenCalledTimes(1);
		expect(wrapper.find('.row-d1 .spinner').exists()).toBe(false);
		expect(deactivate).toHaveBeenCalledTimes(1);
	});

	it.each([
		['cache', 'Cache guidance'],
		['read', 'Read guidance'],
	])('keeps a warning with guidance after a %s failure past commit, and refreshes once', async (phase, text) => {
		await duplicateSales((post) =>
			post.mockRejectedValue({
				response: {
					status: 500,
					data: {
						errors: [
							{
								message: 'Saved',
								extensions: { code: 'DASHBOARD_DUPLICATE_POST_COMMIT_FAILED', committed: true, phase },
							},
						],
					},
				},
			})
		);

		expect(api.post).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith({ title: 'Copied, do not retry', text, type: 'warning', dialog: true });
		expect(useInsightsStore().hydrate).toHaveBeenCalledTimes(1);
		expect(deactivate).toHaveBeenCalledTimes(1);
	});
});

describe('what the user sees after a copy', () => {
	function mountNotices() {
		const global = {
			plugins: [i18n, getActivePinia()!],
			components: { VError },
			stubs: {
				'v-dialog': { template: '<div class="dialog"><slot /></div>' },
				'v-card': { template: '<div><slot /></div>' },
				'v-card-title': { template: '<h2><slot /></h2>' },
				'v-card-text': { template: '<p class="dialog-text"><slot /></p>' },
				'v-card-actions': { template: '<div><slot /></div>' },
				'v-button': VButton,
				'notification-item': false,
			},
			directives: { tooltip: {} },
		};

		return { dialogs: mount(NotificationDialogs, { global }), snackbars: mount(NotificationsGroup, { global }) };
	}

	async function duplicateWith(settle: (post: typeof api.post) => void) {
		const actual = await vi.importActual<typeof import('@/utils/unexpected-error')>('@/utils/unexpected-error');

		vi.mocked(notify).mockImplementation((notice) => useNotificationsStore().add(notice));
		vi.mocked(unexpectedError).mockImplementation(actual.unexpectedError);
		api.get.mockResolvedValue({ data: { data: [] } });
		settle(api.post);

		const wrapper = mountOverview([SALES], { realStores: true });
		const notices = mountNotices();

		await rowItem(wrapper, 'd1', 'duplicate').trigger('click');
		await flushPromises();

		return notices;
	}

	it('shows a confirmed copy as a brief notice', async () => {
		const { dialogs, snackbars } = await duplicateWith((post) =>
			post.mockResolvedValue({ status: 200, data: { data: { id: 'd9' } } })
		);

		expect(snackbars.text()).toContain('Item Created');
		expect(dialogs.find('.dialog').exists()).toBe(false);
	});

	it.each([
		[
			'a refused copy, with the server reason',
			(post: typeof api.post) =>
				post.mockRejectedValue({
					response: {
						status: 400,
						data: { errors: [{ message: 'Would change the copy.', extensions: { code: 'INVALID_PAYLOAD' } }] },
					},
				}),
			'Invalid payload',
			'[INVALID_PAYLOAD] Would change the copy.',
		],
		[
			'an unknown outcome, with the advice to check with an administrator',
			(post: typeof api.post) => post.mockRejectedValue({ response: { status: 504, data: '<html>Timeout</html>' } }),
			'Unexpected Error',
			'Check with an administrator',
		],
		[
			'a failed cache purge after the copy was saved, with the recovery guidance',
			(post: typeof api.post) =>
				post.mockRejectedValue({
					response: {
						status: 500,
						data: {
							errors: [
								{
									message: 'Saved',
									extensions: { code: 'DASHBOARD_DUPLICATE_POST_COMMIT_FAILED', committed: true, phase: 'cache' },
								},
							],
						},
					},
				}),
			'Copied, do not retry',
			'Cache guidance',
		],
	])('shows %s until the user dismisses it', async (_name, settle, title, text) => {
		const { dialogs, snackbars } = await duplicateWith(settle);

		expect(dialogs.find('h2').text()).toBe(title);
		expect(dialogs.find('.dialog-text').text()).toBe(text);
		expect(snackbars.text()).toBe('');

		await dialogs.find('button').trigger('click');

		expect(dialogs.find('.dialog').exists()).toBe(false);
	});
});

describe('export', () => {
	it('saves the joined dashboards and panels it read, with no ids and no token anywhere', async () => {
		api.get.mockImplementation(async (url: string, { params }: { params: Record<string, any> }) => {
			if (params.page > 1) return { data: { data: [] } };
			if (url === '/dashboards') return { data: { data: [{ ...SALES, user_created: 'u1' }] } };
			return {
				data: {
					data: [
						{
							id: 'p1',
							dashboard: 'd1',
							type: 'label',
							position_x: 1,
							position_y: 1,
							width: 6,
							height: 4,
							options: { text: 'Hi' },
						},
					],
				},
			};
		});

		const wrapper = mountOverview([SALES]);

		await rowItem(wrapper, 'd1', 'export').trigger('click');
		await flushPromises();

		const [file] = vi.mocked(saveAs).mock.calls[0]! as [Blob, string];
		const text = await file.text();

		expect(JSON.parse(text)).toEqual([
			expect.objectContaining({
				name: 'Sales',
				panels: [expect.objectContaining({ type: 'label', options: { text: 'Hi' } })],
			}),
		]);

		expect(text).not.toMatch(/"id"|"dashboard"|"user_created"|access_token/);
		expect(JSON.stringify(api.get.mock.calls)).not.toContain('access_token');
		expect(deactivate).toHaveBeenCalledTimes(1);
	});

	it('exports only the selected dashboards the search still shows', async () => {
		api.get.mockImplementation(async (url: string, { params }: { params: Record<string, any> }) =>
			params.page > 1 || url !== '/dashboards' ? { data: { data: [] } } : { data: { data: [SALES, SUPPORT] } }
		);

		const wrapper = mountOverview([SALES, SUPPORT, ARCHIVE]);

		await select(wrapper, ['d1', 'd2', 'd3']);
		await searchFor(wrapper, 's');

		expect(names(wrapper)).toEqual(['Sales', 'support']);

		await wrapper.find('.action-export').trigger('click');
		await flushPromises();

		expect(api.get.mock.calls[0]![1].params.filter).toEqual({ id: { _in: ['d1', 'd2'] } });

		const [file] = vi.mocked(saveAs).mock.calls[0]! as [Blob, string];
		expect(JSON.parse(await file.text()).map(({ name }: { name: string }) => name)).toEqual(['Sales', 'support']);
	});
});

describe('gates', () => {
	const readOnly = ['directus_dashboards.read', 'directus_panels.read'];

	it('disables duplicate and create for a role that cannot create dashboards', () => {
		const wrapper = mountOverview([SALES], { granted: readOnly });

		expect(rowItem(wrapper, 'd1', 'duplicate').attributes('disabled')).toBeDefined();
		expect(rowItem(wrapper, 'd1', 'export').attributes('disabled')).toBeUndefined();
	});

	it('disables export for a role that can read dashboards but not panels', async () => {
		const wrapper = mountOverview([SALES], { granted: ['directus_dashboards.read', 'directus_dashboards.delete'] });

		await select(wrapper, ['d1']);

		expect(rowItem(wrapper, 'd1', 'export').attributes('disabled')).toBeDefined();
		expect(wrapper.find('.action-export').attributes('disabled')).toBeDefined();
	});

	it('disables edit and both deletes for a role that can only read', async () => {
		const wrapper = mountOverview([SALES], { granted: readOnly });

		await select(wrapper, ['d1']);

		expect(rowItem(wrapper, 'd1', 'warning').attributes('disabled')).toBeDefined();
		expect(rowItem(wrapper, 'd1', 'danger').attributes('disabled')).toBeDefined();
		expect(wrapper.find('.action-delete').attributes('disabled')).toBeDefined();
	});

	it('offers import to an administrator only, as the import endpoint allows for system collections', () => {
		expect(mountOverview([SALES], { admin: true }).findComponent(BasicImportSidebarDetail).exists()).toBe(true);
		expect(mountOverview([SALES]).findComponent(BasicImportSidebarDetail).exists()).toBe(false);
	});
});
