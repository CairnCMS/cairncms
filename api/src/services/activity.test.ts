import { Action } from '@cairncms/constants';
import type { SchemaOverview } from '@cairncms/types';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import logger from '../logger.js';
import { ActivityService } from './activity.js';
import { AuthorizationService } from './authorization.js';
import { ItemsService } from './items.js';
import { NotificationsService } from './notifications.js';
import { UsersService } from './users.js';

vi.mock('../database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

vi.mock('../env', () => {
	const MOCK_ENV = { PUBLIC_URL: 'http://localhost:8055' };

	return {
		default: MOCK_ENV,
		getEnv: () => MOCK_ENV,
	};
});

vi.mock('./mail', () => {
	const MailService = vi.fn();
	MailService.prototype.send = vi.fn().mockResolvedValue(undefined);

	return { MailService };
});

vi.mock('../utils/get-permissions', () => ({
	getPermissions: vi.fn().mockResolvedValue([]),
}));

const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

afterEach(() => {
	vi.restoreAllMocks();
});

describe('ActivityService.createOne', () => {
	it('keeps a saved comment and logs only a fixed message when its mention notification fails', async () => {
		const commenter = randomUUID();
		const mentioned = randomUUID();

		vi.spyOn(UsersService.prototype, 'readOne').mockImplementation(async (id) => ({
			id,
			first_name: 'Ada',
			last_name: 'Lovelace',
			email: 'ada@example.com',
			role: { id: 'reviewer', admin_access: false, app_access: true },
		}));

		vi.spyOn(UsersService.prototype, 'readByQuery').mockResolvedValue([
			{ id: mentioned, first_name: 'Ada', last_name: 'Lovelace' },
		]);

		vi.spyOn(AuthorizationService.prototype, 'checkAccess').mockResolvedValue();
		const save = vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue(7);

		vi.spyOn(NotificationsService.prototype, 'createOne').mockRejectedValue(
			new Error('insert into "directus_notifications" failed with binding "secret-binding-value"')
		);

		const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

		const service = new ActivityService({
			schema,
			accountability: { user: commenter, role: 'reviewer', admin: false },
		});

		const comment = {
			action: Action.COMMENT,
			comment: `Please review @${mentioned}`,
			collection: 'articles',
			item: '1',
		};

		await expect(service.createOne(comment)).resolves.toBe(7);
		expect(save).toHaveBeenCalledWith(comment, undefined);
		expect(logged.mock.calls).toEqual([[`Couldn't notify user ${mentioned} of a comment mention`]]);
	});

	it('quotes a mentioned name containing $ patterns as written', async () => {
		const commenter = randomUUID();
		const mentioned = randomUUID();

		vi.spyOn(UsersService.prototype, 'readOne').mockImplementation(async (id) => ({
			id,
			first_name: 'Sam',
			last_name: "$'",
			email: 'sam@example.com',
			role: { id: 'reviewer', admin_access: false, app_access: true },
		}));

		vi.spyOn(UsersService.prototype, 'readByQuery').mockResolvedValue([
			{ id: mentioned, first_name: 'Sam', last_name: "$'" },
		]);

		vi.spyOn(AuthorizationService.prototype, 'checkAccess').mockResolvedValue();
		vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue(7);
		const notify = vi.spyOn(NotificationsService.prototype, 'createOne').mockResolvedValue(1);

		const service = new ActivityService({
			schema,
			accountability: { user: commenter, role: 'reviewer', admin: false },
		});

		await service.createOne({
			action: Action.COMMENT,
			comment: `Please review @${mentioned} soon`,
			collection: 'articles',
			item: '1',
		});

		expect(notify).toHaveBeenCalledOnce();
		expect(notify.mock.calls[0]![0].message).toContain(`> Please review <em>Sam $'</em> soon\n`);
	});
});
