import type { Aggregate, SchemaOverview } from '@cairncms/types';
import { getRelationInfo } from './get-relation-info.js';

type AggregateOperation = keyof Aggregate | 'countAll';

const OPERATIONS = {
	avg: true,
	avgDistinct: true,
	count: true,
	countDistinct: true,
	sum: true,
	sumDistinct: true,
	min: true,
	max: true,
	countAll: true,
} satisfies Record<AggregateOperation, true>;

export type AggregateSortColumn = {
	column: string;
	field: string | null;
};

/**
 * Returns the result column the query builder names for one aggregate entry, or null for an operation it doesn't build.
 */
export function getAggregateColumn(operation: string, entry: string): string | null {
	if (!Object.hasOwn(OPERATIONS, operation)) return null;
	if (operation === 'countAll') return 'countAll';
	if (operation === 'count' && entry === '*') return 'count';
	return `${operation}->${entry}`;
}

/**
 * Resolves a sort operand, without its descending prefix, to an aggregate result column of the same query.
 * Returns null when the operand already means a field or relation, or names no column that can succeed.
 */
export function getAggregateSortColumn(
	schema: SchemaOverview,
	collection: string,
	aggregate: Aggregate | null | undefined,
	operand: string
): AggregateSortColumn | null {
	if (!aggregate) return null;

	const segments = operand.split('.');

	const entriesFor = (operation: string): unknown[] => {
		const entries: unknown = Object.hasOwn(aggregate, operation)
			? (aggregate as Record<string, unknown>)[operation]
			: undefined;

		return Array.isArray(entries) ? entries : [];
	};

	if (segments.length === 1) {
		const [name] = segments as [string];

		if (schema.collections[collection]?.fields[name]) return null;
		if (name === 'countAll' && entriesFor(name).length > 0) return { column: 'countAll', field: null };
		if (name === 'count' && entriesFor(name).includes('*')) return { column: 'count', field: null };

		return null;
	}

	if (segments.length !== 2) return null;

	const [operation, entry] = segments as [string, string];

	if (operation === 'countAll') return null;

	if (entry === '*') {
		return operation === 'count' && entriesFor(operation).includes('*') ? { column: 'count', field: null } : null;
	}

	if (getRelationInfo(schema.relations, collection, operation).relation) return null;
	if (!entriesFor(operation).includes(entry)) return null;

	const column = getAggregateColumn(operation, entry);

	return column ? { column, field: entry } : null;
}
