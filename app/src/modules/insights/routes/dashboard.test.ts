import { createTestingPinia } from '@pinia/testing';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { createI18n } from 'vue-i18n';
import type { Panel } from '@cairncms/types';
import lineChartPanel from '@/panels/line-chart';
import { useInsightsStore } from '@/stores/insights';
import CommentsSidebarDetail from '@/views/private/components/comments-sidebar-detail.vue';

const { panelTypes } = vi.hoisted(() => ({ panelTypes: [] as Record<string, any>[] }));

vi.mock('@/extensions', async () => {
	const { ref: r } = await import('vue');
	return { useExtensions: () => ({ panels: r(panelTypes) }) };
});

vi.mock('@/router', () => ({ router: { push: vi.fn() } }));
vi.mock('@/composables/use-shortcut', () => ({ useShortcut: vi.fn() }));

vi.mock('@/composables/use-edits-guard', () => ({
	useEditsGuard: () => ({ confirmLeave: ref(false), leaveTo: ref(null) }),
}));

import Dashboard from './dashboard.vue';

enableAutoUnmount(afterEach);

const DASHBOARD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const Workspace = defineComponent({
	name: 'WorkspaceStub',
	props: { tiles: { type: Array, default: () => [] } },
	template: '<div />',
});

function panel(options: Record<string, any>, type = 'converted'): Panel {
	return {
		id: 'p1',
		dashboard: DASHBOARD,
		type,
		options,
		show_header: false,
		name: 'Panel',
		icon: 'functions',
		color: '#6644ff',
		note: '',
		position_x: 1,
		position_y: 1,
		width: 8,
		height: 6,
		date_created: '2026-01-01T00:00:00Z',
		user_created: 'user-1',
	} as Panel;
}

function tileOptions(saved: Panel, variables: Record<string, any> = {}) {
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));

	const store = useInsightsStore();
	vi.mocked(store.getDashboard).mockReturnValue({ id: DASHBOARD, name: 'Sales', icon: 'dashboard' } as any);
	vi.mocked(store.getPanelsForDashboard).mockReturnValue([saved]);
	store.variables = variables;

	const wrapper = mount(Dashboard, {
		props: { primaryKey: DASHBOARD },
		shallow: true,
		global: {
			plugins: [createI18n({ legacy: false })],
			stubs: { 'private-view': { template: '<div><slot /></div>' }, 'v-workspace': Workspace },
			directives: { tooltip: {} },
		},
	});

	return (wrapper.findComponent(Workspace).props('tiles') as { data: { options: Record<string, any> } }[])[0]!.data
		.options;
}

describe('dashboard panel options', () => {
	afterEach(() => {
		panelTypes.splice(0);
	});

	it('binds the options a panel type converts, after the variables are filled in', () => {
		const normalizeOptions = vi.fn((options: Record<string, any>) => ({ collection: options['table'] }));
		panelTypes.push({ id: 'converted', normalizeOptions });

		expect(tileOptions(panel({ table: '{{ source }}' }), { source: 'orders' })).toEqual({ collection: 'orders' });
		expect(normalizeOptions).toHaveBeenCalledWith({ table: 'orders' });
	});

	it('binds the filled options unchanged for a panel type without a normalizer', () => {
		panelTypes.push({ id: 'plain' });

		expect(tileOptions(panel({ table: '{{ source }}' }, 'plain'), { source: 'orders' })).toEqual({ table: 'orders' });
	});

	it.each([
		[
			'grouped while the variable is set',
			{ split: 'region' },
			{ categoryField: 'region', measureField: 'period', aggregation: 'sum' },
		],
		[
			'raw values once it is cleared',
			{ split: null },
			{ categoryField: 'period', measureField: 'amount', aggregation: 'none' },
		],
	])('binds a saved line chart that switches with a variable as %s', (_name, variables, expected) => {
		panelTypes.push(lineChartPanel);

		const saved = { collection: 'orders', group: '{{ split }}', function: 'sum', xAxis: 'period', yAxis: 'amount' };

		expect(tileOptions(panel(saved, 'line-chart'), variables)).toEqual({ collection: 'orders', ...expected });
	});

	it('keeps the filled options for a tile whose normalizer throws', () => {
		panelTypes.push({
			id: 'converted',
			normalizeOptions: () => {
				throw new Error('broken');
			},
		});

		expect(tileOptions(panel({ table: '{{ source }}' }), { source: 'orders' })).toEqual({ table: 'orders' });
	});
});

describe('dashboard comments', () => {
	const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

	it('shows the comments for the open dashboard, with a fresh sidebar for each dashboard it opens', async () => {
		setActivePinia(createTestingPinia({ createSpy: vi.fn }));

		const store = useInsightsStore();
		vi.mocked(store.getDashboard).mockImplementation((id: string) => ({ id, name: 'Sales', icon: 'dashboard' } as any));
		vi.mocked(store.getPanelsForDashboard).mockReturnValue([]);

		const wrapper = mount(Dashboard, {
			props: { primaryKey: DASHBOARD },
			shallow: true,
			global: {
				plugins: [createI18n({ legacy: false })],
				stubs: { 'private-view': { template: '<div><slot name="sidebar" /><slot /></div>' }, 'v-workspace': Workspace },
				directives: { tooltip: {}, md: {} },
			},
		});

		const first = wrapper.findComponent(CommentsSidebarDetail);

		expect(first.props()).toMatchObject({ collection: 'directus_dashboards', primaryKey: DASHBOARD });

		const firstInstance = first.vm;

		await wrapper.setProps({ primaryKey: OTHER });

		const second = wrapper.findComponent(CommentsSidebarDetail);

		expect(second.props()).toMatchObject({ collection: 'directus_dashboards', primaryKey: OTHER });
		expect(second.vm).not.toBe(firstInstance);
	});
});
