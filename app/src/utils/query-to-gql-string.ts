import { useFieldsStore } from '@/stores/fields';
import { PANEL_FUNCTIONS, type PanelFunction } from '@/types/panels';
import { Filter, Query } from '@cairncms/types';
import { parseJSON, toArray } from '@cairncms/utils';
import { jsonToGraphQLQuery } from 'json-to-graphql-query';
import { isEmpty, pick, set, omitBy, isUndefined, transform } from 'lodash';
import { extractFieldFromFunction } from './extract-field-from-function';

type QueryInfo = { collection: string; key: string; query: Query };

export function queryToGqlString(queries: QueryInfo | QueryInfo[]): string | null {
	if (!queries || isEmpty(queries)) return null;

	const queryJSON: Record<string, any> = {
		query: {},
	};

	for (const query of toArray(queries)) {
		queryJSON.query[query.key] = formatQuery(query);
	}

	return jsonToGraphQLQuery(queryJSON);
}

export function formatQuery({ collection, query }: QueryInfo): Record<string, any> {
	const queryKeysInArguments: (keyof Query)[] = ['limit', 'sort', 'filter', 'offset', 'page', 'search'];

	const alias = collection.startsWith('directus_') ? collection.substring(9) : collection;

	const formattedQuery: Record<string, any> = {
		__args: omitBy(pick(query, ...queryKeysInArguments), isUndefined),
		__aliasFor: alias,
	};

	if (query?.aggregate && !isEmpty(query.aggregate)) {
		formattedQuery.__aliasFor = alias + '_aggregated';

		const { selections, countsRows } = getAggregateSelections(query.aggregate);

		for (const [operation, fields] of selections) {
			formattedQuery[operation] = Object.fromEntries(Array.from(fields, (field) => [field, true]));
		}

		// GraphQL has no `count { * }`, so a row count is the scalar `countAll`, aliased to `count` when it can be
		if (countsRows) {
			if (selections.has('count')) formattedQuery.countAll = true;
			else formattedQuery.count = { __aliasFor: 'countAll' };

			if (Array.isArray(formattedQuery.__args.sort)) {
				const rowCountSorts: Record<string, string> = { 'count.*': 'countAll', '-count.*': '-countAll' };
				formattedQuery.__args.sort = formattedQuery.__args.sort.map((sort: string) => rowCountSorts[sort] ?? sort);
			}
		}

		if (query.group) {
			formattedQuery.group = true;
			formattedQuery.__args.groupBy = query.group;
		}
	} else {
		const primaryKey = useFieldsStore().getPrimaryKeyFieldForCollection(collection)?.field;
		const fields = query.fields ?? (primaryKey ? [primaryKey] : []);

		for (const field of fields) {
			set(formattedQuery, field, true);
		}
	}

	if (query.deep) {
		// TBD @TODO
	}

	if (query.filter) {
		try {
			const filterValue = typeof query.filter === 'object' ? query.filter : parseJSON(String(query.filter));
			formattedQuery.__args.filter = replaceFuncs(filterValue);
		} catch {
			// Keep current value there
		}
	}

	return formattedQuery;
}

/**
 * Splits an aggregate into the per-field GraphQL selections it can send, and whether it asks for a row count.
 * A `*` entry is a row count for `count` and `countAll`, and can't be sent for any other operation. Operations
 * and fields come from stored panel options, so unsupported operations are left out and fields are only ever
 * set as own properties.
 */
function getAggregateSelections(aggregate: NonNullable<Query['aggregate']>) {
	const selections = new Map<PanelFunction, Set<string>>();
	let countsRows = false;

	for (const [operation, entries] of Object.entries(aggregate)) {
		const values = toArray<unknown>(entries ?? []);

		if (operation === 'countAll') {
			if (values.length > 0) countsRows = true;
			continue;
		}

		if (!isPanelFunction(operation)) continue;

		for (const entry of values) {
			if (entry === '*') {
				if (operation === 'count') countsRows = true;
				continue;
			}

			if (typeof entry !== 'string') continue;

			selections.set(operation, (selections.get(operation) ?? new Set<string>()).add(entry));
		}
	}

	return { selections, countsRows };
}

function isPanelFunction(operation: string): operation is PanelFunction {
	return (PANEL_FUNCTIONS as readonly string[]).includes(operation);
}

/**
 * Checks whether a panel query has something GraphQL can select. An aggregate whose only entries are `*` on
 * operations other than a row count has nothing to send.
 */
export function isSendableQuery(query: Query): boolean {
	if (!query?.aggregate || isEmpty(query.aggregate)) return true;

	const { selections, countsRows } = getAggregateSelections(query.aggregate);
	return countsRows || selections.size > 0;
}

/**
 * Replace functions from CairnCMS-Filter format to GraphQL format
 */
function replaceFuncs(filter?: Filter | null): null | undefined | Filter {
	if (!filter) return filter;

	return replaceFuncDeep(filter);

	function replaceFuncDeep(filter: Record<string, any>) {
		return transform(filter, (result: Record<string, any>, value, key) => {
			if (typeof key === 'string' && key.includes('(') && key.includes(')')) {
				const { fn, field } = extractFieldFromFunction(key);

				if (fn) {
					result[`${field}_func`] = {
						[fn]: value,
					};
				} else {
					result[key] = value;
				}
			} else {
				result[key] = value?.constructor === Object || value?.constructor === Array ? replaceFuncDeep(value) : value;
			}
		});
	}
}
