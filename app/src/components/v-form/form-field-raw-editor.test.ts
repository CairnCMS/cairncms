import { afterEach, describe, it, test, expect } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { createI18n } from 'vue-i18n';

import formFieldRawEditor from './form-field-raw-editor.vue';
import { GlobalMountOptions } from '@vue/test-utils/dist/types';
import type { FormField } from './types';

const i18n = createI18n({ legacy: false, missingWarn: false, fallbackWarn: false });

const global: GlobalMountOptions = {
	plugins: [i18n],
};

test('should render', () => {
	expect(formFieldRawEditor).toBeTruthy();

	const wrapper = mount(formFieldRawEditor, {
		props: {
			showModal: true,
			field: 'object',
			disabled: false,
			currentValue: '["id","new_content"]',
		},
		global,
	});

	expect(wrapper.html()).toMatchSnapshot();
});

it('should cancel with keydown', async () => {
	const wrapper = mount(formFieldRawEditor, {
		props: {
			showModal: true,
			field: 'object',
			disabled: false,
			currentValue: '["id","new_content"]',
		},
		global,
	});

	await wrapper.trigger('esc');
	await wrapper.vm.$nextTick();
	expect(wrapper.emitted().cancel.length).toBe(1);
});

it('should cancel with the cancel button', async () => {
	const wrapper = mount(formFieldRawEditor, {
		props: {
			showModal: true,
			field: 'object',
			disabled: false,
			currentValue: '["id","new_content"]',
		},
		global,
	});

	const button = wrapper.findAll('v-button').at(0);
	await button!.trigger('click');
	await wrapper.vm.$nextTick();
	expect(wrapper.emitted().cancel.length).toBe(1);
});

const Wrapper = { template: '<div><slot /></div>' };

const Editor = defineComponent({
	name: 'RawValueEditor',
	props: { value: { type: null, default: undefined } },
	emits: ['input'],
	template: '<div />',
});

const stubs = {
	'v-dialog': Wrapper,
	'v-card': Wrapper,
	'v-card-title': Wrapper,
	'v-card-text': Wrapper,
	'v-card-actions': Wrapper,
	'v-button': { template: '<button><slot /></button>' },
	'interface-input-code': Editor,
	'interface-system-raw-editor': Editor,
};

const opened: VueWrapper[] = [];

afterEach(() => {
	for (const wrapper of opened.splice(0)) wrapper.unmount();
});

function makeField(type: string, special: string[] | null = null): FormField {
	return { collection: 'test', field: 'value', type, name: 'Value', meta: { special } } as unknown as FormField;
}

async function openDialog(field: FormField, currentValue: unknown, { inOptions = false } = {}) {
	const wrapper = mount(formFieldRawEditor, {
		props: { showModal: false, field, disabled: false, currentValue },
		global: { plugins: [i18n], stubs, provide: inOptions ? { rawEditorEnabled: ref(true) } : {} },
	});

	opened.push(wrapper);
	await wrapper.setProps({ showModal: true });
	return wrapper;
}

function draft(wrapper: VueWrapper) {
	return wrapper.findComponent(Editor).props('value');
}

function edit(wrapper: VueWrapper, text: string | null) {
	wrapper.findComponent(Editor).vm.$emit('input', text);
}

async function clickDone(wrapper: VueWrapper) {
	await wrapper.findAll('button').at(1)!.trigger('click');
}

const jsonField = makeField('json');

