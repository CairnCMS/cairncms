import { createTestingPinia } from '@pinia/testing';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { useCollectionsStore } from '@/stores/collections';
import NotificationsDrawer from './notifications-drawer.vue';

const push = vi.fn();
const stored = vi.hoisted(() => ({ row: {} as Record<string, unknown> }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push }),
}));

vi.mock('@/api', () => ({
	default: {
		get: vi.fn(async (_path: string, config: { params: { fields: string[] } }) => ({
			data: { data: [Object.fromEntries(config.params.fields.map((field) => [field, stored.row[field]]))] },
		})),
		patch: vi.fn(),
	},
}));

const i18n = createI18n({ legacy: false, missingWarn: false, fallbackWarn: false });

const passthrough = { template: '<div><slot /></div>' };

const tableStub = defineComponent({
	name: 'VTable',
	props: { items: { type: Array, default: () => [] } },
	emits: ['click:row'],
	template: '<div />',
});

const appRouter = createRouter({
	history: createMemoryHistory(),
	routes: [
		{
			path: '/content/:collection',
			component: passthrough,
			children: [
				{ name: 'content-collection', path: '', component: passthrough },
				{ name: 'content-item', path: ':primaryKey', component: passthrough },
			],
		},
		{ name: 'content-item-not-found', path: '/content/:_(.+)+', component: passthrough },
		{ name: 'private-404', path: '/:_(.+)+', component: passthrough },
	],
});

async function clickRow(target: Record<string, unknown>, { singleton = false } = {}) {
	stored.row = { id: 1, subject: 'Review', timestamp: '2026-12-05T00:00:00Z', ...target };

	const pinia = createTestingPinia({
		createSpy: vi.fn,
		initialState: { userStore: { currentUser: { id: 'recipient' } } },
	});

	vi.mocked(useCollectionsStore(pinia).getCollection).mockReturnValue(
		(singleton ? { collection: target['collection'], meta: { singleton: true } } : null) as any
	);

	const wrapper = shallowMount(NotificationsDrawer, {
		global: {
			plugins: [i18n, pinia],
			directives: { tooltip: {} },
			components: { VDrawer: passthrough, VTable: tableStub },
			stubs: {
				VDrawer: false,
				VTable: false,
				'v-button': true,
				'v-icon': true,
				'v-tabs': true,
				'v-tab': true,
				'v-list-item-icon': true,
				'v-list-item-content': true,
				'v-info': true,
			},
		},
	});

	await flushPromises();

	const table = wrapper.findComponent(tableStub);
	const [row] = table.props('items') as Record<string, unknown>[];

	table.vm.$emit('click:row', { item: row, event: new MouseEvent('click') });
}

afterEach(() => {
	push.mockClear();
});

describe('NotificationsDrawer row click', () => {
	it('opens the item of the notification', async () => {
		await clickRow({ collection: 'articles', item: '5' });

		expect(push).toHaveBeenCalledWith('/content/articles/5');
	});

	it.each(['a/b', 'x#y', '0'])('opens the item with key %s unchanged', async (key) => {
		await clickRow({ collection: 'articles', item: key });

		const [path] = push.mock.calls[0]!;
		const route = appRouter.resolve(path);

		expect(route.name).toBe('content-item');
		expect(route.params['primaryKey']).toBe(key);
	});

	it('opens the collection when the notification has no item', async () => {
		await clickRow({ collection: 'articles', item: null });

		expect(push).toHaveBeenCalledWith('/content/articles');
	});

	it('opens a singleton collection even when an item is set', async () => {
		await clickRow({ collection: 'settings', item: '1' }, { singleton: true });

		expect(push).toHaveBeenCalledWith('/content/settings');
	});

	it('opens an app path when the notification has no collection', async () => {
		await clickRow({ collection: null, item: '/settings/flows' });

		expect(push).toHaveBeenCalledWith('/settings/flows');
	});

	it('does not navigate for a key without a collection', async () => {
		await clickRow({ collection: null, item: 'abc' });

		expect(push).not.toHaveBeenCalled();
	});
});
