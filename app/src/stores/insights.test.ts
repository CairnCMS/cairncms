import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import lineChartPanel from '@/panels/line-chart';
import metricListPanel from '@/panels/metric-list';
import metricPanel from '@/panels/metric';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useInsightsStore, type CreatePanel } from './insights';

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
		get: vi.fn(() => Promise.resolve({ data: { data: [] } })),
		post: (path: string, body?: unknown) => apiPost(path, body),
		patch: (path: string, body?: unknown) => apiPatch(path, body),
		delete: (path: string, config?: unknown) => apiDelete(path, config),
	},
}));

const { extensionPanels, fetchedPanels } = vi.hoisted(() => ({
	extensionPanels: [] as Record<string, any>[],
	fetchedPanels: [] as Record<string, any>[],
}));

vi.mock('@/extensions', () => ({ useExtensions: () => ({ panels: ref(extensionPanels) }) }));

vi.mock('@/stores/permissions', () => ({ usePermissionsStore: () => ({ hasPermission: () => true }) }));

vi.mock('@/utils/fetch-all', () => ({
	fetchAll: (path: string) => Promise.resolve(path === '/panels' ? fetchedPanels : []),
}));

function panel(overrides: Partial<CreatePanel> = {}): CreatePanel {
	return {
		id: `_${Math.random().toString(36).slice(2, 10)}`,
		dashboard: 'dash-1',
		type: 'metric',
		options: {},
		width: 4,
		height: 4,
		position_x: 1,
		position_y: 1,
		name: 'Panel',
		...overrides,
	} as CreatePanel;
}

function bodyOf(mock: typeof apiPost) {
	return mock.mock.calls.find(([path]) => path === '/panels')?.[1];
}

beforeEach(() => {
	setActivePinia(createTestingPinia({ createSpy: vi.fn, stubActions: false }));
	apiPost.mockClear();
	apiPatch.mockClear();
	apiDelete.mockClear();
});

afterEach(() => {
	vi.clearAllMocks();
});

describe('insights store nested-write filtering', () => {
	it('filters a staged create POST to its recorded writable fields', async () => {
		const store = useInsightsStore();
		const created = panel({ id: '_new', name: 'Only name', note: 'dropped' });

		store.stagePanelCreate(created, ['name']);
		await store.saveChanges();

		expect(bodyOf(apiPost)).toEqual([{ name: 'Only name' }]);
	});

	it('submits the full create when no writable fields are recorded (external caller)', async () => {
		const store = useInsightsStore();
		const created = panel({ id: '_dup', name: 'Duplicated' });

		store.stagePanelCreate(created);
		await store.saveChanges();

		const body = bodyOf(apiPost) as Record<string, any>[];
		expect(body[0]).not.toHaveProperty('id');
		expect(body[0]).toMatchObject({ name: 'Duplicated', dashboard: 'dash-1', type: 'metric' });
	});

	it('submits an empty create body for an explicit empty writable grant', async () => {
		const store = useInsightsStore();

		store.stagePanelCreate(panel({ id: '_empty' }), null);
		await store.saveChanges();

		expect(bodyOf(apiPost)).toEqual([{}]);
	});

	it('re-establishes writable fields when a staged create is re-staged', async () => {
		const store = useInsightsStore();

		store.stagePanelCreate(panel({ id: '_dup', name: 'Full', note: 'note', color: '#fff' }));
		store.stagePanelUpdate({ id: '_dup', edits: { name: 'Renamed' }, writableFields: ['name'] });
		await store.saveChanges();

		expect(bodyOf(apiPost)).toEqual([{ name: 'Renamed' }]);
	});

	it('sends a persisted update as an id-carrying batch and preserves other pending edits', async () => {
		const store = useInsightsStore();

		const panelA = '11111111-1111-4111-8111-111111111111';
		const panelB = '22222222-2222-4222-8222-222222222222';

		store.stagePanelUpdate({ id: panelA, edits: { name: 'Renamed' } });
		store.stagePanelUpdate({ id: panelB, edits: { note: 'Second' } });
		await store.saveChanges();

		expect(apiPatch).toHaveBeenCalledWith('/panels', [
			{ id: panelA, name: 'Renamed' },
			{ id: panelB, note: 'Second' },
		]);
	});
});