describe('Raw value dialog keeps types', () => {
	it.each([
		['false', false, 'false'],
		['0', 0, '0'],
		["the string 'false'", 'false', '"false"'],
		['a string of JSON', '{"a":1}', '"{\\"a\\":1}"'],
		['a string holding a JSON string', '"{{op}}"', '"\\"{{op}}\\""'],
	])('shows %s in a JSON field and leaves it alone on Done', async (_label, value, shown) => {
		const wrapper = await openDialog(jsonField, value);

		expect(draft(wrapper)).toBe(shown);

		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toBeUndefined();
		expect(wrapper.emitted('cancel')).toHaveLength(1);
	});

	it('emits a string when a quoted string is edited', async () => {
		const wrapper = await openDialog(jsonField, 'false');

		edit(wrapper, '"true"');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toEqual([['true']]);
	});

	it('shows a string field as written and emits the edited text', async () => {
		const wrapper = await openDialog(makeField('string'), '{{ $trigger.order_id }}');

		expect(draft(wrapper)).toBe('{{ $trigger.order_id }}');

		edit(wrapper, '{{ $trigger.invoice_id }}');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toEqual([['{{ $trigger.invoice_id }}']]);
	});

	it('saves an edited flow secret reference in a string field as a reference', async () => {
		const wrapper = await openDialog(makeField('string'), { $flowSecret: 'PAYMENTS_URL' });

		expect(JSON.parse(draft(wrapper))).toEqual({ $flowSecret: 'PAYMENTS_URL' });

		edit(wrapper, '{"$flowSecret": "BILLING_URL"}');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toEqual([[{ $flowSecret: 'BILLING_URL' }]]);
	});

	it.each(['https://api.example.com/{{ $trigger.id }}', '{"region":"eu"}'])(
		'saves %j typed over a flow secret reference in a string field as text',
		async (text) => {
			const wrapper = await openDialog(makeField('string'), { $flowSecret: 'PAYMENTS_URL' });

			edit(wrapper, text);
			await clickDone(wrapper);

			expect(wrapper.emitted('setRawValue')).toEqual([[text]]);
		}
	);

	it('leaves a blank number field blank on Done', async () => {
		const wrapper = await openDialog(makeField('integer'), null);

		expect(draft(wrapper)).toBe('');

		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toBeUndefined();
	});
});

describe('Raw value dialog in Flow and Insights options', () => {
	it('emits text that is not valid JSON as written', async () => {
		const wrapper = await openDialog(jsonField, null, { inOptions: true });

		edit(wrapper, '{"a":');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toEqual([['{"a":']]);
	});

	it('emits valid JSON as its value', async () => {
		const wrapper = await openDialog(jsonField, null, { inOptions: true });

		edit(wrapper, '{"a": 1}');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toEqual([[{ a: 1 }]]);
	});
});

describe('Raw value dialog elsewhere', () => {
	it('stays open without submitting text that is not valid JSON', async () => {
		const wrapper = await openDialog(jsonField, null);

		edit(wrapper, '{"a":');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toBeUndefined();
		expect(wrapper.emitted('cancel')).toBeUndefined();
	});

	it('emits valid JSON as its value', async () => {
		const wrapper = await openDialog(jsonField, null);

		edit(wrapper, '{"a": 1}');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toEqual([[{ a: 1 }]]);
	});
});

describe('Raw value dialog clearing', () => {
	it('shows an empty draft when reopened on an empty value and leaves it alone on Done', async () => {
		const wrapper = await openDialog(jsonField, { a: 1 });

		await wrapper.setProps({ showModal: false });
		await wrapper.setProps({ currentValue: null, showModal: true });

		expect(draft(wrapper)).toBe('');

		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toBeUndefined();
	});

	it.each([
		['json', { a: 1 }],
		['csv', ['a', 'b']],
		['geometry.Point', { type: 'Point', coordinates: [1, 2] }],
	])('emits null when a %s field is emptied', async (type, value) => {
		const wrapper = await openDialog(makeField(type), value);

		edit(wrapper, '');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toEqual([[null]]);
	});

	it.each([
		['a one-to-many field', makeField('alias', ['o2m']), [1, 2]],
		['a many-to-one field cast to JSON', makeField('json', ['m2o', 'cast-json']), 5],
	])('submits nothing when %s is emptied', async (_label, field, value) => {
		const wrapper = await openDialog(field, value);

		edit(wrapper, '');
		await clickDone(wrapper);

		expect(wrapper.emitted('setRawValue')).toBeUndefined();
		expect(wrapper.emitted('cancel')).toBeUndefined();
	});
});
