import { enableAutoUnmount, mount } from '@vue/test-utils';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import VTemplateInput from './v-template-input.vue';

const captureGroup = '(@[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12})';

enableAutoUnmount(afterEach);

function mountInput(modelValue: string, items: Record<string, string> = {}) {
	return mount(VTemplateInput, {
		props: { captureGroup, triggerCharacter: '@', items, modelValue, multiline: true },
		attachTo: document.body,
	});
}

function visibleText(element: HTMLElement) {
	return element.innerText.replaceAll(String.fromCharCode(160), ' ');
}

describe('typed text', () => {
	it('keeps a typed < as text', async () => {
		const wrapper = mountInput('');
		const box = wrapper.element as HTMLElement;

		box.innerText = 'a <b c';
		await wrapper.trigger('input');

		expect(box.querySelector('b')).toBeNull();
		expect(visibleText(box)).toBe('a <b c');
		expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['a <b c']);
	});

	it('keeps text with < as text when it is loaded', () => {
		const wrapper = mountInput('x <style>#app { outline: red; }</style> y');
		const box = wrapper.element as HTMLElement;

		expect(box.querySelector('style')).toBeNull();
		expect(visibleText(box)).toBe('x <style>#app { outline: red; }</style> y');
	});
});

describe('mention previews', () => {
	it('shows a preview for a mention', () => {
		const id = randomUUID();
		const wrapper = mountInput(`Hi @${id}`, { [id]: 'Sam' });
		const marks = wrapper.findAll('mark.preview');

		expect(marks).toHaveLength(1);
		expect(marks[0]!.attributes('data-preview')).toBe('Sam');
		expect(marks[0]!.text()).toBe(`@${id}`);
	});

	it.each([
		{ label: 'a double quote', name: 'Sam "the reviewer"' },
		{ label: 'an entity', name: 'Tom &amp; Jerry' },
		{ label: '$&', name: 'Dollar $& sign' },
		{ label: "$'", name: "Tail $' end" },
		{ label: '$`', name: 'Head $` start' },
	])('keeps a name containing $label as the preview text', ({ name }) => {
		const id = randomUUID();
		const wrapper = mountInput(`Hi @${id} there`, { [id]: name });
		const marks = wrapper.findAll('mark.preview');

		expect(marks).toHaveLength(1);
		expect(marks[0]!.attributes('data-preview')).toBe(name);
		expect(Object.keys(marks[0]!.attributes()).sort()).toEqual(['class', 'contenteditable', 'data-preview']);
		expect(visibleText(wrapper.element as HTMLElement)).toBe(`Hi @${id} there`);
	});

	it('keeps two mentions intact when one name contains the other mention', () => {
		const first = randomUUID();
		const second = randomUUID();

		const wrapper = mountInput(`Hi @${first} and @${second} today`, {
			[first]: `Ann @${second} and more`,
			[second]: 'Bob',
		});

		const marks = wrapper.findAll('mark.preview');

		expect(marks.map((mark) => [mark.attributes('data-preview'), mark.text()])).toEqual([
			[`Ann @${second} and more`, `@${first}`],
			['Bob', `@${second}`],
		]);

		expect(visibleText(wrapper.element as HTMLElement)).toBe(`Hi @${first} and @${second} today`);
	});

	it('shows a preview for each repeat of the same mention', () => {
		const id = randomUUID();
		const wrapper = mountInput(`@${id} and @${id}`, { [id]: 'Sam' });
		const marks = wrapper.findAll('mark.preview');

		expect(marks.map((mark) => mark.attributes('data-preview'))).toEqual(['Sam', 'Sam']);
	});
});
