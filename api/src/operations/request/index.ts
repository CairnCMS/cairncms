import { defineOperationApi, isValidJSON } from '@cairncms/utils';
import encodeUrl from 'encodeurl';
import { getAxios } from '../../request/index.js';
import { isAxiosError } from 'axios';

type Options = {
	url: string;
	method: string;
	body: Record<string, any> | string | null;
	headers?: { header: string; value: string }[] | null;
	query?: { name: string; value: unknown }[] | null;
};

/** Parameters follow any already written in the URL, and go before a fragment, which is never sent. */
function withQuery(url: string, query: Options['query']): string {
	if (!query || query.length === 0) return url;

	const hashAt = url.indexOf('#');
	const base = hashAt === -1 ? url : url.slice(0, hashAt);
	const fragment = hashAt === -1 ? '' : url.slice(hashAt);

	const parameters = query
		.map(({ name, value }) => `${encodeURIComponent(name)}=${encodeURIComponent(String(value ?? ''))}`)
		.join('&');

	// Only the first `?` starts the query, so a later one belongs to a value.
	const queryAt = base.indexOf('?');
	let separator = '&';
	if (queryAt === -1) separator = '?';
	else if (queryAt === base.length - 1 || base.endsWith('&')) separator = '';

	return `${base}${separator}${parameters}${fragment}`;
}

export default defineOperationApi<Options>({
	id: 'request',

	handler: async ({ url, method, body, headers, query }) => {
		const customHeaders =
			headers?.reduce((acc, { header, value }) => {
				acc[header] = value;
				return acc;
			}, {} as Record<string, string>) ?? {};

		if (!customHeaders['Content-Type'] && (typeof body === 'object' || isValidJSON(body))) {
			customHeaders['Content-Type'] = 'application/json';
		}

		const axios = await getAxios();

		try {
			const result = await axios({
				url: withQuery(encodeUrl(url), query),
				method,
				data: body,
				headers: customHeaders,
			});

			return { status: result.status, statusText: result.statusText, headers: result.headers, data: result.data };
		} catch (error: unknown) {
			if (isAxiosError(error)) {
				// eslint-disable-next-line @typescript-eslint/only-throw-error -- A flow operation's thrown value becomes the data on its reject path.
				throw JSON.stringify({
					status: error.response?.status,
					statusText: error.response?.statusText,
					headers: error.response?.headers,
					data: error.response?.data,
				});
			} else {
				throw error;
			}
		}
	},
});
