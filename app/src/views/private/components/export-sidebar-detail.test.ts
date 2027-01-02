import { STORES_INJECT } from '@cairncms/constants';
import type { RawField } from '@cairncms/types';
import { createTestingPinia } from '@pinia/testing';
import { config, flushPromises, shallowMount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { defineComponent, nextTick } from 'vue';
import { createI18n } from 'vue-i18n';
import { usePermissionsStore } from '@/stores/permissions';
import { useServerStore } from '@/stores/server';
import { useUserStore } from '@/stores/user';
import { downloadLocalExport } from '@/utils/download-local-export';
import BasicImportSidebarDetail from './basic-import-sidebar-detail.vue';
import ExportSidebarDetail from './export-sidebar-detail.vue';

const apiGet = vi.fn();
const apiPost = vi.fn();

vi.mock('@/api', () => ({
	default: {
		get: (path: string, requestConfig?: { params?: unknown }) => apiGet(path, requestConfig),
		post: (path: string, body?: unknown) => apiPost(path, body),
	},
}));

vi.mock('@/utils/download-local-export', () => ({
	downloadLocalExport: vi.fn(),
}));

const i18n = createI18n({ legacy: false });

const idField = {
	collection: 'articles',
	field: 'id',
	type: 'integer',
	name: 'id',
	schema: { is_primary_key: true },
	meta: {},
} satisfies RawField;

const drawerPassthrough = {
	template: '<div><slot /><slot name="actions" /></div>',
};

const selectPassthrough = defineComponent({
	name: 'VSelect',
	props: {
		modelValue: { type: [String, Number], default: undefined },
		items: { type: Array as () => { value: string; text: string }[], default: undefined },
		disabled: { type: Boolean, default: false },
	},
	emits: ['update:modelValue'],
	template: '<div />',
});

type ExportSidebarProps = Partial<InstanceType<typeof ExportSidebarDetail>['$props']>;

const importFormStubs = {
	BasicImportSidebarDetail: false,
	'v-input': { template: '<div><slot name="prepend" /><slot name="input" /><slot name="append" /></div>' },
	'v-button': {
		props: { disabled: { type: Boolean, default: false } },
		emits: ['click'],
		template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
	},
};

function mountExportSidebar(
	props: ExportSidebarProps = {},
	queryLimit?: { default: number; max: number },
	importInto?: string[]
) {
	const pinia = createTestingPinia({ createSpy: vi.fn });
	setActivePinia(pinia);

	if (queryLimit) {
		useServerStore().info.queryLimit = queryLimit;
	}

	if (importInto) {
		(useUserStore() as any).currentUser = { role: { id: 'role-1', admin_access: false } };

		vi.mocked(usePermissionsStore().hasPermission).mockImplementation((collection) => importInto.includes(collection));
	}

	return shallowMount(ExportSidebarDetail, {
		props: { collection: 'articles', ...props },
		global: {
			plugins: [i18n, pinia],
			components: { VDrawer: drawerPassthrough, VSelect: selectPassthrough },
			stubs: { VDrawer: false, VSelect: false, ...(importInto ? importFormStubs : {}) },
			directives: { tooltip: {} },
			provide: {
				[STORES_INJECT]: {
					useCollectionsStore: () => ({ collections: [] }),
					useFieldsStore: () => ({ getFieldsForCollectionSorted: () => [idField] }),
				},
			},
		},
	});
}

function countRequests() {
	return apiGet.mock.calls.filter(([path]) => path === '/items/articles');
}

function locationSelect(wrapper: ReturnType<typeof mountExportSidebar>) {
	return wrapper.findAllComponents(selectPassthrough).find((select) => {
		return select.props('items')?.[0]?.value === 'download';
	});
}

function noticeType(wrapper: ReturnType<typeof mountExportSidebar>) {
	return wrapper.find('v-notice.full').attributes('type');
}

async function openDialog(wrapper: ReturnType<typeof mountExportSidebar>) {
	const exportButton = wrapper.findAll('v-button').find((button) => {
		return button.text().includes('export_items');
	});

	expect(exportButton).toBeDefined();
	await exportButton!.trigger('click');
	await flushPromises();
}

async function startExport(wrapper: ReturnType<typeof mountExportSidebar>) {
	const startButton = wrapper.findAll('v-button').find((button) => {
		return button.find('v-icon').exists();
	});

	expect(startButton).toBeDefined();
	await startButton!.trigger('click');
	await flushPromises();
}

beforeAll(() => {
	config.global.renderStubDefaultSlot = true;
});

afterAll(() => {
	config.global.renderStubDefaultSlot = false;
});

afterEach(() => {
	apiGet.mockReset();
	apiPost.mockReset();
	vi.mocked(downloadLocalExport).mockReset();
	vi.useRealTimers();
});

describe('export sidebar item count fetching', () => {
	test('does not fetch the item count before the export dialog opens', async () => {
		vi.useFakeTimers();
		apiGet.mockResolvedValue({ data: { data: [] } });

		mountExportSidebar();
		await flushPromises();
		vi.advanceTimersByTime(300);
		await flushPromises();

		expect(countRequests()).toHaveLength(0);
	});

	test('opening the dialog fetches the count with exactly the search, filter, and aggregate params', async () => {
		vi.useFakeTimers();
		apiGet.mockResolvedValue({ data: { data: [{ countDistinct: { id: 15 } }] } });

		const wrapper = mountExportSidebar({
			search: 'needle',
			filter: { status: { _eq: 'published' } },
		});

		await flushPromises();
		await openDialog(wrapper);

		vi.advanceTimersByTime(300);
		await flushPromises();

		const requests = countRequests();

		expect(requests).toHaveLength(1);

		expect(requests[0][1].params).toEqual({
			search: 'needle',
			filter: { status: { _eq: 'published' } },
			aggregate: { countDistinct: ['id'] },
		});
	});

	test('changing the search refetches the count once after the debounce window', async () => {
		vi.useFakeTimers();
		apiGet.mockResolvedValue({ data: { data: [{ countDistinct: { id: 15 } }] } });

		const wrapper = mountExportSidebar();
		await flushPromises();

		await wrapper.setProps({ search: 'needle' });
		vi.advanceTimersByTime(300);
		await flushPromises();

		const requests = countRequests();

		expect(requests).toHaveLength(1);
		expect(requests[0][1].params.search).toBe('needle');
	});

	test('collapses rapid changes while the dialog is open into one request with the latest value', async () => {
		vi.useFakeTimers();
		apiGet.mockResolvedValue({ data: { data: [{ countDistinct: { id: 15 } }] } });

		const wrapper = mountExportSidebar();
		await flushPromises();
		await openDialog(wrapper);

		vi.advanceTimersByTime(300);
		await flushPromises();
		apiGet.mockClear();

		await wrapper.setProps({ search: 'first' });
		vi.advanceTimersByTime(100);
		await wrapper.setProps({ search: 'updated' });
		vi.advanceTimersByTime(300);
		await flushPromises();

		const requests = countRequests();

		expect(requests).toHaveLength(1);
		expect(requests[0][1].params.search).toBe('updated');
	});
});

describe('export sidebar query limit forcing', () => {
	test.each(['download', 'files'])(
		'a projected export above the maximum locks the location and restores %s on unlock',
		async (priorLocation) => {
			const wrapper = mountExportSidebar({ layoutQuery: { limit: 5 } }, { default: 25, max: 10 });
			await flushPromises();

			if (priorLocation === 'files') {
				locationSelect(wrapper)!.vm.$emit('update:modelValue', 'files');
				await flushPromises();
			}

			expect(noticeType(wrapper)).toBe('normal');
			expect(locationSelect(wrapper)!.props('modelValue')).toBe(priorLocation);

			await wrapper.setProps({ layoutQuery: { limit: -1 } });
			await flushPromises();

			expect(noticeType(wrapper)).toBe('warning');
			expect(locationSelect(wrapper)!.props('modelValue')).toBe('files');
			expect(locationSelect(wrapper)!.props('disabled')).toBe(true);

			await wrapper.setProps({ layoutQuery: { limit: 5 } });
			await flushPromises();

			expect(noticeType(wrapper)).toBe('normal');
			expect(locationSelect(wrapper)!.props('modelValue')).toBe(priorLocation);
			expect(locationSelect(wrapper)!.props('disabled')).toBe(false);
		}
	);

	test('starting a forced export posts the unlimited query to the file library endpoint', async () => {
		apiGet.mockResolvedValue({ data: { data: [{ countDistinct: { id: 15 } }] } });
		apiPost.mockResolvedValue({});

		const wrapper = mountExportSidebar({ layoutQuery: { limit: -1 } }, { default: 25, max: 10 });
		await flushPromises();
		await openDialog(wrapper);
		await startExport(wrapper);

		expect(apiPost).toHaveBeenCalledTimes(1);
		expect(apiPost.mock.calls[0][0]).toBe('/utils/export/articles');
		expect(apiPost.mock.calls[0][1].query.limit).toBe(-1);
		expect(downloadLocalExport).not.toHaveBeenCalled();
	});

	test('starting an unforced export downloads locally with the settings and the configured maximum', async () => {
		apiGet.mockResolvedValue({ data: { data: [{ countDistinct: { id: 15 } }] } });

		const wrapper = mountExportSidebar({ layoutQuery: { limit: 5 } }, { default: 25, max: 10 });
		await flushPromises();
		await openDialog(wrapper);
		await startExport(wrapper);

		expect(downloadLocalExport).toHaveBeenCalledTimes(1);

		const call = vi.mocked(downloadLocalExport).mock.calls[0];

		expect(call[0]).toBe('articles');
		expect(call[1]).toBe('csv');
		expect(call[2]).toMatchObject({ limit: 5 });
		expect(call[3]).toBe(10);
		expect(apiPost).not.toHaveBeenCalled();
	});
});

describe('export sidebar import', () => {
	test('imports through the shared import form for a user who can import, and passes its refresh on', async () => {
		const wrapper = mountExportSidebar();
		(useUserStore() as any).currentUser = { role: { id: 'role-1', admin_access: true } };
		await nextTick();

		const form = wrapper.findComponent(BasicImportSidebarDetail);

		expect(form.exists()).toBe(true);
		expect(form.props('collection')).toBe('articles');
		expect(form.element.nextElementSibling?.tagName).toBe('V-DIVIDER');

		form.vm.$emit('refresh');

		expect(wrapper.emitted('refresh')).toHaveLength(1);
	});

	test('shows no import controls or divider to a user who cannot import', () => {
		const wrapper = mountExportSidebar({}, undefined, []);

		expect(wrapper.find('input[type="file"]').exists()).toBe(false);
		expect(importDivider(wrapper)).toBe(false);
	});

	const importDivider = (wrapper: ReturnType<typeof mountExportSidebar>) =>
		Array.from(wrapper.find('.fields').element.children).some((child) => child.tagName === 'V-DIVIDER');

	const importable = ['articles', 'products'];
	const chosen = () => new File(['[{"title":"Hello"}]'], 'article.json', { type: 'application/json' });

	async function chooseFile(wrapper: ReturnType<typeof mountExportSidebar>) {
		const input = wrapper.find('input[type="file"]');
		const file = chosen();
		Object.defineProperty(input.element, 'files', { value: { length: 1, item: () => file }, configurable: true });
		await input.trigger('change');
	}

	const importButton = (wrapper: ReturnType<typeof mountExportSidebar>) =>
		wrapper.findAll('button').find((button) => button.text().includes('import_data_button'))!;

	const imported = () => apiPost.mock.calls.map(([path]) => path);

	test('keeps a running import through a switch to a collection the user cannot import into, and back', async () => {
		let finish!: (value: unknown) => void;
		apiPost.mockReturnValue(new Promise((resolve) => (finish = resolve)));
		const wrapper = mountExportSidebar({}, undefined, importable);

		await chooseFile(wrapper);
		await importButton(wrapper).trigger('click');

		await wrapper.setProps({ collection: 'categories' });

		expect(wrapper.find('.uploading').exists()).toBe(false);
		expect(wrapper.find('input[type="file"]').exists()).toBe(false);
		expect(importDivider(wrapper)).toBe(false);

		await wrapper.setProps({ collection: 'articles' });

		expect(wrapper.find('.uploading').exists()).toBe(true);
		expect(wrapper.find('input[type="file"]').exists()).toBe(false);
		expect(importDivider(wrapper)).toBe(true);

		finish({});
		await flushPromises();

		expect(imported()).toEqual(['/utils/import/articles']);
		expect(wrapper.emitted('refresh')).toHaveLength(1);
	});

	test('leaves no file ready for another collection after an import that fails once the user has moved on', async () => {
		let fail!: (reason: unknown) => void;
		apiPost.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject))).mockResolvedValue({});
		const wrapper = mountExportSidebar({}, undefined, importable);

		await chooseFile(wrapper);
		await importButton(wrapper).trigger('click');

		await wrapper.setProps({ collection: 'categories' });
		await wrapper.setProps({ collection: 'products' });

		fail({ response: { status: 400, data: { errors: [{ extensions: { code: 'INVALID_PAYLOAD' } }] } } });
		await flushPromises();

		expect(wrapper.find('input[type="file"]').exists()).toBe(true);
		expect(importButton(wrapper).attributes('disabled')).toBeDefined();

		await importButton(wrapper).trigger('click');
		await flushPromises();

		expect(imported()).toEqual(['/utils/import/articles']);
	});

	test('keeps the chosen file after a failed import, so the user can retry on the same collection', async () => {
		apiPost
			.mockRejectedValueOnce({
				response: { status: 400, data: { errors: [{ extensions: { code: 'INVALID_PAYLOAD' } }] } },
			})
			.mockResolvedValue({});

		const wrapper = mountExportSidebar({}, undefined, importable);

		await chooseFile(wrapper);
		await importButton(wrapper).trigger('click');
		await flushPromises();

		expect(importButton(wrapper).attributes('disabled')).toBeUndefined();

		await importButton(wrapper).trigger('click');
		await flushPromises();

		expect(imported()).toEqual(['/utils/import/articles', '/utils/import/articles']);
		expect(((apiPost.mock.calls[1]![1] as FormData).get('file') as File).name).toBe('article.json');
		expect(wrapper.emitted('refresh')).toHaveLength(1);
	});
});
