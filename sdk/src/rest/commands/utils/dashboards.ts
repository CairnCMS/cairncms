import type { DirectusDashboard } from '../../../schema/dashboard.js';
import { isFetchResponse } from '../../../utils/is-response.js';
import type { RestCommand } from '../../types.js';
import { throwIfEmpty } from '../../utils/index.js';

/**
 * Copy a dashboard and the panels you can read.
 * If the API returns `DASHBOARD_DUPLICATE_POST_COMMIT_FAILED`, the copy already exists. Do not retry the request.
 *
 * @param key The primary key of the dashboard to copy.
 * @param data Pass `{ name: 'Weekly summary' }` to name the copy.
 *
 * @returns The fields you can read on the copy, or `null` if you can't read the copy.
 * @throws If `key` is empty.
 */
export const duplicateDashboard =
	<Schema>(
		key: DirectusDashboard<Schema>['id'],
		data: { name?: string } = {}
	): RestCommand<Partial<DirectusDashboard<Schema>> | null, Schema> =>
	() => {
		throwIfEmpty(key, 'Key cannot be empty');

		return {
			path: `/dashboards/${key}/duplicate`,
			body: JSON.stringify(data),
			method: 'POST',
			onResponse: (result) => (isFetchResponse(result) ? null : result),
		};
	};
