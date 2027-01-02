import { randomUUID } from 'node:crypto';
import { describe, expect } from 'vitest';
import type { Api } from '../../fixtures/environment';
import { createIdentityTest } from '../../fixtures/identities';
import { capturePrerequisite, requirePrerequisite, type Prerequisite } from '../../fixtures/prerequisite';
import request, { CreateItem, requestGraphQL, setupRequest } from '../../fixtures/request';
import { CreateCollection, CreateRole } from '../../fixtures/schema';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';

initializeFixtures();

const run = randomUUID().slice(0, 8);
const orders = `test_items_aggsort_orders_${run}`;
const labels = `test_items_aggsort_labels_${run}`;
const tenantToken = `AggSortTenant${run}`;

type CleanupResult = { ok: true } | { ok: false; reason: string };

async function deleteResource(api: Api, resource: string): Promise<CleanupResult> {
	try {
		if (!api.available()) return { ok: false, reason: 'API unavailable during aggregate sort fixture cleanup' };
		const response = await request(api.url).delete(resource).set('Authorization', `Bearer ${api.adminToken}`);

		if (response.statusCode >= 400 && response.statusCode !== 404) {
			return { ok: false, reason: `DELETE ${resource} on ${api.url} returned ${response.statusCode}` };
		}

		return { ok: true };
	} catch (error) {
		return { ok: false, reason: `DELETE ${resource} on ${api.url} threw ${String(error)}` };
	}
}

const test = createIdentityTest().extend<{ scenarioState: Prerequisite<true>; scenario: true }>({
	scenarioState: [
		async ({ apiState, identityState, teardownFailures }, use) => {
			if (!apiState.ok) return use(apiState);
			if (!identityState.ok) return use(identityState);
			const api = apiState.value;

			await capturePrerequisite<true>(
				async (ready) => {
					const cleanups: Array<{ run: () => Promise<CleanupResult> }> = [];

					try {
						const asAdminPost = (path: string, payload: Record<string, unknown>) =>
							setupRequest(api.url).post(path).set('Authorization', `Bearer ${api.adminToken}`).send(payload);

						const ordersCollection = await CreateCollection(api, {
							collection: orders,
							fields: [
								{ field: 'tenant', type: 'string' },
								{ field: 'region', type: 'string' },
								{ field: 'amount', type: 'integer' },
								{ field: 'cost', type: 'integer' },
								{ field: 'pin', type: 'integer', meta: { special: ['conceal'] } },
							],
						});

						cleanups.push({ run: () => deleteResource(api, `/collections/${orders}`) });
						expect(ordersCollection.collection).toBe(orders);

						const labelsCollection = await CreateCollection(api, {
							collection: labels,
							fields: [
								{ field: 'region', type: 'string' },
								{ field: 'sum', type: 'string' },
								{ field: 'amount', type: 'integer' },
							],
						});

						cleanups.push({ run: () => deleteResource(api, `/collections/${labels}`) });
						expect(labelsCollection.collection).toBe(labels);

						const role = await CreateRole(api, {
							name: `aggsort_tenant_${run}`,
							appAccessEnabled: false,
							adminAccessEnabled: false,
						});

						cleanups.push({ run: () => deleteResource(api, `/roles/${role?.id}`) });
						expect(role.id).toBeDefined();

						const user = await asAdminPost('/users', {
							token: tenantToken,
							email: `aggsort-tenant-${run}@example.com`,
							role: role.id,
						});

						cleanups.push({ run: () => deleteResource(api, `/users/${user.body?.data?.id}`) });
						expect(user.statusCode).toBe(200);

						const permission = await asAdminPost('/permissions', {
							role: role.id,
							collection: orders,
							action: 'read',
							fields: ['id', 'tenant', 'region', 'amount'],
							permissions: { tenant: { _eq: 'A' } },
						});

						expect(permission.statusCode).toBe(200);

						const rows: Array<[string, string, number]> = [
							['A', 'north', 5],
							['A', 'north', 5],
							['A', 'south', 20],
							['A', 'east', 3],
							['A', 'east', 3],
							['A', 'east', 3],
							['A', 'west', 1],
							['B', 'north', 500],
							['B', 'central', 1000],
						];

						for (const [tenant, region, amount] of rows) {
							await CreateItem(api, {
								collection: orders,
								item: { tenant, region, amount, cost: amount, pin: amount },
							});
						}

						for (const [region, sum, amount] of [
							['r1', 'b', 1],
							['r2', 'c', 5],
							['r3', 'a', 3],
						] as const) {
							await CreateItem(api, { collection: labels, item: { region, sum, amount } });
						}

						await ready(true);
					} finally {
						const failures: string[] = [];

						for (const cleanup of cleanups.reverse()) {
							const result = await cleanup.run();
							if (!result.ok) failures.push(result.reason);
						}

						if (failures.length)
							teardownFailures.push(new Error('Aggregate sort fixture cleanup failed: ' + failures.join(', ')));
					}
				},
				use,
				teardownFailures
			);
		},
		{ scope: 'file' },
	],
	scenario: [
		async ({ api, identities, scenarioState, task, skip }, use) => {
			void api;
			void identities;
			await use(requirePrerequisite(scenarioState, 'aggregate sort scenario', { task, skip }));
		},
		{ auto: true },
	],
});

function readRest(api: Api, token: string, collection: string, query: Record<string, unknown>) {
	return request(api.url).get(`/items/${collection}`).query(query).set('Authorization', `Bearer ${token}`);
}

