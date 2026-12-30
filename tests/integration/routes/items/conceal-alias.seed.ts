import type { Api } from '../../fixtures/environment';
import type { PrimaryKeyType } from '../../fixtures/identities';
import { setupRequest } from '../../fixtures/request';
import { CreateCollection, CreateField, CreateFieldM2A, CreateFieldM2O } from '../../fixtures/schema';

export const SECRET_MASK = '**********';

export const NO_SECRET_TOKEN = 'ConcealAliasNoSecretToken';
export const TENANT_TOKEN = 'ConcealAliasTenantToken';

export type Collections = { root: string; left: string; right: string; blocks: string };

export type Row = { id: string | number; name: string; secret: string };

export type Scenario = {
	collections: Collections;
	root: Record<'A' | 'B', Row>;
	left: Record<'A' | 'B', Row>;
	right: Record<'A' | 'B', Row>;
};

export const collectionsFor = (pkType: PrimaryKeyType): Collections => ({
	root: `test_conceal_alias_root_${pkType}`,
	left: `test_conceal_alias_left_${pkType}`,
	right: `test_conceal_alias_right_${pkType}`,
	blocks: `test_conceal_alias_blocks_${pkType}`,
});

/**
 * Creates the root collection with two m2o relations and an m2a relation, over two related collections. Each of the
 * three collections has a plain `name` and a concealed `secret`.
 */
export async function createSchema(api: Api, pkType: PrimaryKeyType): Promise<Collections> {
	const collections = collectionsFor(pkType);

	for (const collection of [collections.right, collections.left, collections.root]) {
		await CreateCollection(api, { collection, primaryKeyType: pkType });
		await CreateField(api, { collection, field: 'name', type: 'string' });
		await CreateField(api, { collection, field: 'secret', type: 'string', meta: { special: ['conceal'] } });
	}

	await CreateField(api, { collection: collections.root, field: 'tenant', type: 'string' });

	await CreateFieldM2O(api, {
		collection: collections.left,
		field: 'other',
		otherCollection: collections.right,
		primaryKeyType: pkType,
	});

	for (const [field, otherCollection] of [
		['left', collections.left],
		['right', collections.right],
	] as const) {
		await CreateFieldM2O(api, { collection: collections.root, field, otherCollection, primaryKeyType: pkType });
	}

	await CreateFieldM2A(api, {
		collection: collections.root,
		field: 'blocks',
		relatedCollections: [collections.left, collections.right],
		junctionCollection: collections.blocks,
		primaryKeyType: pkType,
	});

	return collections;
}

async function createItem(api: Api, collection: string, body: Record<string, unknown>) {
	const response = await setupRequest(api.url)
		.post(`/items/${collection}`)
		.send(body)
		.set('Authorization', `Bearer ${api.adminToken}`);

	return response.body.data.id as string | number;
}

/** Creates one row per tenant in each collection, with every relation pointing at the same tenant's rows. */
export async function createRows(api: Api, pkType: PrimaryKeyType, collections: Collections): Promise<Scenario> {
	const row = async (collection: string, label: string, extra: Record<string, unknown> = {}): Promise<Row> => {
		const values = { name: `${label}-name`, secret: `${label}-secret-${pkType}` };

		const id = await createItem(api, collection, {
			...(pkType === 'string' ? { id: `${label}-${pkType}` } : {}),
			...values,
			...extra,
		});

		return { id, ...values };
	};

	const right = { A: await row(collections.right, 'right-A'), B: await row(collections.right, 'right-B') };

	const left = {
		A: await row(collections.left, 'left-A', { other: right.A.id }),
		B: await row(collections.left, 'left-B', { other: right.B.id }),
	};

	const rootRow = (tenant: 'A' | 'B') =>
		row(collections.root, `root-${tenant}`, {
			tenant,
			left: left[tenant].id,
			right: right[tenant].id,
			blocks: [
				{ collection: collections.left, item: String(left[tenant].id) },
				{ collection: collections.right, item: String(right[tenant].id) },
			],
		});

	return { collections, root: { A: await rootRow('A'), B: await rootRow('B') }, left, right };
}

async function createRoleUser(api: Api, name: string, token: string): Promise<string> {
	const role = await setupRequest(api.url)
		.post('/roles')
		.send({ name, admin_access: false, app_access: false })
		.set('Authorization', `Bearer ${api.adminToken}`);

	const roleId = role.body.data.id as string;

	await setupRequest(api.url)
		.post('/users')
		.send({ email: `${token.toLowerCase()}@tests.com`, password: 'ConcealAlias1', token, role: roleId })
		.set('Authorization', `Bearer ${api.adminToken}`);

	return roleId;
}

async function grantRead(
	api: Api,
	role: string,
	collection: string,
	fields: readonly string[],
	permissions: Record<string, unknown> = {}
) {
	await setupRequest(api.url)
		.post('/permissions')
		.send({ role, collection, action: 'read', fields, permissions })
		.set('Authorization', `Bearer ${api.adminToken}`);
}

/**
 * Creates a role that reads every root field except `secret`, and a role that reads only tenant A's root rows. Both
 * read the related collections in full.
 */
export async function createRoles(api: Api, collections: readonly Collections[]) {
	const noSecret = await createRoleUser(api, 'Conceal alias no secret', NO_SECRET_TOKEN);
	const tenant = await createRoleUser(api, 'Conceal alias tenant', TENANT_TOKEN);

	for (const { root, left, right, blocks } of collections) {
		await grantRead(api, noSecret, root, ['id', 'name', 'tenant', 'left', 'right', 'blocks']);
		await grantRead(api, tenant, root, ['*'], { tenant: { _eq: 'A' } });

		for (const role of [noSecret, tenant]) {
			for (const collection of [left, right, blocks]) {
				await grantRead(api, role, collection, ['*']);
			}
		}
	}
}