describe('insights store panel data', () => {
	type GraphQLCall = {
		path: string;
		query: string;
		resolve: (body: unknown) => void;
		reject: (error: unknown) => void;
	};

	let calls: GraphQLCall[];

	const counter = {
		id: 'counter',
		query: (options: Record<string, any>) =>
			options['incomplete']
				? []
				: { collection: 'orders', query: { aggregate: { count: ['*'] }, filter: options['filter'] ?? {} } },
	};

	const statics = { id: 'static', query: () => undefined };

	const pair = {
		id: 'pair',
		query: () => [
			{ collection: 'directus_users', query: { aggregate: { count: ['*'] } } },
			{ collection: 'orders', query: { aggregate: { count: ['*'] } } },
		],
	};

	function persisted(id: string, type: string, options: Record<string, any> = {}) {
		return { id, dashboard: 'dash-1', type, options, width: 4, height: 4, position_x: 1, position_y: 1 };
	}

	function aliasesOf(call: GraphQLCall) {
		return call.query.match(/query_[A-Za-z0-9]+/g) ?? [];
	}

	/** Answers a pending GraphQL call with one value per alias, in the order the aliases appear. */
	function answer(call: GraphQLCall, ...values: unknown[]) {
		call.resolve({ data: { data: Object.fromEntries(aliasesOf(call).map((alias, index) => [alias, values[index]])) } });
	}

	async function settle() {
		for (let i = 0; i < 5; i++) await Promise.resolve();
	}

	async function storeWith(...panels: ReturnType<typeof persisted>[]) {
		fetchedPanels.splice(0, fetchedPanels.length, ...panels);
		const store = useInsightsStore();
		await store.hydrate();
		return store;
	}

	beforeEach(() => {
		calls = [];
		extensionPanels.splice(0, extensionPanels.length, counter, statics, pair, { id: 'label' });

		apiPost.mockImplementation((path: string, body?: unknown) => {
			if (!path.startsWith('/graphql')) return Promise.resolve({ data: { data: [] } });

			return new Promise((resolve, reject) => {
				calls.push({ path, query: (body as { query: string }).query, resolve, reject });
			});
		});
	});

	afterEach(() => {
		fetchedPanels.splice(0);
		extensionPanels.splice(0);
		apiPost.mockImplementation(() => Promise.resolve({ data: { data: [] } }));
	});

	it('keeps loading its siblings, and recovers, when a panel fails to prepare its request', async () => {
		let broken = true;

		extensionPanels.push({
			id: 'fragile',
			query: () => {
				if (broken) throw new Error('unreadable primary key');
				return { collection: 'items', query: { fields: ['id'] } };
			},
		});

		const store = await storeWith(persisted('p1', 'counter'), persisted('p2', 'fragile'));

		store.refresh('dash-1');

		expect(calls).toHaveLength(1);
		expect(aliasesOf(calls[0]!)).toHaveLength(1);
		expect((store.errors['p2'] as Error).message).toBe('unreadable primary key');
		expect(store.loading).not.toContain('p2');

		answer(calls[0]!, { count: 42 });
		await settle();
		broken = false;
		store.refresh('dash-1');

		expect(aliasesOf(calls[1]!)).toHaveLength(2);
		answer(calls[1]!, { count: 43 }, [{ id: 1 }]);
		await settle();

		expect(store.data['p1']).toEqual({ count: 43 });
		expect(store.data['p2']).toEqual([{ id: 1 }]);
		expect(store.errors['p2']).toBeUndefined();
	});

	it('loads every panel again on the next refresh after a batch fails to serialize', async () => {
		let broken = true;

		extensionPanels.push({
			id: 'unserializable',
			query: () => ({
				collection: 'items',
				query: {
					get fields() {
						if (broken) throw new Error('cannot serialize');
						return ['id'];
					},
				},
			}),
		});

		const store = await storeWith(persisted('p1', 'counter'), persisted('p2', 'unserializable'));

		await store.refresh('dash-1');

		expect(calls).toHaveLength(0);
		expect(store.loading).toEqual([]);

		broken = false;
		store.refresh('dash-1');

		expect(calls).toHaveLength(1);
		expect(aliasesOf(calls[0]!)).toHaveLength(2);
	});

	it('reloads only the cached dashboards when a variable changes', async () => {
		const store = await storeWith(
			...['dash-1', 'dash-2', 'dash-3', 'dash-4'].map((dashboard, index) => ({
				...persisted(`p${index + 1}`, 'counter', { filter: { region: '{{ region }}' } }),
				dashboard,
			}))
		);

		for (const [index, dashboard] of ['dash-1', 'dash-2', 'dash-3', 'dash-4'].entries()) {
			store.refresh(dashboard);
			answer(calls[index]!, { count: index });
			await settle();
		}

		expect('p1' in store.data).toBe(false);

		store.setVariable('region', 'south');

		expect(calls.slice(4).flatMap(aliasesOf)).toHaveLength(3);

		for (const call of calls.slice(4)) answer(call, ...aliasesOf(call).map(() => ({ count: 9 })));
		await settle();

		expect('p1' in store.data).toBe(false);
	});

	it('discards the reload of a dashboard that leaves the cache while the reload is in flight', async () => {
		const dashboards = ['dash-1', 'dash-2', 'dash-3', 'dash-4'];

		const store = await storeWith(
			...dashboards.map((dashboard, index) => ({
				...persisted(`p${index + 1}`, 'counter', { filter: { region: '{{ region }}' } }),
				dashboard,
			}))
		);

		for (const [index, dashboard] of dashboards.slice(0, 3).entries()) {
			store.refresh(dashboard);
			answer(calls[index]!, { count: index });
			await settle();
		}

		store.setVariable('region', 'south');
		const reload = calls[3]!;

		store.refresh('dash-4');
		answer(calls[4]!, { count: 4 });
		await settle();

		answer(reload, ...aliasesOf(reload).map(() => ({ count: 9 })));
		await settle();

		expect('p1' in store.data).toBe(false);
		expect(store.loading).not.toContain('p1');
		expect(store.data['p2']).toEqual({ count: 9 });
	});

	it('leaves a panel whose request failed to the next refresh when a variable changes', async () => {
		const store = await storeWith(persisted('p1', 'counter', { filter: { region: '{{ region }}' } }));

		store.refresh('dash-1');

		calls[0]!.resolve({
			data: {
				data: {},
				errors: [{ message: 'failed', extensions: { graphqlErrors: [{ path: [aliasesOf(calls[0]!)[0]] }] } }],
			},
		});

		await settle();
		expect(store.errors['p1']).toBeDefined();

		store.setVariable('region', 'south');

		expect(calls).toHaveLength(1);
	});

	it('shows a panel that changes to a type without a query, not No data', async () => {
		const store = await storeWith(persisted('p1', 'counter', { incomplete: true }));

		store.refresh('dash-1');
		store.data['p1'] = {};

		store.errors['p1'] = new Error('old');
		store.stagePanelUpdate({ id: 'p1', edits: { type: 'label' } });

		expect('p1' in store.data).toBe(false);
		expect(store.errors['p1']).toBeUndefined();
	});

	it('switches a saved line chart between grouped and raw values with its variable', async () => {
		useFieldsStore().fields = ['id', 'period', 'region', 'amount'].map((field) => ({
			collection: 'orders',
			field,
			type: field === 'amount' ? 'integer' : 'string',
		})) as any;

		extensionPanels.push(lineChartPanel);

		const saved = { collection: 'orders', group: '{{ split }}', function: 'sum', xAxis: 'period', yAxis: 'amount' };
		const store = await storeWith(persisted('p1', 'line-chart', saved));

		store.setVariable('split', 'region');
		store.refresh('dash-1');

		expect(calls[0]!.query).toContain('orders_aggregated');
		expect(calls[0]!.query).toContain('groupBy: ["region"]');
		expect(calls[0]!.query).toContain('sum { period }');

		answer(calls[0]!, [{ group: { region: 'north' }, sum: { period: 1 } }]);
		await settle();

		store.setVariable('split', null);

		expect(calls).toHaveLength(2);
		expect(calls[1]!.query).not.toContain('orders_aggregated');
		expect(calls[1]!.query).toContain('amount');
		expect(calls[1]!.query).toContain('period');
	});

	it('leaves a line chart grouped by a field with no column out of the batch, so its neighbour loads', async () => {
		useFieldsStore().fields = [
			...['id', 'period', 'region', 'amount'].map((field) => ({
				collection: 'orders',
				field,
				type: field === 'amount' ? 'integer' : 'string',
			})),
			{ collection: 'orders', field: 'divider', type: 'alias', schema: null },
		] as any;

		extensionPanels.push(lineChartPanel);

		const chart = (grouping: string) => ({
			collection: 'orders',
			categoryField: 'period',
			measureField: 'amount',
			aggregation: 'sum',
			grouping,
		});

		const store = await storeWith(
			persisted('p1', 'line-chart', chart('divider')),
			persisted('p2', 'line-chart', chart('region'))
		);

		store.refresh('dash-1');

		expect(calls).toHaveLength(1);
		expect(aliasesOf(calls[0]!)).toHaveLength(1);
		expect(calls[0]!.query).toContain('region');
		expect(calls[0]!.query).not.toContain('divider');

		const rows = [{ group: { period: 1, region: 'north' }, sum: { amount: 3 } }];
		answer(calls[0]!, rows);
		await settle();

		expect(store.data['p2']).toEqual(rows);
		expect(store.errors['p2']).toBeUndefined();
	});

	describe('panel types that convert their saved options', () => {
		const tableQuery = (options: Record<string, any>) => ({
			collection: options['collection'],
			query: { fields: ['id'] },
		});

		it('builds the query from the converted options, after the variables are filled in', async () => {
			const normalizeOptions = vi.fn((options: Record<string, any>) => ({ collection: options['table'] }));
			extensionPanels.push({ id: 'converted', normalizeOptions, query: tableQuery });

			const store = await storeWith(persisted('p1', 'converted', { table: '{{ source }}' }));

			store.setVariable('source', 'orders');
			store.refresh('dash-1');

			expect(normalizeOptions).toHaveBeenCalledWith({ table: 'orders' });
			expect(calls).toHaveLength(1);
			expect(calls[0]!.query).toContain('orders');
		});

		it('reloads when a variable change changes the converted query', async () => {
			extensionPanels.push({
				id: 'converted',
				normalizeOptions: (options: Record<string, any>) => ({ collection: options['table'] }),
				query: tableQuery,
			});

			const store = await storeWith(persisted('p1', 'converted', { table: '{{ source }}' }));

			store.setVariable('source', 'orders');
			store.refresh('dash-1');
			answer(calls[0]!, [{ id: 1 }]);
			await settle();

			store.setVariable('source', 'invoices');

			expect(calls).toHaveLength(2);
			expect(calls[1]!.query).toContain('invoices');
		});

		it('never changes the saved options', async () => {
			extensionPanels.push({
				id: 'converted',
				normalizeOptions: (options: Record<string, any>) => {
					const collection = options['table'];
					delete options['table'];
					return { ...options, collection };
				},
				query: tableQuery,
			});

			const store = await storeWith(persisted('p1', 'converted', { table: 'orders' }));

			store.refresh('dash-1');

			expect(calls[0]!.query).toContain('orders');
			expect(store.panels[0]!.options).toEqual({ table: 'orders' });
		});

		it('shows the error of a panel whose normalizer throws, and still loads the others', async () => {
			extensionPanels.push({
				id: 'broken',
				normalizeOptions: () => {
					throw new Error('cannot convert');
				},
				query: tableQuery,
			});

			const store = await storeWith(persisted('p1', 'broken', { table: 'orders' }), persisted('p2', 'counter'));

			store.refresh('dash-1');

			expect((store.errors['p1'] as Error).message).toBe('cannot convert');
			expect(calls).toHaveLength(1);
			expect(aliasesOf(calls[0]!)).toHaveLength(1);
		});
	});

	it('sends a request an extension builds from class instances', async () => {
		class OrdersQuery {
			aggregate = { count: ['*'] };
		}

		class OrdersRequest {
			collection = 'orders';
			query = new OrdersQuery();
		}

		extensionPanels.push({ id: 'typed', query: () => new OrdersRequest() });
		extensionPanels.push({ id: 'typed-list', query: () => [new OrdersRequest()] });

		const store = await storeWith(persisted('p1', 'typed'), persisted('p2', 'typed-list'));

		store.refresh('dash-1');

		expect(calls).toHaveLength(1);
		expect(aliasesOf(calls[0]!)).toHaveLength(2);
		expect(calls[0]!.query).toContain('count: countAll');

		answer(calls[0]!, { count: 4 }, { count: 4 });
		await settle();

		expect(store.data['p1']).toEqual({ count: 4 });
		expect(store.data['p2']).toEqual({ count: 4 });
	});

	it('clears the data of a panel of the same type that stops needing a query', async () => {
		extensionPanels.push({
			id: 'optional',
			query: (options: Record<string, any>) =>
				options['collection'] ? { collection: options['collection'], query: { fields: ['id'] } } : undefined,
		});

		const store = await storeWith(persisted('p1', 'optional', { collection: 'items' }));

		store.refresh('dash-1');
		answer(calls[0]!, [{ id: 1 }]);
		await settle();
		expect(store.data['p1']).toEqual([{ id: 1 }]);

		store.errors['p1'] = new Error('old');
		store.stagePanelUpdate({ id: 'p1', edits: { options: {} } });

		expect('p1' in store.data).toBe(false);
		expect(store.errors['p1']).toBeUndefined();
	});

	it('never gives a panel the data of the type it changed from', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');
		answer(calls[0]!, { count: 42 });
		await settle();

		store.errors['p1'] = new Error('old');
		store.refresh('dash-1');
		store.stagePanelUpdate({ id: 'p1', edits: { type: 'pair' } });

		expect('p1' in store.data).toBe(false);
		expect(store.errors['p1']).toBeUndefined();
		expect(store.loading).toContain('p1');

		answer(calls[1]!, { count: 43 });
		await settle();
		expect('p1' in store.data).toBe(false);

		const pairCalls = calls.slice(2);
		for (const call of pairCalls) answer(call, [{ count: 1 }]);
		await settle();

		expect(store.data['p1']).toHaveLength(2);
	});

	it("clears the edited type's data when the edits are cancelled", async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.stagePanelUpdate({ id: 'p1', edits: { type: 'pair' } });
		for (const call of calls) answer(call, [{ count: 1 }]);
		await settle();
		expect(store.data['p1']).toHaveLength(2);

		store.clearEdits();
		expect('p1' in store.data).toBe(false);

		store.refresh('dash-1');
		answer(calls.at(-1)!, { count: 42 });
		await settle();

		expect(store.data['p1']).toEqual({ count: 42 });
	});

	it.each([
		['the other dashboard answers first', [3, 4]],
		['the reopened dashboard answers first', [4, 3]],
	])('keeps a dashboard reopened while another loads, when %s', async (_order, order) => {
		const store = await storeWith(
			...['dash-1', 'dash-2', 'dash-3', 'dash-4'].map((dashboard, index) => ({
				...persisted(`p${index + 1}`, 'counter'),
				dashboard,
			}))
		);

		for (const [index, dashboard] of ['dash-1', 'dash-2', 'dash-3'].entries()) {
			store.refresh(dashboard);
			answer(calls[index]!, { count: index });
			await settle();
		}

		store.refresh('dash-4');
		store.refresh('dash-1');

		const replies: Record<number, { count: number }> = { 3: { count: 4 }, 4: { count: 10 } };

		for (const index of order) {
			answer(calls[index]!, replies[index]);
			await settle();
		}

		expect(store.data['p1']).toEqual({ count: 10 });
		expect(store.data['p4']).toEqual({ count: 4 });
		expect('p2' in store.data).toBe(false);
	});

	it.each([
		['the earlier read answers first', [0, 1]],
		['the fresh read answers first', [1, 0]],
	])('shows the fresh read after a write, when %s', async (_order, order) => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');

		let saved = false;
		const afterWrite = store.refresh('dash-1', { replacePending: true }).then(() => (saved = true));

		expect(calls).toHaveLength(2);

		const replies = [{ count: 41 }, { count: 42 }];

		for (const [step, index] of order.entries()) {
			answer(calls[index]!, replies[index]);
			await settle();
			if (step === 0 && index === 0) expect(store.loading).toContain('p1');
		}

		await afterWrite;

		expect(saved).toBe(true);
		expect(store.data['p1']).toEqual({ count: 42 });
		expect(store.loading).not.toContain('p1');
	});

	it('waits for the fresh read before a refresh after a write resolves', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');

		let resolved = false;
		void store.refresh('dash-1', { replacePending: true }).then(() => (resolved = true));

		answer(calls[0]!, { count: 41 });
		await settle();
		expect(resolved).toBe(false);

		answer(calls[1]!, { count: 42 });
		await settle();
		expect(resolved).toBe(true);
	});

	it('reloads a panel when a variable it needs is cleared and then restored', async () => {
		extensionPanels.push({
			id: 'gauge',
			query: (options: Record<string, any>) =>
				options['column'] ? { collection: 'orders', query: { aggregate: { sum: [options['column']] } } } : undefined,
		});

		const store = await storeWith(persisted('p1', 'gauge', { column: '{{ column }}' }));

		store.setVariable('column', 'amount');
		store.refresh('dash-1');
		answer(calls[0]!, [{ sum: { amount: 25 } }]);
		await settle();

		store.setVariable('column', null);
		expect('p1' in store.data).toBe(false);

		store.setVariable('column', 'amount');

		expect(calls).toHaveLength(2);
		answer(calls[1]!, [{ sum: { amount: 25 } }]);
		await settle();

		expect(store.data['p1']).toEqual([{ sum: { amount: 25 } }]);
	});

	it('reloads nothing on a variable change after the cache is cleared', async () => {
		const store = await storeWith(persisted('p1', 'counter', { filter: { region: '{{ region }}' } }));

		store.refresh('dash-1');
		answer(calls[0]!, { count: 1 });
		await settle();

		store.clearCache();
		store.setVariable('region', 'south');

		expect(calls).toHaveLength(1);
	});

	it('applies a variable and reloads the other panels when one panel throws for the new value', async () => {
		extensionPanels.push({
			id: 'picky',
			query: (options: Record<string, any>) => {
				if (options['region'] === 'south') throw new Error('south is not supported');
				return { collection: 'items', query: { fields: ['id'], filter: { region: options['region'] } } };
			},
		});

		const store = await storeWith(
			persisted('p1', 'counter', { filter: { region: '{{ region }}' } }),
			persisted('p2', 'picky', { region: '{{ region }}' })
		);

		store.setVariable('region', 'north');
		store.refresh('dash-1');
		answer(calls[0]!, { count: 1 }, [{ id: 1 }]);
		await settle();

		store.setVariable('region', 'south');

		expect(store.getVariable('region')).toBe('south');
		expect(calls).toHaveLength(2);
		expect(aliasesOf(calls[1]!)).toHaveLength(1);
		expect((store.errors['p2'] as Error).message).toBe('south is not supported');
	});

	it('lets a panel whose query throws be corrected', async () => {
		extensionPanels.push({
			id: 'fragile',
			query: (options: Record<string, any>) => {
				if (options['broken']) throw new Error('broken');
				return { collection: 'items', query: { fields: ['id'] } };
			},
		});

		const store = await storeWith(persisted('p1', 'fragile', { broken: true }));

		store.refresh('dash-1');
		expect(store.errors['p1']).toBeDefined();

		expect(() => store.stagePanelUpdate({ id: 'p1', edits: { options: {} } })).not.toThrow();
		expect(calls).toHaveLength(1);

		answer(calls[0]!, [{ id: 1 }]);
		await settle();

		expect(store.data['p1']).toEqual([{ id: 1 }]);
		expect(store.errors['p1']).toBeUndefined();
	});

	it('stops loading a deleted panel and ignores its late response', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');
		expect(store.loading).toContain('p1');

		store.stagePanelDelete('p1');
		expect(store.loading).not.toContain('p1');

		answer(calls[0]!, { count: 42 });
		await settle();

		expect('p1' in store.data).toBe(false);
		expect(store.loading).not.toContain('p1');
	});

	it("clears a panel's data and error once it becomes incomplete", async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');
		answer(calls[0]!, { count: 42 });
		await settle();
		expect(store.data['p1']).toEqual({ count: 42 });

		store.errors['p1'] = new Error('old');
		store.stagePanelUpdate({ id: 'p1', edits: { options: { incomplete: true } } });

		expect('p1' in store.data).toBe(false);
		expect(store.errors['p1']).toBeUndefined();
	});

	it('discards a response from before an edit that arrives after it', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');
		store.stagePanelUpdate({ id: 'p1', edits: { options: { incomplete: true } } });
		answer(calls[0]!, { count: 42 });
		await settle();

		expect('p1' in store.data).toBe(false);
		expect(store.loading).not.toContain('p1');
	});

	it('loads fresh data once the options are corrected', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.stagePanelUpdate({ id: 'p1', edits: { options: { incomplete: true } } });
		store.stagePanelUpdate({ id: 'p1', edits: { options: {} } });
		answer(calls.at(-1)!, { count: 7 });
		await settle();

		expect(store.data['p1']).toEqual({ count: 7 });
	});

	it('refreshes the staged edits, keeping an incomplete panel empty while its sibling updates', async () => {
		const store = await storeWith(persisted('p1', 'counter'), persisted('p2', 'counter', { filter: { id: 2 } }));

		store.stagePanelUpdate({ id: 'p1', edits: { options: { incomplete: true } } });
		store.refresh('dash-1');

		expect(aliasesOf(calls[0]!)).toHaveLength(1);
		answer(calls[0]!, { count: 44 });
		await settle();

		expect('p1' in store.data).toBe(false);
		expect(store.data['p2']).toEqual({ count: 44 });
	});

	it('keeps updating a dashboard whose responses are slower than its refresh interval', async () => {
		const store = await storeWith(persisted('p1', 'counter'));
		const shown: unknown[] = [];

		for (let refresh = 1; refresh <= 5; refresh++) {
			store.refresh('dash-1');
			store.refresh('dash-1');
			expect(calls).toHaveLength(refresh);

			answer(calls.at(-1)!, { count: refresh });
			await settle();
			shown.push(store.data['p1']);
		}

		expect(shown).toEqual([1, 2, 3, 4, 5].map((count) => ({ count })));
	});

	it('renders every panel with nothing to send without data, and still loads its sibling', async () => {
		const nothingToSend: Record<string, unknown> = {
			'returns-null': null,
			'returns-false': false,
			'returns-blank': '',
			'returns-zero': 0,
			'no-collection': { collection: null, query: { aggregate: { sum: ['amount'] } } },
			'blank-collection': { collection: ' ', query: { aggregate: { sum: ['amount'] } } },
			'no-query': { collection: 'orders' },
			'array-query': { collection: 'orders', query: [] },
			'star-only': { collection: 'orders', query: { aggregate: { countDistinct: ['*'] } } },
		};

		for (const [id, result] of Object.entries(nothingToSend)) extensionPanels.push({ id, query: () => result });

		const ids = ['static', 'label', 'empty', ...Object.keys(nothingToSend)];

		const store = await storeWith(
			persisted('static', 'static'),
			persisted('label', 'label'),
			persisted('empty', 'counter', { incomplete: true }),
			...Object.keys(nothingToSend).map((id) => persisted(id, id)),
			persisted('healthy', 'counter')
		);

		store.refresh('dash-1');

		expect(calls).toHaveLength(1);
		expect(aliasesOf(calls[0]!)).toHaveLength(1);

		answer(calls[0]!, { count: 3 });
		await settle();

		expect(store.data['healthy']).toEqual({ count: 3 });

		for (const id of ids) {
			expect(id in store.data).toBe(false);
			expect(store.errors[id]).toBeUndefined();
		}

		expect(store.loading).toEqual([]);
	});

	it('discards a delayed response after the cache is cleared and the panel reloads', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');
		store.clearCache();
		store.refresh('dash-1');

		answer(calls[0]!, { count: 42 });
		await settle();

		expect(store.data['p1']).toBeUndefined();
		expect(store.loading).toContain('p1');

		answer(calls[1]!, { count: 7 });
		await settle();

		expect(store.data['p1']).toEqual({ count: 7 });
		expect(store.loading).not.toContain('p1');
	});

	it('discards the first response after returning to the same configuration', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');
		store.stagePanelUpdate({ id: 'p1', edits: { options: { incomplete: true } } });
		store.stagePanelUpdate({ id: 'p1', edits: { options: {} } });

		answer(calls[0]!, { count: 42 });
		await settle();
		expect('p1' in store.data).toBe(false);

		answer(calls[1]!, { count: 7 });
		await settle();
		expect(store.data['p1']).toEqual({ count: 7 });
	});

	it.each([
		['in order', [0, 1]],
		['newest first', [1, 0]],
	])('gives a changed filter its own request and keeps its result, with replies %s', async (_order, order) => {
		const store = await storeWith(persisted('p1', 'counter', { filter: { region: 'Aa' } }));

		store.refresh('dash-1');
		store.stagePanelUpdate({ id: 'p1', edits: { options: { filter: { region: 'BB' } } } });

		expect(calls).toHaveLength(2);

		for (const index of order) {
			answer(calls[index]!, { count: index + 1 });
			await settle();
		}

		expect(store.data['p1']).toEqual({ count: 2 });
	});

	it('returns the results of a multi-query panel in the order it asked for them', async () => {
		const store = await storeWith(persisted('p1', 'pair'));

		store.refresh('dash-1');

		const ordinary = calls.find(({ path }) => path === '/graphql')!;
		const system = calls.find(({ path }) => path === '/graphql/system')!;

		answer(ordinary, { count: 'orders' });
		answer(system, { count: 'users' });
		await settle();

		expect(store.data['p1']).toEqual([{ count: 'users' }, { count: 'orders' }]);
	});

	it('sends identical text with eight-digit aliases for identical batches', async () => {
		const store = await storeWith(persisted('p1', 'counter'), persisted('p2', 'counter', { filter: { id: 2 } }));

		store.refresh('dash-1');
		answer(calls[0]!, { count: 1 }, { count: 2 });
		await settle();
		store.refresh('dash-1');

		expect(calls[1]!.query).toBe(calls[0]!.query);
		expect(aliasesOf(calls[0]!)).toEqual(['query_00000000', 'query_00000001']);
	});

	it('still delivers a healthy sibling when the batch fails validation for one panel', async () => {
		const store = await storeWith(
			persisted('broken', 'counter'),
			persisted('healthy', 'counter', { filter: { id: 2 } })
		);

		store.refresh('dash-1');

		const [brokenAlias] = aliasesOf(calls[0]!);
		const validationError = { extensions: { graphqlErrors: [{ path: [brokenAlias] }] } };
		calls[0]!.reject({ response: { status: 400, data: { errors: [validationError] } } });
		await settle();

		expect(calls).toHaveLength(2);
		expect(aliasesOf(calls[1]!)).toHaveLength(1);

		answer(calls[1]!, { count: 2 });
		await settle();

		expect(store.data['healthy']).toEqual({ count: 2 });
		expect(store.errors['broken']).toEqual(validationError);
		expect(store.loading).toEqual([]);
	});

	it('keeps a panel loading while its current request is still in flight', async () => {
		const store = await storeWith(persisted('p1', 'counter'));

		store.refresh('dash-1');
		store.stagePanelUpdate({ id: 'p1', edits: { options: { filter: { id: 9 } } } });

		answer(calls[0]!, { count: 42 });
		await settle();

		expect(store.loading).toContain('p1');
	});

	it('ends with the latest variable when it changes during the first load', async () => {
		const store = await storeWith(persisted('p1', 'counter', { filter: { region: '{{ region }}' } }));

		store.setVariable('region', 'north');
		store.refresh('dash-1');
		store.setVariable('region', 'south');

		expect(calls).toHaveLength(2);
		expect(calls[1]!.query).toContain('south');

		answer(calls[1]!, { count: 'south' });
		answer(calls[0]!, { count: 'north' });
		await settle();

		expect(store.data['p1']).toEqual({ count: 'south' });
	});

	it('renders a panel with no query normally while a relational variable it uses is empty', async () => {
		extensionPanels.push({ id: 'returns-null', query: () => null });

		const store = await storeWith(
			persisted('customer', 'relational-variable', { field: 'customer' }),
			persisted('p1', 'returns-null', { customer: '{{ customer }}' })
		);

		store.refresh('dash-1');

		expect('p1' in store.data).toBe(false);
	});

	it('shows no data when a relational variable is cleared during a pending request', async () => {
		const store = await storeWith(
			persisted('customer', 'relational-variable', { field: 'customer' }),
			persisted('p1', 'counter', { filter: { customer: '{{ customer }}' } })
		);

		store.setVariable('customer', 5);
		store.refresh('dash-1');
		store.setVariable('customer', undefined);

		expect(store.data['p1']).toEqual({});

		calls[0]!.reject({
			response: {
				status: 400,
				data: { errors: [{ extensions: { graphqlErrors: [{ path: [aliasesOf(calls[0]!)[0]] }] } }] },
			},
		});

		await settle();

		expect(store.data['p1']).toEqual({});
		expect(store.errors['p1']).toBeUndefined();
	});

	it('sends only the working panel when built-in panels are incomplete or conflicting', async () => {
		useCollectionsStore().collections = [{ collection: 'orders', meta: { singleton: false } }] as any;

		useFieldsStore().fields = ['id', 'region', 'amount', 'group'].map((field) => ({
			collection: 'orders',
			field,
			type: field === 'amount' ? 'integer' : 'string',
		})) as any;

		const starOnly = {
			id: 'star-only',
			query: () => ({ collection: 'orders', query: { aggregate: { countDistinct: ['*'] } } }),
		};

		extensionPanels.push(metricPanel, metricListPanel, starOnly);

		const store = await storeWith(
			persisted('incomplete', 'metric', { collection: 'orders', function: 'countDistinct' }),
			persisted('conflicting', 'metric-list', {
				collection: 'orders',
				groupByField: 'group',
				aggregateFunction: 'count',
			}),
			persisted('unsendable', 'star-only'),
			persisted('working', 'metric', { collection: 'orders', function: 'count' })
		);

		store.refresh('dash-1');

		expect(calls).toHaveLength(1);
		expect(aliasesOf(calls[0]!)).toEqual(['query_00000000']);
		expect(calls[0]!.query).not.toContain('*');
		expect(calls[0]!.query).not.toContain('undefined');
		expect(calls[0]!.query).toContain('count: countAll');

		for (const panel of ['incomplete', 'conflicting', 'unsendable']) expect(panel in store.data).toBe(false);
	});
});
