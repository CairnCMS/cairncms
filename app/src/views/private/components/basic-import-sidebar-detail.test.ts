import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { createI18n } from 'vue-i18n';
import { usePermissionsStore } from '@/stores/permissions';
import { useUserStore } from '@/stores/user';
import { notify } from '@/utils/notify';
import { unexpectedError } from '@/utils/unexpected-error';
import BasicImportSidebarDetail from './basic-import-sidebar-detail.vue';

const apiPost = vi.fn();

vi.mock('@/api', () => ({
	default: { post: (path: string, body?: unknown, config?: unknown) => apiPost(path, body, config) },
}));

vi.mock('@/utils/notify', () => ({ notify: vi.fn() }));
vi.mock('@/utils/unexpected-error', () => ({ unexpectedError: vi.fn() }));

enableAutoUnmount(afterEach);

const i18n = createI18n({
	legacy: false,
	locale: 'en-US',
	missingWarn: false,
	fallbackWarn: false,
	messages: {
		'en-US': {
			errors: { INVALID_PAYLOAD: 'The file has invalid data' },
			import_data_error: 'Import failed',
			import_data_success: 'Imported {filename}',
		},
	},
});

const VButton = defineComponent({
	name: 'VButton',
	props: { disabled: { type: Boolean, default: false } },
	emits: ['click'],
	template: '<button class="import" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
});

type Access = { admin?: boolean; actions?: string[] };

function mountImport(collection: string, { admin = false, actions = ['create', 'update'] }: Access = {}) {
	const pinia = createTestingPinia({ createSpy: vi.fn });
	setActivePinia(pinia);

	(useUserStore() as any).currentUser = { role: { id: 'role-1', admin_access: admin } };

	vi.mocked(usePermissionsStore().hasPermission).mockImplementation(
		(permissionCollection, action) => admin || (permissionCollection === collection && actions.includes(action))
	);

	return mount(BasicImportSidebarDetail, {
		props: { collection },
		global: {
			plugins: [i18n, pinia],
			stubs: {
				'v-button': VButton,
				'v-input': { template: '<div><slot name="prepend" /><slot name="input" /><slot name="append" /></div>' },
				'v-icon': { template: '<i />' },
				'v-progress-linear': { template: '<div />' },
			},
			directives: { tooltip: {} },
		},
	});
}

async function chooseFile(wrapper: ReturnType<typeof mountImport>, file: File) {
	const input = wrapper.find('input[type="file"]');
	Object.defineProperty(input.element, 'files', { value: { length: 1, item: () => file }, configurable: true });
	await input.trigger('change');
}

const file = () => new File(['[{"name":"Sales"}]'], 'dashboards.json', { type: 'application/json' });

beforeEach(() => {
	apiPost.mockReset();
	vi.mocked(notify).mockClear();
	vi.mocked(unexpectedError).mockClear();
});

describe('who can import', () => {
	it.each([
		['an administrator, on a system collection', 'directus_dashboards', { admin: true, actions: [] }, true],
		['a user who can create and update a system collection', 'directus_dashboards', {}, false],
		['a user who can create and update', 'articles', {}, true],
		['a user who can only create', 'articles', { actions: ['create'] }, false],
		['a user who can only update', 'articles', { actions: ['update'] }, false],
	])('%s', (_name, collection, access, shown) => {
		expect(mountImport(collection, access).find('input[type="file"]').exists()).toBe(shown);
	});
});

describe('importing a file', () => {
	it('posts the chosen file to the import endpoint, then refreshes, confirms and clears the choice', async () => {
		apiPost.mockResolvedValue({});
		const wrapper = mountImport('articles');
		const chosen = file();

		expect(wrapper.find('button.import').attributes('disabled')).toBeDefined();

		await chooseFile(wrapper, chosen);
		await wrapper.find('button.import').trigger('click');
		await flushPromises();

		const [path, body] = apiPost.mock.calls[0]!;
		const sent = (body as FormData).get('file') as File;

		expect(apiPost).toHaveBeenCalledTimes(1);
		expect(path).toBe('/utils/import/articles');
		expect(sent.name).toBe(chosen.name);
		expect(await sent.text()).toBe(await chosen.text());
		expect(wrapper.emitted('refresh')).toHaveLength(1);
		expect(notify).toHaveBeenCalledWith({ title: 'Imported dashboards.json' });
		expect(wrapper.find('button.import').attributes('disabled')).toBeDefined();
	});

	it.each([
		['the translated message for a known error code', 'INVALID_PAYLOAD', 'The file has invalid data'],
		['the generic message for an unknown error code', 'SOMETHING_NEW', 'Import failed'],
	])('shows %s, and does not refresh', async (_name, code, title) => {
		apiPost.mockRejectedValue({ response: { data: { errors: [{ extensions: { code } }] } } });
		const wrapper = mountImport('articles');

		await chooseFile(wrapper, file());
		await wrapper.find('button.import').trigger('click');
		await flushPromises();

		expect(notify).toHaveBeenCalledWith({ title, type: 'error' });
		expect(unexpectedError).not.toHaveBeenCalled();
		expect(wrapper.emitted('refresh')).toBeUndefined();
	});

	it('also reports an internal server error as unexpected', async () => {
		const error = { response: { data: { errors: [{ extensions: { code: 'INTERNAL_SERVER_ERROR' } }] } } };
		apiPost.mockRejectedValue(error);
		const wrapper = mountImport('articles');

		await chooseFile(wrapper, file());
		await wrapper.find('button.import').trigger('click');
		await flushPromises();

		expect(notify).toHaveBeenCalledWith({ title: 'Import failed', type: 'error' });
		expect(unexpectedError).toHaveBeenCalledWith(error);
	});
});
