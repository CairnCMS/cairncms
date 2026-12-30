import { describe, expect } from 'vitest';
import { apiTest, type Api } from '../../fixtures/environment';
import { PRIMARY_KEY_TYPES, type PrimaryKeyType } from '../../fixtures/identities';
import { capturePrerequisite, requirePrerequisite, type Prerequisite } from '../../fixtures/prerequisite';
import request from '../../fixtures/request';
import { initializeFixtures } from '../../harness/fixture-setup.mjs';
import {
	createRoles,
	createRows,
	createSchema,
	NO_SECRET_TOKEN,
	SECRET_MASK,
	TENANT_TOKEN,
	type Scenario,
} from './conceal-alias.seed';

initializeFixtures();

type Scenarios = Record<PrimaryKeyType, Scenario>;

const test = apiTest.extend<{ setupState: Prerequisite<Scenarios>; scenarios: Scenarios }>({
	setupState: [
		async ({ apiState, teardownFailures }, use) => {
			if (!apiState.ok) return use(apiState);
			const api = apiState.value;

			await capturePrerequisite<Scenarios>(
				async (ready) => {
					const scenarios = {} as Scenarios;

					for (const pkType of PRIMARY_KEY_TYPES) {
						const collections = await createSchema(api, pkType);
						scenarios[pkType] = await createRows(api, pkType, collections);
					}

					await createRoles(
						api,
						PRIMARY_KEY_TYPES.map((pkType) => scenarios[pkType].collections)
					);

					await ready(scenarios);
				},
				use,
				teardownFailures
			);
		},
		{ scope: 'file' },
	],
	scenarios: [
		async ({ setupState, task, skip }, use) => {
			await use(requirePrerequisite(setupState, 'concealed alias schema, rows, and roles', { task, skip }));
		},
		{ auto: true },
	],
});

type ReadQuery = {
	fields: string;
	alias?: Record<string, string>;
	deep?: Record<string, unknown>;
	sort?: string;
};

const readItems = (api: Api, token: string, collection: string, query: ReadQuery) =>
	request(api.url)
		.get(`/items/${collection}`)
		.query({
			fields: query.fields,
			sort: query.sort ?? 'name',
			...(query.alias ? { alias: JSON.stringify(query.alias) } : {}),
			...(query.deep ? { deep: JSON.stringify(query.deep) } : {}),
		})
		.set('Authorization', `Bearer ${token}`);

const readGraphQL = (api: Api, token: string, query: string) =>
	request(api.url).post('/graphql').send({ query }).set('Authorization', `Bearer ${token}`);

/** Every stored secret contains `-secret-`, so a response that holds none of them has none of the raw values. */
const expectNoRawSecrets = (body: unknown) => expect(JSON.stringify(body)).not.toMatch(/-secret-/);

