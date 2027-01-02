import { createTestingPinia } from '@pinia/testing';
import { useHead } from '@unhead/vue';
import { createHead, renderDOMHead } from '@unhead/vue/client';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { createI18n } from 'vue-i18n';
import { useServerStore } from '@/stores/server';
import App from './app.vue';

vi.mock('@/composables/use-system', () => ({ useSystem: vi.fn() }));
vi.mock('@/utils/set-favicon', () => ({ setFavicon: vi.fn() }));

vi.mock('./idle', async (importOriginal) => ({
	...(await importOriginal<typeof import('./idle')>()),
	startIdleTracking: vi.fn(),
	stopIdleTracking: vi.fn(),
}));

enableAutoUnmount(afterEach);

const pageTitle = ref<string | null>(null);

const Page = defineComponent({
	setup() {
		useHead(() => ({ title: pageTitle.value }));
		return () => null;
	},
});

type Head = ReturnType<typeof createHead>;

async function settle(head: Head) {
	await flushPromises();
	await renderDOMHead(head);
}

async function mountApp(projectName: string | null) {
	const pinia = createTestingPinia({ createSpy: vi.fn });
	setActivePinia(pinia);

	useServerStore().info.project = { project_name: projectName } as NonNullable<
		ReturnType<typeof useServerStore>['info']['project']
	>;

	const head = createHead();

	mount(App, {
		global: {
			plugins: [createI18n({ legacy: false }), pinia, head],
			stubs: {
				'router-view': Page,
				'v-progress-circular': true,
				'v-info': true,
				'v-error': true,
				teleport: true,
			},
		},
	});

	await settle(head);

	return head;
}

beforeEach(() => {
	pageTitle.value = null;
	document.title = '';
});

describe('document title', () => {
	it('shows the project name on a page with no title', async () => {
		await mountApp('Acme');

		expect(document.title).toBe('Acme');
	});

	it('adds the project name after the page title', async () => {
		pageTitle.value = 'Articles';
		await mountApp('Acme');

		expect(document.title).toBe('Articles · Acme');
	});

	it('falls back to CairnCMS when the project has no name', async () => {
		pageTitle.value = 'Articles';
		await mountApp(null);

		expect(document.title).toBe('Articles · CairnCMS');
	});

	it('keeps a single project name after two renames', async () => {
		pageTitle.value = 'Articles';
		const head = await mountApp('Acme');

		useServerStore().info.project!.project_name = 'Acme 2';
		await settle(head);

		useServerStore().info.project!.project_name = 'Acme 3';
		await settle(head);

		expect(document.title).toBe('Articles · Acme 3');
	});

	it('shows only the project name after moving to a page with no title', async () => {
		pageTitle.value = 'Articles';
		const head = await mountApp('Acme');

		pageTitle.value = null;
		await settle(head);

		expect(document.title).toBe('Acme');
	});
});
