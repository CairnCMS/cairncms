import { i18n } from '@/lang';
import type { Field } from '@cairncms/types';
import { createTestingPinia } from '@pinia/testing';
import { shallowMount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import Draggable from 'vuedraggable';
import FieldsManagement from './fields-management.vue';

const holders = vi.hoisted(() => ({ fields: [] as Field[] }));

vi.mock('@cairncms/composables', async (importOriginal) => {
	const { ref } = await import('vue');

	return {
		...(await importOriginal<typeof import('@cairncms/composables')>()),
		useCollection: () => ({ fields: ref(holders.fields) }),
	};
});

const field = (name: string, sort: number, id: number) =>
	({
		collection: 'articles',
		field: name,
		type: 'string',
		meta: { id, collection: 'articles', field: name, sort, group: null, system: false },
	} as unknown as Field);

describe('FieldsManagement', () => {
	it('lists a field at position 0 before a field at position 1', () => {
		holders.fields = [field('added', 1, 2), field('existing', 0, 1)];

		const wrapper = shallowMount(FieldsManagement, {
			props: { collection: 'articles' },
			global: {
				plugins: [i18n, createTestingPinia({ createSpy: vi.fn })],
				stubs: {
					'v-button': true,
					'v-divider': true,
					'v-icon': true,
					'v-list': true,
					'v-list-item': true,
					'v-list-item-content': true,
					'v-list-item-icon': true,
					'v-menu': true,
				},
			},
		});

		const listed = wrapper.findComponent(Draggable).props('modelValue') as Field[];

		expect(listed.map((item) => item.field)).toEqual(['existing', 'added']);
	});
});
