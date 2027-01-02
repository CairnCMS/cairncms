import { ForbiddenException, InvalidPayloadException } from '@cairncms/exceptions';
import type { Accountability, Permission, SchemaOverview } from '@cairncms/types';
import Keyv from 'keyv';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';
import { getSqliteClient } from '../database/sqlite-driver.js';
import emitter from '../emitter.js';
import { DashboardDuplicatePostCommitFailedException } from '../exceptions/index.js';
import { DashboardsService } from './dashboards.js';

const state = vi.hoisted(() => ({
	env: { CACHE_AUTO_PURGE: true, CACHE_AUTO_PURGE_IGNORE_LIST: [] as string[], MAX_BATCH_MUTATION: 100 },
	cache: undefined as unknown as Keyv,
	clear: undefined as unknown as MockInstance<Keyv['clear']>,
}));

vi.mock('../env', async () => {
	const actual = (await vi.importActual('../env')) as { default: Record<string, any> };

	const env = new Proxy(actual.default, {
		get: (target, key: string) => (key in state.env ? (state.env as any)[key] : target[key]),
	});

	return { default: env, getEnv: () => env };
});

vi.mock('../cache.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../cache.js')>();
	const { vi: mock } = await import('vitest');

	return { ...actual, getCache: () => ({ cache: state.cache, systemCache: { clear: mock.fn() } }) };
});

vi.mock('../database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('sqlite'),
}));

const SOURCE = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const EMPTY = '10000000-0000-4000-8000-000000000003';
const LABEL = '20000000-0000-4000-8000-000000000001';
const METRIC = '20000000-0000-4000-8000-000000000002';
const OTHER_PANEL = '20000000-0000-4000-8000-000000000003';
const USER = '30000000-0000-4000-8000-000000000001';
const ROLE = '40000000-0000-4000-8000-000000000001';

function field(name: string, type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		field: name,
		defaultValue: null,
		nullable: true,
		generated: false,
		type,
		dbType: type,
		precision: null,
		scale: null,
		special: [],
		note: null,
		validation: null,
		alias: false,
		...extra,
	};
}

function collection(name: string, accountability: string | null, fields: Record<string, unknown>) {
	return { collection: name, primary: 'id', singleton: false, sortField: null, note: null, accountability, fields };
}

function relation(many: string, manyField: string, one: string, oneField: string | null) {
	return {
		collection: many,
		field: manyField,
		related_collection: one,
		schema: null,
		meta: {
			id: 1,
			many_collection: many,
			many_field: manyField,
			one_collection: one,
			one_field: oneField,
			one_collection_field: null,
			one_allowed_collections: null,
			junction_field: null,
			sort_field: null,
			one_deselect_action: 'nullify',
		},
	};
}

const uuid = (name: string) => field(name, 'uuid', { nullable: false, special: ['uuid'] });