function readGraphQL(api: Api, token: string, collection: string, args: Record<string, unknown>, selection: object) {
	return requestGraphQL(api.url, false, token, {
		query: { [`${collection}_aggregated`]: { __args: args, ...selection, group: true } },
	});
}

function graphQLRows(response: { body: any }, collection: string): any[] {
	return response.body.data?.[`${collection}_aggregated`] ?? [];
}

describe('sorting by aggregate results under row permissions', () => {
	test('returns the top groups of the tenant by total', async ({ api }) => {
		const rest = await readRest(api, tenantToken, orders, {
			aggregate: { sum: 'amount' },
			groupBy: ['region'],
			sort: '-sum.amount',
			limit: 2,
		});

		const graphQL = await readGraphQL(
			api,
			tenantToken,
			orders,
			{ groupBy: ['region'], sort: ['-sum.amount'], limit: 2 },
			{ sum: { amount: true } }
		);

		const expected = [
			['south', 20],
			['north', 10],
		];

		expect(rest.statusCode).toBe(200);
		expect(rest.body.data.map((row: any) => [row.region, Number(row.sum.amount)])).toEqual(expected);

		expect(graphQL.statusCode).toBe(200);
		expect(graphQLRows(graphQL, orders).map((row) => [row.group.region, row.sum.amount])).toEqual(expected);
	});

	test('returns the groups of the tenant by row count', async ({ api }) => {
		const rest = await readRest(api, tenantToken, orders, {
			aggregate: { count: '*' },
			groupBy: ['region'],
			sort: '-count,-region',
		});

		const graphQL = await readGraphQL(
			api,
			tenantToken,
			orders,
			{ groupBy: ['region'], sort: ['-countAll', '-region'] },
			{ countAll: true }
		);

		const expected = [
			['east', 3],
			['north', 2],
			['west', 1],
			['south', 1],
		];

		expect(rest.statusCode).toBe(200);
		expect(rest.body.data.map((row: any) => [row.region, Number(row.count)])).toEqual(expected);

		expect(graphQL.statusCode).toBe(200);
		expect(graphQLRows(graphQL, orders).map((row) => [row.group.region, row.countAll])).toEqual(expected);
	});

	test('rejects a sort by an aggregate of a field the tenant cannot read', async ({ api }) => {
		const rest = await readRest(api, tenantToken, orders, {
			aggregate: { sum: 'cost' },
			groupBy: ['region'],
			sort: '-sum.cost',
		});

		const graphQL = await readGraphQL(
			api,
			tenantToken,
			orders,
			{ groupBy: ['region'], sort: ['-sum.cost'] },
			{ sum: { cost: true } }
		);

		expect(rest.statusCode).toBe(403);
		expect(rest.body.data).toBeUndefined();

		expect(graphQL.statusCode).toBe(400);
		expect(graphQL.body.errors?.[0]?.extensions?.code).toBe('GRAPHQL_VALIDATION_EXCEPTION');
		expect(graphQLRows(graphQL, orders)).toEqual([]);
	});

	test('rejects a sort by a value-derived aggregate of a concealed field', async ({ api }) => {
		const rest = await readRest(api, api.adminToken, orders, {
			aggregate: { max: 'pin' },
			groupBy: ['region'],
			sort: '-max.pin',
		});

		const graphQL = await readGraphQL(
			api,
			api.adminToken,
			orders,
			{ groupBy: ['region'], sort: ['-max.pin'] },
			{ max: { pin: true } }
		);

		expect(rest.statusCode).toBe(400);
		expect(rest.body.errors?.[0]?.extensions?.code).toBe('INVALID_QUERY');
		expect(rest.body.data).toBeUndefined();

		expect(graphQL.statusCode).toBe(400);
		expect(graphQL.body.errors?.[0]?.extensions?.code).toBe('GRAPHQL_VALIDATION_EXCEPTION');
		expect(graphQLRows(graphQL, orders)).toEqual([]);
	});
});

describe('sorting by a field named after an aggregate operation', () => {
	test('keeps the field meaning of the name', async ({ api }) => {
		const rest = await readRest(api, api.adminToken, labels, {
			aggregate: { sum: 'amount' },
			groupBy: ['region', 'sum'],
			sort: 'sum',
		});

		const graphQL = await readGraphQL(
			api,
			api.adminToken,
			labels,
			{ groupBy: ['region', 'sum'], sort: ['sum'] },
			{ sum: { amount: true } }
		);

		expect(rest.statusCode).toBe(200);
		expect(rest.body.data.map((row: any) => row.region)).toEqual(['r3', 'r1', 'r2']);

		expect(graphQL.statusCode).toBe(200);
		expect(graphQLRows(graphQL, labels).map((row) => row.group.region)).toEqual(['r3', 'r1', 'r2']);
	});

	test('sorts by the aggregate through the operation and field', async ({ api }) => {
		const rest = await readRest(api, api.adminToken, labels, {
			aggregate: { sum: 'amount' },
			groupBy: ['region', 'sum'],
			sort: '-sum.amount',
		});

		const graphQL = await readGraphQL(
			api,
			api.adminToken,
			labels,
			{ groupBy: ['region', 'sum'], sort: ['-sum.amount'] },
			{ sum: { amount: true } }
		);

		expect(rest.statusCode).toBe(200);
		expect(rest.body.data.map((row: any) => row.region)).toEqual(['r2', 'r3', 'r1']);

		expect(graphQL.statusCode).toBe(200);
		expect(graphQLRows(graphQL, labels).map((row) => row.group.region)).toEqual(['r2', 'r3', 'r1']);
	});
});
