import type { Accountability } from '@cairncms/types';
import { defineOperationApi, optionToString, toArray } from '@cairncms/utils';
import { NotificationsService } from '../../services/notifications.js';
import { getAccountabilityForRole } from '../../utils/get-accountability-for-role.js';

type Options = {
	recipient: string;
	subject: string;
	message?: unknown | null;
	permissions: string; // $public, $trigger, $full, or UUID of a role
	collection?: unknown;
	item?: unknown;
};

function optionalString(value: unknown): string | undefined {
	return value === undefined || value === null || value === '' ? undefined : optionToString(value);
}

export default defineOperationApi<Options>({
	id: 'notification',

	handler: async (
		{ recipient, subject, message, permissions, collection, item },
		{ accountability, database, getSchema }
	) => {
		const schema = await getSchema({ database });
		let customAccountability: Accountability | null;

		if (!permissions || permissions === '$trigger') {
			customAccountability = accountability;
		} else if (permissions === '$full') {
			customAccountability = null;
		} else if (permissions === '$public') {
			customAccountability = await getAccountabilityForRole(null, { database, schema, accountability });
		} else {
			customAccountability = await getAccountabilityForRole(permissions, { database, schema, accountability });
		}

		const notificationsService = new NotificationsService({
			schema: await getSchema({ database }),
			accountability: customAccountability,
			knex: database,
		});

		const messageString = message ? optionToString(message) : null;
		const collectionString = optionalString(collection);
		const itemString = optionalString(item);

		const payload = toArray(recipient).map((userId) => {
			return {
				recipient: userId,
				sender: customAccountability?.user ?? null,
				subject,
				message: messageString,
				...(collectionString === undefined ? {} : { collection: collectionString }),
				...(itemString === undefined ? {} : { item: itemString }),
			};
		});

		const result = await notificationsService.createMany(payload);

		return result;
	},
});