const schema = {
	collections: {
		directus_dashboards: collection('directus_dashboards', 'all', {
			id: uuid('id'),
			name: field('name', 'string'),
			icon: field('icon', 'string'),
			note: field('note', 'text'),
			color: field('color', 'string'),
			date_created: field('date_created', 'timestamp', { special: ['date-created'] }),
			user_created: field('user_created', 'uuid', { special: ['user-created'] }),
			panels: field('panels', 'alias', { special: ['o2m'], alias: true }),
		}),
		directus_panels: collection('directus_panels', 'all', {
			id: uuid('id'),
			dashboard: field('dashboard', 'uuid'),
			name: field('name', 'string'),
			icon: field('icon', 'string'),
			color: field('color', 'string'),
			show_header: field('show_header', 'boolean', { special: ['cast-boolean'] }),
			note: field('note', 'text'),
			type: field('type', 'string'),
			position_x: field('position_x', 'integer'),
			position_y: field('position_y', 'integer'),
			width: field('width', 'integer'),
			height: field('height', 'integer'),
			options: field('options', 'json', { special: ['cast-json'] }),
			date_created: field('date_created', 'timestamp', { special: ['date-created'] }),
			user_created: field('user_created', 'uuid', { special: ['user-created'] }),
		}),
		directus_users: collection('directus_users', null, {
			id: uuid('id'),
			first_name: field('first_name', 'string'),
		}),
		directus_activity: collection('directus_activity', null, {
			id: field('id', 'integer', { nullable: false, generated: true }),
			action: field('action', 'string'),
			user: field('user', 'uuid'),
			timestamp: field('timestamp', 'timestamp'),
			ip: field('ip', 'string'),
			user_agent: field('user_agent', 'text'),
			collection: field('collection', 'string'),
			item: field('item', 'string'),
			origin: field('origin', 'string'),
		}),
		directus_revisions: collection('directus_revisions', null, {
			id: field('id', 'integer', { nullable: false, generated: true }),
			activity: field('activity', 'integer'),
			collection: field('collection', 'string'),
			item: field('item', 'string'),
			data: field('data', 'json', { special: ['cast-json'] }),
			delta: field('delta', 'json', { special: ['cast-json'] }),
			parent: field('parent', 'integer'),
		}),
	},
	relations: [
		relation('directus_panels', 'dashboard', 'directus_dashboards', 'panels'),
		relation('directus_dashboards', 'user_created', 'directus_users', null),
		relation('directus_panels', 'user_created', 'directus_users', null),
	],
} as unknown as SchemaOverview;

type Grant = Partial<Pick<Permission, 'fields' | 'presets' | 'permissions'>>;

function permission(collectionName: string, action: Permission['action'], grant: Grant = {}): Permission {
	return {
		role: ROLE,
		collection: collectionName,
		action,
		permissions: {},
		validation: null,
		presets: null,
		fields: ['*'],
		...grant,
	} as Permission;
}

function role(overrides: Permission[] = []): Accountability {
	const defaults = [
		permission('directus_dashboards', 'read'),
		permission('directus_dashboards', 'create'),
		permission('directus_panels', 'read'),
		permission('directus_panels', 'create'),
	];

	const permissions = [
		...defaults.filter(
			(base) => !overrides.some((grant) => grant.collection === base.collection && grant.action === base.action)
		),
		...overrides,
	];

	return {
		user: USER,
		role: ROLE,
		admin: false,
		app: true,
		permissions,
		ip: null,
		userAgent: null,
		origin: null,
	} as any;
}

