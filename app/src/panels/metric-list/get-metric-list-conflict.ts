import { getGroupConflict, getSentOperation as getOperation, type GroupConflict } from '@/utils/get-group-conflict';

export type MetricListConflict = GroupConflict | 'row-count-field' | 'relation-function';

export type MetricListOptions = {
	groupByField?: string | null;
	aggregateFunction?: string | null;
	aggregateField?: string | null;
};

export function getSentOperation({ aggregateFunction, aggregateField }: MetricListOptions): string | null {
	return getOperation(aggregateFunction, aggregateField);
}

export function getMetricListConflict(
	{ groupByField, aggregateFunction, aggregateField }: MetricListOptions,
	fields: string[],
	relations: string[]
): MetricListConflict | null {
	const conflict = getGroupConflict({ groups: [groupByField], aggregateFunction, aggregateField });
	if (conflict) return conflict;

	const operation = getOperation(aggregateFunction, aggregateField);

	// In sorts, the API gives a field named countAll or a matching relation path priority over the aggregate.
	if (operation === 'countAll' && fields.includes('countAll')) return 'row-count-field';
	if (aggregateField && aggregateFunction && relations.includes(aggregateFunction)) return 'relation-function';

	return null;
}
