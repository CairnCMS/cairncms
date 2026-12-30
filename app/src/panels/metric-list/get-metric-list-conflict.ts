export type MetricListConflict =
	| 'group-field-name'
	| 'group-matches-operation'
	| 'row-count-field'
	| 'relation-function';

export type MetricListOptions = {
	groupByField?: string | null;
	aggregateFunction?: string | null;
	aggregateField?: string | null;
};

/**
 * Returns the operation GraphQL sends for the aggregate: the scalar `countAll` for a row count, otherwise the function.
 */
export function getSentOperation({ aggregateFunction, aggregateField }: MetricListOptions): string | null {
	if (!aggregateFunction) return null;
	return aggregateField ? aggregateFunction : 'countAll';
}

/**
 * Finds a configuration whose names would collide with the aggregate response or sort, so the list would lose its
 * groups or follow something other than the aggregate. `fields` are the collection's field names, and `relations`
 * the names of its relational fields.
 */
export function getMetricListConflict(
	options: MetricListOptions,
	fields: string[],
	relations: string[]
): MetricListConflict | null {
	const operation = getSentOperation(options);

	if (options.groupByField === 'group') return 'group-field-name';
	if (operation && options.groupByField === operation) return 'group-matches-operation';
	if (operation === 'countAll' && fields.includes('countAll')) return 'row-count-field';

	if (options.aggregateField && options.aggregateFunction && relations.includes(options.aggregateFunction)) {
		return 'relation-function';
	}

	return null;
}