describe.each(PRIMARY_KEY_TYPES)('concealed aliases, pkType: %s', (pkType) => {
	describe('per-level alias scoping', () => {
		test('masks a concealed root alias when a relation has its own aliases', async ({ api, scenarios }) => {
			const { collections, left } = scenarios[pkType];

			const response = await readItems(api, api.adminToken, collections.root, {
				fields: 't,left.n',
				alias: { t: 'secret' },
				deep: { left: { _alias: { n: 'name' } } },
			});

			expect(response.statusCode).toBe(200);

			expect(response.body.data).toEqual([
				{ t: SECRET_MASK, left: { n: left.A.name } },
				{ t: SECRET_MASK, left: { n: left.B.name } },
			]);

			expectNoRawSecrets(response.body);
		});

		for (const [order, fields] of [
			['left first', 'left.name,right.name'],
			['right first', 'right.name,left.name'],
		] as const) {
			test(`resolves each sibling relation through its own aliases, ${order}`, async ({ api, scenarios }) => {
				const { collections, right } = scenarios[pkType];

				const response = await readItems(api, api.adminToken, collections.root, {
					fields,
					deep: { left: { _alias: { name: 'secret' } } },
				});

				expect(response.statusCode).toBe(200);

				expect(response.body.data).toEqual([
					{ left: { name: SECRET_MASK }, right: { name: right.A.name } },
					{ left: { name: SECRET_MASK }, right: { name: right.B.name } },
				]);

				expectNoRawSecrets(response.body);
			});
		}

		test('returns aliased fields of an m2a item under their aliases, masking a concealed one', async ({
			api,
			scenarios,
		}) => {
			const { collections, left } = scenarios[pkType];
			const item = `item:${collections.left}`;

			const response = await readItems(api, api.adminToken, collections.root, {
				fields: `blocks.collection,blocks.${item}.n,blocks.${item}.s`,
				deep: { blocks: { [item]: { _alias: { n: 'name', s: 'secret' } } } },
			});

			expect(response.statusCode).toBe(200);

			const leftBlocks = response.body.data.map(
				(root: { blocks: { collection: string; item: unknown }[] }) =>
					root.blocks.find((block) => block.collection === collections.left)?.item
			);

			expect(leftBlocks).toEqual([
				{ n: left.A.name, s: SECRET_MASK },
				{ n: left.B.name, s: SECRET_MASK },
			]);

			expectNoRawSecrets(response.body);
		});
	});

	describe('masking controls', () => {
		test('masks a concealed GraphQL root alias when a nested level aliases a relation', async ({ api, scenarios }) => {
			const { collections, right } = scenarios[pkType];

			const response = await readGraphQL(
				api,
				api.adminToken,
				`query { ${collections.root}(sort: ["name"]) { t: secret left { x: other { name } } } }`
			);

			expect(response.statusCode).toBe(200);

			expect(response.body.data[collections.root]).toEqual([
				{ t: SECRET_MASK, left: { x: { name: right.A.name } } },
				{ t: SECRET_MASK, left: { x: { name: right.B.name } } },
			]);

			expectNoRawSecrets(response.body);
		});

		test('masks a concealed alias at a nested level', async ({ api, scenarios }) => {
			const { collections } = scenarios[pkType];

			const response = await readItems(api, api.adminToken, collections.root, {
				fields: 'left.s',
				deep: { left: { _alias: { s: 'secret' } } },
			});

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual([{ left: { s: SECRET_MASK } }, { left: { s: SECRET_MASK } }]);
			expectNoRawSecrets(response.body);
		});

		test('masks a concealed root alias without nested aliases', async ({ api, scenarios }) => {
			const { collections } = scenarios[pkType];

			const response = await readItems(api, api.adminToken, collections.root, {
				fields: 't',
				alias: { t: 'secret' },
			});

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual([{ t: SECRET_MASK }, { t: SECRET_MASK }]);
			expectNoRawSecrets(response.body);
		});

		test('returns a nested GraphQL scalar alias', async ({ api, scenarios }) => {
			const { collections, left } = scenarios[pkType];

			const response = await readGraphQL(
				api,
				api.adminToken,
				`query { ${collections.root}(sort: ["name"]) { left { n: name } } }`
			);

			expect(response.statusCode).toBe(200);

			expect(response.body.data[collections.root]).toEqual([
				{ left: { n: left.A.name } },
				{ left: { n: left.B.name } },
			]);

			expectNoRawSecrets(response.body);
		});
	});

	describe('permissions', () => {
		test('denies a REST alias of a concealed field the role cannot read', async ({ api, scenarios }) => {
			const { collections } = scenarios[pkType];

			const response = await readItems(api, NO_SECRET_TOKEN, collections.root, {
				fields: 't,left.n',
				alias: { t: 'secret' },
				deep: { left: { _alias: { n: 'name' } } },
			});

			expect(response.statusCode).toBe(403);
			expectNoRawSecrets(response.body);
		});

		test('rejects a GraphQL alias of a field missing from the role schema', async ({ api, scenarios }) => {
			const { collections } = scenarios[pkType];

			const response = await readGraphQL(api, NO_SECRET_TOKEN, `query { ${collections.root} { t: secret } }`);

			expect(response.statusCode).toBe(400);
			expect(response.body.data ?? null).toBeNull();

			const [error] = response.body.errors;

			expect(error.extensions.code).toBe('GRAPHQL_VALIDATION_EXCEPTION');

			expect(error.extensions.graphqlErrors).toContainEqual(
				expect.objectContaining({ message: expect.stringContaining('"secret"') })
			);

			expectNoRawSecrets(response.body);
		});

		test('keeps a tenant-limited role to its own rows, masked, with nested aliases', async ({ api, scenarios }) => {
			const { collections, left, root } = scenarios[pkType];

			const response = await readItems(api, TENANT_TOKEN, collections.root, {
				fields: 'tenant,t,left.n',
				alias: { t: 'secret' },
				deep: { left: { _alias: { n: 'name' } } },
			});

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual([{ tenant: 'A', t: SECRET_MASK, left: { n: left.A.name } }]);

			const body = JSON.stringify(response.body);

			expect(body).not.toContain(root.B.name);
			expect(body).not.toContain(left.B.name);
			expectNoRawSecrets(response.body);
		});
	});
});