describe('DashboardsService.duplicate on a real SQLite database', () => {
	let db: Knex;
	let dispatched: string[];

	beforeEach(async () => {
		state.env.CACHE_AUTO_PURGE = true;
		state.env.CACHE_AUTO_PURGE_IGNORE_LIST = [];
		state.env.MAX_BATCH_MUTATION = 100;
		state.cache = new Keyv();
		await state.cache.set('warm', 'entry');
		state.clear = vi.spyOn(state.cache, 'clear');

		dispatched = [];

		const emitAction = emitter.emitAction.bind(emitter);

		vi.spyOn(emitter, 'emitAction').mockImplementation((event, meta, context) => {
			const names = Array.isArray(event) ? event : [event];
			dispatched.push(...names.filter((name) => !name.endsWith('.read')));
			emitAction(event, meta, context);
		});

		db = knex.default({
			client: getSqliteClient(),
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
			acquireConnectionTimeout: 500,
		});

		await db.schema.createTable('directus_dashboards', (table) => {
			table.uuid('id').primary();
			table.string('name');
			table.string('icon');
			table.text('note');
			table.string('color');
			table.timestamp('date_created');
			table.uuid('user_created');
		});

		await db.schema.createTable('directus_panels', (table) => {
			table.uuid('id').primary();
			table.uuid('dashboard');
			table.string('name');
			table.string('icon');
			table.string('color');
			table.boolean('show_header');
			table.text('note');
			table.string('type');
			table.integer('position_x');
			table.integer('position_y');
			table.integer('width');
			table.integer('height');
			table.json('options');
			table.timestamp('date_created');
			table.uuid('user_created');
		});

		await db.schema.createTable('directus_users', (table) => {
			table.uuid('id').primary();
			table.string('first_name');
		});

		await db.schema.createTable('directus_activity', (table) => {
			table.increments('id');
			table.string('action');
			table.uuid('user');
			table.timestamp('timestamp');
			table.string('ip');
			table.text('user_agent');
			table.string('collection');
			table.string('item');
			table.string('origin');
		});

		await db.schema.createTable('directus_revisions', (table) => {
			table.increments('id');
			table.integer('activity');
			table.string('collection');
			table.string('item');
			table.json('data');
			table.json('delta');
			table.integer('parent');
		});

		await db('directus_users').insert({ id: USER, first_name: 'Ada' });

		await db('directus_dashboards').insert([
			{ id: SOURCE, name: 'Sales', icon: 'paid', note: 'Weekly', color: '#123456' },
			{ id: OTHER, name: 'Support', icon: 'help' },
			{ id: EMPTY, name: 'Empty' },
		]);

		await db('directus_panels').insert([
			{
				id: LABEL,
				dashboard: SOURCE,
				name: 'Heading',
				type: 'label',
				show_header: false,
				position_x: 1,
				position_y: 1,
				width: 12,
				height: 4,
				options: JSON.stringify({ text: 'Sales' }),
			},
			{
				id: METRIC,
				dashboard: SOURCE,
				name: 'Orders',
				type: 'metric',
				show_header: true,
				position_x: 13,
				position_y: 1,
				width: 8,
				height: 6,
				options: JSON.stringify({ collection: 'orders', function: 'count', filter: { status: { _eq: 'paid' } } }),
			},
			{
				id: OTHER_PANEL,
				dashboard: OTHER,
				name: 'Tickets',
				type: 'label',
				position_x: 1,
				position_y: 1,
				width: 6,
				height: 6,
				options: JSON.stringify({ text: 'Tickets' }),
			},
		]);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		emitter.offAll();
		await db.destroy();
	});

	function service(accountability: Accountability | null = null): DashboardsService {
		return new DashboardsService({ knex: db, schema, accountability });
	}

	async function panelsOf(dashboard: string) {
		const rows = await db('directus_panels').where({ dashboard }).orderBy('position_x');
		return rows.map((row) => ({ ...row, options: JSON.parse(row.options) }));
	}

	async function counts() {
		const count = async (table: string) => Number((await db(table).count({ count: '*' }).first())!['count']);

		return {
			dashboards: await count('directus_dashboards'),
			panels: await count('directus_panels'),
			activity: await count('directus_activity'),
			revisions: await count('directus_revisions'),
		};
	}

	async function expectRefused(
		run: () => Promise<unknown>,
		exception: new (...args: any[]) => Error,
		message?: string
	) {
		const before = await counts();
		const user = await db('directus_users').where({ id: USER }).first();
		const sourcePanels = await panelsOf(SOURCE);
		const otherPanels = await panelsOf(OTHER);

		const error = await run().then(
			() => undefined,
			(reason: unknown) => reason
		);

		expect(error).toBeInstanceOf(exception);
		if (message !== undefined) expect((error as Error).message).toBe(message);

		expect(await counts()).toEqual(before);
		expect(await db('directus_users').where({ id: USER }).first()).toEqual(user);
		expect(await panelsOf(SOURCE)).toEqual(sourcePanels);
		expect(await panelsOf(OTHER)).toEqual(otherPanels);
		expect(dispatched).toEqual([]);
		expect(state.clear).not.toHaveBeenCalled();
		expect(await state.cache.get('warm')).toBe('entry');
	}

	function recordCreateFilters(): string[] {
		const ran: string[] = [];

		for (const event of ['dashboards.create', 'panels.create']) {
			emitter.onFilter(event, (payload) => (ran.push(event), payload));
		}

		return ran;
	}

	function recordCreateActions(): string[] {
		const received: string[] = [];

		for (const event of ['dashboards.create', 'panels.create', 'activity.create', 'revisions.create']) {
			emitter.onAction(event, async () => void received.push(event));
		}

		return received;
	}

	// A rollback can restore the user even if an update filter already ran.
	function recordUserUpdates(): unknown[] {
		const updates: unknown[] = [];
		emitter.onFilter('users.update', (payload) => (updates.push(payload), payload));
		return updates;
	}

	describe('a copy the role can make', () => {
		it('copies the dashboard and its panels as new records with the same values', async () => {
			const copy = await service(role()).duplicate(SOURCE, { name: 'Sales (copy)' });

			const dashboard = await db('directus_dashboards').where({ id: copy }).first();
			expect(dashboard).toMatchObject({ name: 'Sales (copy)', icon: 'paid', note: 'Weekly', color: '#123456' });
			expect(dashboard.user_created).toBe(USER);

			const [original, copied] = [await panelsOf(SOURCE), await panelsOf(copy as string)];
			expect(copied).toHaveLength(2);

			for (const [index, panel] of copied.entries()) {
				expect(panel.id).not.toBe(original[index]!.id);
				expect(panel.dashboard).toBe(copy);

				expect(panel).toMatchObject({
					type: original[index]!.type,
					position_x: original[index]!.position_x,
					position_y: original[index]!.position_y,
					width: original[index]!.width,
					height: original[index]!.height,
					options: original[index]!.options,
				});
			}

			expect(await panelsOf(SOURCE)).toEqual(original);
		});

		it('copies a dashboard with no panels, without panel create permission', async () => {
			const withoutPanelCreate = role().permissions!.filter(
				(grant) => !(grant.collection === 'directus_panels' && grant.action === 'create')
			);

			const accountability = { ...role(), permissions: withoutPanelCreate } as Accountability;

			const copy = await service(accountability).duplicate(EMPTY);

			expect(await db('directus_dashboards').where({ id: copy }).first()).toMatchObject({ name: 'Empty' });
			expect(await panelsOf(copy as string)).toEqual([]);
		});

		it('sends only the fields the role can write, and leaves the rest to presets', async () => {
			const copy = await service(
				role([
					permission('directus_dashboards', 'create', { fields: ['icon'], presets: { name: 'From preset' } }),
					permission('directus_panels', 'create', {
						fields: ['dashboard', 'position_x', 'position_y', 'width', 'height', 'options'],
						presets: { type: 'label' },
					}),
				])
			).duplicate(EMPTY);

			expect(await db('directus_dashboards').where({ id: copy }).first()).toMatchObject({ name: 'From preset' });
		});

		it('takes the name from the body, then the source when writable, then the preset', async () => {
			const fromBody = await service(role()).duplicate(SOURCE, { name: 'Renamed' });
			const fromSource = await service(role()).duplicate(SOURCE);

			const fromPreset = await service(
				role([
					permission('directus_dashboards', 'create', {
						fields: ['icon', 'note', 'color'],
						presets: { name: 'Preset name' },
					}),
				])
			).duplicate(SOURCE);

			const names = await db('directus_dashboards')
				.whereIn('id', [fromBody, fromSource, fromPreset] as string[])
				.select('id', 'name');

			expect(Object.fromEntries(names.map(({ id, name }) => [id, name]))).toEqual({
				[fromBody as string]: 'Renamed',
				[fromSource as string]: 'Sales',
				[fromPreset as string]: 'Preset name',
			});
		});

		it('copies a panel whose preset-only type matches the source', async () => {
			const copy = await service(
				role([
					permission('directus_panels', 'create', {
						fields: ['dashboard', 'name', 'position_x', 'position_y', 'width', 'height', 'options'],
						presets: { type: 'label' },
					}),
				])
			).duplicate(OTHER);

			expect(await panelsOf(copy as string)).toEqual([expect.objectContaining({ type: 'label', name: 'Tickets' })]);
		});

		it('keeps a scalar creator and object options', async () => {
			const copy = await service(
				role([permission('directus_panels', 'create', { presets: { user_created: USER } })])
			).duplicate(SOURCE);

			const copied = await panelsOf(copy as string);
			expect(copied.map((panel) => panel.user_created)).toEqual([USER, USER]);

			expect(copied[1]!.options).toEqual({
				collection: 'orders',
				function: 'count',
				filter: { status: { _eq: 'paid' } },
			});
		});
	});

	describe('a copy the role cannot make', () => {
		it('refuses a dashboard preset that sets panels, before any hook runs', async () => {
			const ran = recordCreateFilters();

			await expectRefused(
				() =>
					service(
						role([permission('directus_dashboards', 'create', { presets: { panels: [{ id: OTHER_PANEL }] } })])
					).duplicate(SOURCE),
				InvalidPayloadException
			);

			expect(ran).toEqual([]);
		});

		it('refuses a panel preset that sets the panel key, before any hook runs', async () => {
			const ran = recordCreateFilters();

			await expectRefused(
				() =>
					service(role([permission('directus_panels', 'create', { presets: { id: OTHER_PANEL } })])).duplicate(SOURCE),
				InvalidPayloadException
			);

			expect(ran).toEqual([]);
		});

		it('refuses a panel create filter that sets an existing panel key', async () => {
			emitter.onFilter('panels.create', (payload: any) => ({ ...payload, id: OTHER_PANEL }));

			await expectRefused(
				() => service(role()).duplicate(SOURCE),
				InvalidPayloadException,
				'A copied panel must be a new panel.'
			);
		});

		it('refuses a panel create filter that moves a panel to another dashboard, before the panel is written', async () => {
			emitter.onFilter('panels.create', (payload: any) => ({ ...payload, dashboard: OTHER }));

			await expectRefused(
				() => service(role()).duplicate(SOURCE),
				InvalidPayloadException,
				'A copied panel must belong to the copy.'
			);
		});

		it('refuses a create filter that writes an extra panel into the copy', async () => {
			let added = false;

			emitter.onFilter('panels.create', async (payload: any, _meta, context: any) => {
				if (!added) {
					added = true;

					await context.database('directus_panels').insert({
						id: '20000000-0000-4000-8000-000000000009',
						dashboard: payload.dashboard,
						type: 'label',
						position_x: 30,
						position_y: 1,
						width: 6,
						height: 6,
						options: JSON.stringify({ text: 'Extra' }),
					});
				}

				return payload;
			});

			await expectRefused(() => service(role()).duplicate(SOURCE), InvalidPayloadException);
		});

		it('refuses a create filter that blanks the name', async () => {
			emitter.onFilter('dashboards.create', (payload: any) => ({ ...payload, name: '   ' }));

			await expectRefused(() => service(role()).duplicate(SOURCE), InvalidPayloadException);
		});

		it('refuses a panel preset that changes the copied options', async () => {
			await expectRefused(
				() =>
					service(
						role([
							permission('directus_panels', 'create', {
								presets: { options: { filter: { status: { _eq: 'open' } } } },
							}),
						])
					).duplicate(SOURCE),
				InvalidPayloadException
			);
		});

		it('refuses a preset-only type that differs from the source', async () => {
			await expectRefused(
				() =>
					service(
						role([
							permission('directus_panels', 'create', {
								fields: ['dashboard', 'name', 'position_x', 'position_y', 'width', 'height', 'options'],
								presets: { type: 'metric' },
							}),
						])
					).duplicate(OTHER),
				InvalidPayloadException
			);
		});

		it.each([
			['the dashboard', 'directus_dashboards'],
			['a panel', 'directus_panels'],
		])('refuses an object creator preset on %s, for a role that can update its own user', async (_name, target) => {
			const update = permission('directus_users', 'update', { fields: ['first_name'] });
			const creator = permission(target, 'create', { presets: { user_created: { id: USER, first_name: 'Changed' } } });
			const updates = recordUserUpdates();

			await expectRefused(() => service(role([update, creator])).duplicate(SOURCE), InvalidPayloadException);
			expect(updates).toEqual([]);
		});

		it.each([
			['the dashboard', 'dashboards.create'],
			['a panel', 'panels.create'],
		])('refuses a create filter that sets an object creator on %s, with no user update run', async (_name, event) => {
			emitter.onFilter(event, (payload: any) => ({ ...payload, user_created: { id: USER, first_name: 'Changed' } }));

			const update = permission('directus_users', 'update', { fields: ['first_name'] });
			const updates = recordUserUpdates();

			await expectRefused(() => service(role([update])).duplicate(SOURCE), InvalidPayloadException);
			expect(updates).toEqual([]);
		});

		it('refuses to run inside a transaction it did not open, before any hook or action runs', async () => {
			const ran = recordCreateFilters();
			const received = recordCreateActions();

			await expectRefused(
				() =>
					db.transaction((trx) =>
						new DashboardsService({ knex: trx, schema, accountability: role() }).duplicate(SOURCE)
					),
				Error,
				'A dashboard copy opens its own transaction. Call it from a service that is not bound to one.'
			);

			expect(ran).toEqual([]);
			expect(received).toEqual([]);
		});

		it('refuses a create filter that adds an existing panel, with no panel update run', async () => {
			emitter.onFilter('dashboards.create', (payload: any) => ({ ...payload, panels: [{ id: OTHER_PANEL }] }));

			const update = permission('directus_panels', 'update');
			const updates: unknown[] = [];
			emitter.onFilter('panels.update', (payload) => (updates.push(payload), payload));

			await expectRefused(() => service(role([update])).duplicate(SOURCE), InvalidPayloadException);
			expect(updates).toEqual([]);
		});

		it('refuses a role that cannot read a needed panel field', async () => {
			const read = permission('directus_panels', 'read', {
				fields: ['id', 'dashboard', 'name', 'type', 'position_x', 'position_y', 'width', 'height'],
			});

			await expectRefused(() => service(role([read])).duplicate(SOURCE), ForbiddenException);
		});

		it('refuses a role that cannot read the dashboard name', async () => {
			const read = permission('directus_dashboards', 'read', { fields: ['id', 'icon', 'note', 'color'] });

			await expectRefused(() => service(role([read])).duplicate(SOURCE), ForbiddenException);
		});

		it('refuses a role that cannot read the source dashboard', async () => {
			const read = permission('directus_dashboards', 'read', { permissions: { id: { _neq: SOURCE } } });

			await expectRefused(() => service(role([read])).duplicate(SOURCE), ForbiddenException);
		});

		it.each([
			['create panels', []],
			['write the panel parent', ['type', 'position_x', 'position_y', 'width', 'height', 'options']],
		])('refuses a role that cannot %s', async (_name, fields) => {
			const panelCreate =
				fields.length === 0 ? [] : [permission('directus_panels', 'create', { fields: fields as string[] })];

			const permissions = [
				...role().permissions!.filter(
					(grant) => !(grant.collection === 'directus_panels' && grant.action === 'create')
				),
				...panelCreate,
			];

			await expectRefused(
				() => service({ ...role(), permissions } as Accountability).duplicate(SOURCE),
				ForbiddenException
			);
		});

		it('refuses a copy that would cross the mutation limit, and allows one exactly at it', async () => {
			state.env.MAX_BATCH_MUTATION = 2;
			await expectRefused(() => service(role()).duplicate(SOURCE), Error);

			state.env.MAX_BATCH_MUTATION = 3;
			await expect(service(role()).duplicate(SOURCE)).resolves.toBeDefined();
		});
	});

	describe('events and cache', () => {
		it('purges once after commit, then dispatches every queued action, including the audit writes', async () => {
			const order: string[] = [];

			state.clear.mockImplementation(async () => {
				order.push('purge');
			});

			vi.mocked(emitter.emitAction).mockImplementation((event) => {
				const names = Array.isArray(event) ? event : [event];
				order.push(...names.filter((name) => !name.endsWith('.read')));
			});

			await service(role()).duplicate(SOURCE);

			expect(state.clear).toHaveBeenCalledTimes(1);
			expect(order[0]).toBe('purge');

			expect(order).toEqual(
				expect.arrayContaining(['dashboards.create', 'panels.create', 'activity.create', 'revisions.create'])
			);
		});

		it('clears a warm cache after commit', async () => {
			await service(role()).duplicate(SOURCE);

			expect(await state.cache.get('warm')).toBeUndefined();
		});

		it.each([
			['keeps the cache for an empty copy', EMPTY, 'entry'],
			['clears the cache for a copy with panels', SOURCE, undefined],
		])('%s when dashboards and activity are left out of purging', async (_name, source, expected) => {
			state.env.CACHE_AUTO_PURGE_IGNORE_LIST = ['directus_dashboards', 'directus_activity'];

			await service(role()).duplicate(source);

			expect(await state.cache.get('warm')).toBe(expected);
		});

		it.each([
			['clears the cache for a copy that records activity', true, undefined],
			['keeps the cache for a copy that records none', false, 'entry'],
		])('%s when dashboards and panels are left out of purging', async (_name, audited, expected) => {
			state.env.CACHE_AUTO_PURGE_IGNORE_LIST = ['directus_dashboards', 'directus_panels'];

			await service(audited ? role() : null).duplicate(SOURCE);

			expect(await state.cache.get('warm')).toBe(expected);
		});

		it('emits no action and purges nothing for a copy that rolls back after its writes', async () => {
			const actions = recordCreateActions();

			await expectRefused(
				() =>
					service(
						role([
							permission('directus_panels', 'create', {
								presets: { options: { filter: { status: { _eq: 'open' } } } },
							}),
						])
					).duplicate(SOURCE),
				InvalidPayloadException
			);

			expect(actions).toEqual([]);
		});

		it('reports a failed purge after commit as a saved copy, without its key', async () => {
			state.clear.mockRejectedValue(new Error('cache down'));

			const before = await counts();

			const error = await service(role())
				.duplicate(SOURCE)
				.catch((err) => err);

			expect(error).toBeInstanceOf(DashboardDuplicatePostCommitFailedException);
			expect(error.extensions).toEqual({ committed: true, phase: 'cache' });
			expect((await counts()).dashboards).toBe(before.dashboards + 1);
		});

		it('answers without waiting for a slow listener, and delivers every queued action once', async () => {
			let release!: () => void;
			const held = new Promise<void>((resolve) => (release = resolve));
			onTestFinished(() => release());

			const keys: Record<string, unknown[]> = {
				'dashboards.create': [],
				'panels.create': [],
				'activity.create': [],
				'revisions.create': [],
			};

			let finished = false;

			emitter.onAction('dashboards.create', async ({ key }) => {
				keys['dashboards.create']!.push(key);
				await held;
				finished = true;
			});

			for (const event of ['panels.create', 'activity.create', 'revisions.create']) {
				emitter.onAction(event, async ({ key }) => void keys[event]!.push(key));
			}

			const copy = await service(role()).duplicate(SOURCE);
			const panelIds = (await panelsOf(copy as string)).map((panel) => panel.id);

			expect(finished).toBe(false);
			expect(keys['dashboards.create']).toEqual([copy]);
			expect(panelIds).toHaveLength(2);
			expect([...keys['panels.create']!].sort()).toEqual([...panelIds].sort());
			expect(keys['activity.create']).toHaveLength(3);
			expect(keys['revisions.create']).toHaveLength(3);
		});

		it('still dispatches after a failed purge', async () => {
			state.clear.mockRejectedValue(new Error('cache down'));

			await service(role())
				.duplicate(SOURCE)
				.catch(() => undefined);

			expect(dispatched).toEqual(expect.arrayContaining(['dashboards.create', 'panels.create']));
		});
	});
});
