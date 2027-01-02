import { createTestingPinia } from '@pinia/testing';
import type { User } from '@cairncms/types';
import { useHead } from '@unhead/vue';
import { createHead, renderDOMHead } from '@unhead/vue/client';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { Window as HappyDOMWindow } from 'happy-dom';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { createI18n } from 'vue-i18n';
import { useServerStore } from '@/stores/server';
import { useUserStore } from '@/stores/user';
import App from './app.vue';

const { prefersDark } = await vi.hoisted(async () => {
	const { ref } = await import('vue');
	return { prefersDark: ref(false) };
});

vi.mock('@vueuse/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@vueuse/core')>()),
	usePreferredDark: () => prefersDark,
}));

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

const brandTokens = `
body.light { --brand-default: #c8552e; }
body.dark { --brand-default: #e58352; }
@media (prefers-color-scheme: light) { body.auto { --brand-default: #c8552e; } }
@media (prefers-color-scheme: dark) { body.auto { --brand-default: #e58352; } }
`;

const tokenSheet = document.createElement('style');

/**
 * Switches the operating system's color scheme. happy-dom keeps computed styles until a stylesheet
 * or the DOM changes, so the token stylesheet is rewritten to restyle the page as a browser would.
 */
function setColorScheme(scheme: 'light' | 'dark') {
	(window as unknown as HappyDOMWindow).happyDOM.settings.device.prefersColorScheme = scheme;
	tokenSheet.textContent = brandTokens;
	prefersDark.value = scheme === 'dark';
}

function themeColors() {
	return [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => meta.getAttribute('content'));
}

type AppOptions = { projectColor?: string | null; theme?: string | null };

async function mountApp(projectName: string | null, options: AppOptions = {}) {
	const pinia = createTestingPinia({ createSpy: vi.fn });
	setActivePinia(pinia);

	useServerStore().info.project = {
		project_name: projectName,
		project_color: options.projectColor ?? null,
	} as NonNullable<ReturnType<typeof useServerStore>['info']['project']>;

	useUserStore().currentUser = { id: 'u1', theme: options.theme ?? null } as User;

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
	document.head.replaceChildren(tokenSheet);
	document.title = '';
	setColorScheme('light');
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

describe('browser theme color', () => {
	it('uses the project color in any appearance', async () => {
		await mountApp('Acme', { projectColor: '#6644ff', theme: 'dark' });

		expect(themeColors()).toEqual(['#6644ff']);
	});

	it.each([
		['light', '#c8552e'],
		['dark', '#e58352'],
	])('falls back to the brand color in %s mode', async (theme, color) => {
		await mountApp('Acme', { theme });

		expect(themeColors()).toEqual([color]);
	});

	it.each(['auto', null])('follows the operating system when the appearance is %s', async (theme) => {
		const head = await mountApp('Acme', { theme });

		expect(themeColors()).toEqual(['#c8552e']);

		setColorScheme('dark');
		await settle(head);

		expect(themeColors()).toEqual(['#e58352']);
	});

	it('updates when the user changes appearance', async () => {
		const head = await mountApp('Acme', { theme: 'light' });

		(useUserStore().currentUser as User).theme = 'dark';
		await settle(head);

		expect(themeColors()).toEqual(['#e58352']);
	});

	it('keeps the project color when the user changes appearance', async () => {
		const head = await mountApp('Acme', { projectColor: '#6644ff', theme: 'light' });

		(useUserStore().currentUser as User).theme = 'dark';
		await settle(head);

		expect(themeColors()).toEqual(['#6644ff']);
	});

	it('returns to the brand color when the project color is cleared', async () => {
		const head = await mountApp('Acme', { projectColor: '#6644ff', theme: 'light' });

		useServerStore().info.project!.project_color = null;
		await settle(head);

		expect(themeColors()).toEqual(['#c8552e']);
	});

	it('sets no Windows tile color', async () => {
		await mountApp('Acme', { projectColor: '#6644ff' });

		expect(document.querySelector('meta[name="msapplication-TileColor"]')).toBeNull();
	});
});
