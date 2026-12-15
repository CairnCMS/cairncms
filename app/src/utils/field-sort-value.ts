import type { Field } from '@cairncms/types';

export function fieldSortValue(field: Field): number | null {
	const sort: unknown = field.meta?.sort;
	return sort === null || sort === undefined || sort === '' ? null : Number(sort);
}
