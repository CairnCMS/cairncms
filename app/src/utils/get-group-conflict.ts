import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';

export type GroupConflict = 'group-field-name' | 'group-matches-operation';

export type GroupedAggregate = {
	groups: (string | null | undefined)[];
	aggregateFunction?: string | null;
	aggregateField?: string | null;
};

export function getSentOperation(aggregateFunction?: string | null, aggregateField?: string | null): string | null {
	if (!aggregateFunction) return null;
	return aggregateField ? aggregateFunction : 'countAll';
}

/** The GraphQL resolver reserves `group` and omits aggregate keys when building the group object. */
export function getGroupConflict({
	groups,
	aggregateFunction,
	aggregateField,
}: GroupedAggregate): GroupConflict | null {
	const operation = getSentOperation(aggregateFunction, aggregateField);

	if (groups.includes('group')) return 'group-field-name';
	if (operation && groups.includes(operation)) return 'group-matches-operation';

	return null;
}

export function getCollectionFieldNames(collection: string) {
	const fieldsStore = useFieldsStore();
	const relationsStore = useRelationsStore();

	const readable = fieldsStore.getFieldsForCollection(collection);

	const fields = readable.map(({ field }) => field);
	const relations = fields.filter((field) => relationsStore.getRelationsForField(collection, field).length > 0);
	const columns = readable.filter(({ type }) => type !== 'alias').map(({ field }) => field);

	return { fields, relations, columns };
}
