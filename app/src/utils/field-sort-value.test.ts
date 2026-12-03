import type { Field } from '@cairncms/types';
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useFormFields } from '@/composables/use-form-fields';
import { fieldSortValue } from './field-sort-value';

vi.mock('@/composables/use-extension', async () => {
	const { ref } = await import('vue');
	return { useExtension: () => ref(null) };
});

const field = (name: string, sort: unknown, id: number) =>
	({ collection: 'articles', field: name, type: 'string', meta: { id, field: name, sort } } as unknown as Field);

describe('fieldSortValue', () => {
	it.each([
		['a missing position', null, undefined],
		['a null position', null, null],
		['a blank position', null, ''],
		['position 0', 0, 0],
		['position 3', 3, 3],
		['an integer string', 2, '2'],
	])('reads %s as %s', (_label, expected, sort) => {
		expect(fieldSortValue(field('title', sort, 1))).toBe(expected);
	});

	it('reads a field without metadata as no position', () => {
		expect(fieldSortValue({ collection: 'articles', field: 'title', type: 'string', meta: null } as Field)).toBeNull();
	});

	it('agrees with the item form on a field at position 0 before a field at position 1', () => {
		const { formFields } = useFormFields(ref([field('added', 1, 2), field('existing', 0, 1)]));

		expect(formFields.value.map((item) => item.field)).toEqual(['existing', 'added']);
	});
});
