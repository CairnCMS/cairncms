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
 * @throws If `key` is empty, or if the server answers with anything other than the copy or an empty 204.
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
			envelope: true,
			onResponse: (result: unknown) => {
				if (isFetchResponse(result)) return result.status === 204 ? null : unexpectedAnswer(result);

				const copy = isPlainObject(result) ? result['data'] : undefined;

				return isPlainObject(copy) ? copy : unexpectedAnswer();
			},
		};
	};

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unexpectedAnswer(response?: Response): Promise<never> {
	const errors = [{ message: 'The server did not answer with the dashboard copy.' }];

	// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- SDK callers read errors and response from a rejected request.
	return Promise.reject(response ? { errors, response } : { errors });
}
