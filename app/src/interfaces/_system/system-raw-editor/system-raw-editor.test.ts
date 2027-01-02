import { applyOptionsData, optionToObject, toArray } from '@cairncms/utils';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import SystemRawEditor from './system-raw-editor.vue';

const fake = vi.hoisted(() => {
	type Handler = (doc: { getValue: () => string }, change: { origin: string }) => void;

	function createEditor(initial: string) {
		let text = initial;
		const handlers: Record<string, Handler[]> = {};

		const fire = (origin: string) => {
			for (const handler of handlers['change'] ?? []) handler({ getValue: () => text }, { origin });
		};

		return {
			getValue: () => text,
			setValue: vi.fn((value: string) => {
				text = value;
				fire('setValue');
			}),
			on: (event: string, handler: Handler) => {
				(handlers[event] ??= []).push(handler);
			},
			setOption: vi.fn(),
			type(value: string) {
				text = value;
				fire('+input');
			},
		};
	}

	return { createEditor, editors: [] as ReturnType<typeof createEditor>[] };
});

vi.mock('codemirror', () => {
	const CodeMirror = Object.assign(
		vi.fn((_element: unknown, options: { value: string }) => {
			const editor = fake.createEditor(options.value);
			fake.editors.push(editor);
			return editor;
		}),
		{ defineSimpleMode: vi.fn() }
	);

	return { default: CodeMirror };
});

vi.mock('codemirror/addon/mode/simple', () => ({}));

const i18n = createI18n({ legacy: false, missingWarn: false, fallbackWarn: false });

const mounted: VueWrapper[] = [];

async function mountEditor(props: Record<string, unknown>) {
	const wrapper = mount(SystemRawEditor, { props, global: { plugins: [i18n] } });
	mounted.push(wrapper);
	await flushPromises();
	return { wrapper, editor: fake.editors.at(-1)! };
}

afterEach(() => {
	for (const wrapper of mounted.splice(0)) wrapper.unmount();
	fake.editors.length = 0;
});

describe('SystemRawEditor display', () => {
	it('shows a string in a JSON field as written', async () => {
		const { editor } = await mountEditor({ type: 'json', value: '{"count": {{$last.count}}}' });

		expect(editor.getValue()).toBe('{"count": {{$last.count}}}');
	});

	it.each([
		['false', false, 'false'],
		['0', 0, '0'],
	])('shows %s in a JSON field', async (_label, value, expected) => {
		const { editor } = await mountEditor({ type: 'json', value });

		expect(editor.getValue()).toBe(expected);
	});
});

describe('SystemRawEditor input', () => {
	it('emits parsed JSON from a JSON field that started empty', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'json', value: undefined });

		editor.type('{"a": 1}');

		expect(wrapper.emitted('input')).toEqual([[{ a: 1 }]]);
	});

	it('emits parsed JSON from a CSV field', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'csv', value: null });

		editor.type('["a", "b"]');

		expect(wrapper.emitted('input')).toEqual([[['a', 'b']]]);
	});

	it('emits text that is not valid JSON as written', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'json', value: { count: 1 } });

		editor.type('{"count": {{$last.count}}}');

		expect(wrapper.emitted('input')).toEqual([['{"count": {{$last.count}}}']]);
	});

	it('emits null when the editor is cleared', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'json', value: { a: 1 } });

		editor.type('');

		expect(wrapper.emitted('input')).toEqual([[null]]);
	});

	it('emits text from a string field even when it looks like JSON', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'string', value: 'old' });

		editor.type('{"a": 1}');

		expect(wrapper.emitted('input')).toEqual([['{"a": 1}']]);
	});

	it('keeps an edited flow secret reference in a string field, through invalid JSON while typing', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'string', value: { $flowSecret: 'PAYMENTS_URL' } });

		editor.type('{"$flowSecret": "BILL');
		await wrapper.setProps({ value: '{"$flowSecret": "BILL' });
		editor.type('{"$flowSecret": "BILLING_URL"}');

		expect(wrapper.emitted('input')).toEqual([['{"$flowSecret": "BILL'], [{ $flowSecret: 'BILLING_URL' }]]);
	});

	it('emits other JSON typed over a flow secret reference in a string field as text', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'string', value: { $flowSecret: 'PAYMENTS_URL' } });

		editor.type('{"region":"eu"}');

		expect(wrapper.emitted('input')).toEqual([['{"region":"eu"}']]);
	});

	it.each([
		['a quoted template', '"{{ $trigger.body.count }}"', '5'],
		['an unquoted template', '{{ $trigger.body.count }}', 5],
	])('keeps %s as typed, so it resolves as written', async (_label, typed, resolved) => {
		const { wrapper, editor } = await mountEditor({ type: 'json', value: undefined });

		editor.type(typed);

		const [[stored]] = wrapper.emitted('input') as unknown[][];
		const data = { $trigger: { body: { count: 5 } } };

		expect(stored).toBe(typed);
		expect(optionToObject(applyOptionsData({ json: stored }, data)['json'])).toBe(resolved);
	});

	it('passes a quoted recipient in a CSV field without its quotes', async () => {
		const recipient = '6f0c6b0e-6a1f-4c5e-9d2a-1b2c3d4e5f60';
		const { wrapper, editor } = await mountEditor({ type: 'csv', value: undefined });

		editor.type(`"${recipient}"`);

		const [[stored]] = wrapper.emitted('input') as unknown[][];

		expect(stored).toBe(recipient);
		expect(toArray(applyOptionsData({ recipient: stored }, {})['recipient'])).toEqual([recipient]);
	});
});

describe('SystemRawEditor outside changes', () => {
	it('shows a value replaced from outside', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'string', value: '{{ $trigger.order_id }}' });

		await wrapper.setProps({ value: '{{ $trigger.invoice_id }}' });

		expect(editor.getValue()).toBe('{{ $trigger.invoice_id }}');
		expect(wrapper.emitted('input')).toBeUndefined();
	});

	it('leaves the text alone when its own edit comes back', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'json', value: undefined });

		editor.type('{"a":1}');
		await wrapper.setProps({ value: (wrapper.emitted('input')![0] as unknown[])[0] });

		expect(editor.setValue).not.toHaveBeenCalled();
		expect(editor.getValue()).toBe('{"a":1}');
	});

	it('shows an outside change back to the value it last emitted', async () => {
		const { wrapper, editor } = await mountEditor({ type: 'string', value: '' });

		editor.type('A');
		await wrapper.setProps({ value: 'A' });
		await wrapper.setProps({ value: 'B' });

		expect(editor.getValue()).toBe('B');

		await wrapper.setProps({ value: 'A' });

		expect(editor.getValue()).toBe('A');
		expect(wrapper.emitted('input')).toEqual([['A']]);
	});
});
