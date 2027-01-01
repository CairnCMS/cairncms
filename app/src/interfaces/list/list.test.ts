import { i18n } from '@/lang';
import type { DeepPartial, Field } from '@cairncms/types';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import List from './list.vue';

const stubs = {
	draggable: true,
	'v-list': true,
	'v-notice': true,
	'v-dialog': true,
	'v-icon': true,
	'render-template': true,
	'v-drawer': { template: '<div><slot name="actions" /><slot /></div>' },
	'v-button': {
		props: ['disabled'],
		emits: ['click'],
		template: '<button :class="$attrs.class" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
	},
	'v-form': { name: 'v-form', props: ['modelValue'], emits: ['update:modelValue'], template: '<div />' },
};

const headerFields: DeepPartial<Field>[] = [
	{ field: 'header', name: 'Header', type: 'string', meta: { required: true, interface: 'input' } },
	{ field: 'value', name: 'Value', type: 'string', meta: { required: true, interface: 'system-flow-secret' } },
];

const jsonFields: DeepPartial<Field>[] = [
	{ field: 'title', name: 'Title', type: 'string', meta: { required: true, interface: 'input' } },
	{ field: 'details', name: 'Details', type: 'json', meta: { required: true, interface: 'input-code' } },
];

async function saveButtonFor(fields: DeepPartial<Field>[], row: Record<string, unknown>) {
	const wrapper = mount(List, {
		props: { value: null, fields },
		global: { plugins: [i18n], stubs, directives: { tooltip: {} } },
	});

	await wrapper.find('.add-new').trigger('click');
	wrapper.findComponent({ name: 'v-form' }).vm.$emit('update:modelValue', row);
	await wrapper.vm.$nextTick();

	return wrapper.findAll('button').find((button) => !button.classes('add-new'))!;
}

describe('saving a list row', () => {
	it.each([
		['an empty value', null],
		['a flow secret with no name yet', { $flowSecret: '' }],
		['a flow secret with an invalid name', { $flowSecret: 'payments key' }],
	])('is disabled while a required flow secret field holds %s', async (_case, value) => {
		const save = await saveButtonFor(headerFields, { header: 'X-API-Key', value });

		expect(save.attributes('disabled')).toBeDefined();
	});

	it.each([
		['text', 'Bearer {{ $trigger.token }}'],
		['a named flow secret', { $flowSecret: 'PAYMENTS_KEY' }],
	])('is enabled once a required flow secret field holds %s', async (_case, value) => {
		const save = await saveButtonFor(headerFields, { header: 'X-API-Key', value });

		expect(save.attributes('disabled')).toBeUndefined();
	});

	it('is enabled for other fields whose data happens to look like a flow secret', async () => {
		const save = await saveButtonFor(jsonFields, { title: 'Example', details: { $flowSecret: 'example-name' } });

		expect(save.attributes('disabled')).toBeUndefined();
	});
});
