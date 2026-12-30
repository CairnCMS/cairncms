import { i18n } from '@/lang';
import Presets from '@/modules/settings/routes/roles/permissions-detail/components/presets.vue';
import { useRelationsStore } from '@/stores/relations';
import { applyOptionsData } from '@cairncms/utils';
import { createTestingPinia } from '@pinia/testing';
import { mount, type VueWrapper } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import InputCode from './input-code.vue';

type LintHelper = (text: string, options: unknown, editor: unknown) => unknown[];

const fake = vi.hoisted(() => {
	type Handler = (editor: { getValue: () => string }, change: { origin: string }) => void;

	function createEditor(initial: string, initialOptions: Record<string, unknown>) {
		let text = initial;
		const handlers: Record<string, Handler[]> = {};
		const options: Record<string, unknown> = { ...initialOptions };

		const fire = (origin: string) => {
			for (const handler of handlers['change'] ?? []) handler({ getValue: () => text }, { origin });
		};

		return {
			options,
			state: {} as Record<string, unknown>,
			ready: () => (handlers['change']?.length ?? 0) > 0,
			getValue: () => text,
			setValue: vi.fn((value: string) => {
				text = value;
				fire('setValue');
			}),
			on: (event: string, handler: Handler) => {
				(handlers[event] ??= []).push(handler);
			},
			setOption: (name: string, value: unknown) => {
				options[name] = value;
			},
			type(value: string) {
				text = value;
				fire('+input');
			},
		};
	}

	return { createEditor, editors: [] as ReturnType<typeof createEditor>[], helpers: {} as Record<string, unknown> };
});

vi.mock('codemirror', () => {
	const CodeMirror = Object.assign(
		vi.fn((_element: unknown, options: { value: string } & Record<string, unknown>) => {
			const editor = fake.createEditor(options.value, options);
			fake.editors.push(editor);
			return editor;
		}),
		{
			registerHelper: (type: string, name: string, helper: unknown) => {
				fake.helpers[`${type}:${name}`] = helper;
			},
			Pos: (line: number, ch: number) => ({ line, ch }),
			modeInfo: [],
		}
	);

	return { default: CodeMirror };
});

vi.mock('./import-codemirror-mode', () => ({ default: vi.fn() }));
vi.mock('codemirror/mode/meta', () => ({}));
vi.mock('codemirror/mode/javascript/javascript.js', () => ({}));
vi.mock('codemirror/addon/comment/comment.js', () => ({}));
vi.mock('codemirror/addon/dialog/dialog.js', () => ({}));
vi.mock('codemirror/addon/display/placeholder.js', () => ({}));
vi.mock('codemirror/addon/lint/lint.js', () => ({}));
vi.mock('codemirror/addon/scroll/annotatescrollbar.js', () => ({}));
vi.mock('codemirror/addon/search/matchesonscrollbar.js', () => ({}));
vi.mock('codemirror/addon/search/search.js', () => ({}));
vi.mock('codemirror/addon/search/searchcursor.js', () => ({}));
vi.mock('codemirror/keymap/sublime.js', () => ({}));

const template = '{{ $trigger.body }}';
const mounted: VueWrapper[] = [];

async function nextEditor(index: number) {
	await vi.waitFor(() => {
		if (!fake.editors[index]?.ready()) throw new Error('editor not ready');
	});

	return fake.editors[index]!;
}

async function mountCode(value: unknown, { inForm = false, altOptions = {} } = {}) {
	const index = fake.editors.length;

	const wrapper = mount(InputCode, {
		props: { value, type: 'json', language: 'json', altOptions },
		global: {
			plugins: [i18n],
			stubs: { 'v-button': true, 'v-icon': true },
			directives: { tooltip: {} },
			provide: inForm ? { rawEditorEnabled: ref(true) } : {},
		},
	});

	mounted.push(wrapper);
	return { wrapper, editor: await nextEditor(index) };
}

function lint(text: string, editor: (typeof fake.editors)[number]) {
	const helper = fake.helpers['lint:json'] as LintHelper;
	return helper(text, undefined, editor);
}

afterEach(() => {
	for (const wrapper of mounted.splice(0)) wrapper.unmount();
	fake.editors.length = 0;
});

describe('InputCode in Flow and Insights options', () => {
	it('shows a whole-field template as written', async () => {
		const { editor } = await mountCode(template, { inForm: true });

		expect(editor.getValue()).toBe(template);
	});

	it('emits a whole-field template as text', async () => {
		const { wrapper, editor } = await mountCode(null, { inForm: true });

		editor.type(template);

		expect(wrapper.emitted('input')).toEqual([[template]]);
	});

	it('does not mark a whole-field template as a lint error', async () => {
		const { editor } = await mountCode(null, { inForm: true });

		expect(lint(template, editor)).toEqual([]);
	});

	it('accepts the template shape the runtime resolves to the raw value', () => {
		const data = { $trigger: { body: { a: 1 } } };

		expect(applyOptionsData({ value: template }, data)['value']).toEqual({ a: 1 });
	});
});

describe('InputCode elsewhere', () => {
	it('does not emit a whole-field template', async () => {
		const { wrapper, editor } = await mountCode(null);

		editor.type(template);

		expect(wrapper.emitted('input')).toBeUndefined();
	});

	it('still marks a whole-field template as a lint error', async () => {
		const { editor } = await mountCode(null);

		expect(lint(template, editor)).not.toEqual([]);
	});

	it('shows a JSON string literal without escaping it twice', async () => {
		const { editor } = await mountCode('"{{op}}"');

		expect(editor.getValue()).toBe('"{{op}}"');
	});

	it('shows false', async () => {
		const { editor } = await mountCode(false);

		expect(editor.getValue()).toBe('false');
	});

	it('keeps a quoted template as typed, like the inline raw editor', async () => {
		const { wrapper, editor } = await mountCode(null, { inForm: true });

		editor.type('"{{ $trigger.body.count }}"');

		expect(wrapper.emitted('input')).toEqual([['"{{ $trigger.body.count }}"']]);
	});
});

describe('InputCode lint settings', () => {
	it('keeps lint off when the caller turns it off', async () => {
		const { editor } = await mountCode(null, { inForm: true, altOptions: { lint: false } });

		expect(editor.options['lint']).toBe(false);
	});

	it.each([
		['a settings object', { delay: 50 }],
		['a lint function', () => []],
		['an annotator with its own options', { getAnnotations: () => [], schemaName: 'orders' }],
	])('leaves %s exactly as the caller supplied it', async (_label, lint) => {
		const { editor } = await mountCode(null, { inForm: true, altOptions: { lint } });

		expect(editor.options['lint']).toStrictEqual(lint);
	});

	it("still exempts a whole-field template with the caller's settings object", async () => {
		const { editor } = await mountCode(null, { inForm: true, altOptions: { lint: { delay: 50 } } });

		expect(lint(template, editor)).toEqual([]);
	});
});

describe('InputCode with two editors', () => {
	it.each([
		['the plain editor last', [true, false]],
		['the template editor last', [false, true]],
	])('lints each editor by its own setting with %s', async (_label, order) => {
		const editors: Record<string, (typeof fake.editors)[number]> = {};

		for (const inForm of order) {
			editors[inForm ? 'template' : 'plain'] = (await mountCode(null, { inForm })).editor;
		}

		expect(lint(template, editors['template']!)).toEqual([]);
		expect(lint(template, editors['plain']!)).not.toEqual([]);
	});
});

describe('Permission presets', () => {
	async function mountPresets() {
		setActivePinia(createTestingPinia({ createSpy: vi.fn, stubActions: false }));
		useRelationsStore().getRelationsForCollection = vi.fn(() => []);
		const index = fake.editors.length;

		const wrapper = mount(Presets, {
			props: { permission: { collection: 'articles', action: 'create', presets: { status: 'draft' } } as any },
			global: {
				plugins: [i18n],
				components: { 'interface-input-code': InputCode },
				stubs: { 'v-notice': true, 'v-button': true, 'v-icon': true },
				directives: { tooltip: {} },
			},
		});

		mounted.push(wrapper);
		return { wrapper, editor: await nextEditor(index) };
	}

	it('stages valid JSON', async () => {
		const { wrapper, editor } = await mountPresets();

		editor.type('{"status": "published"}');

		expect(wrapper.emitted('update:permission')).toEqual([
			[expect.objectContaining({ presets: { status: 'published' } })],
		]);
	});

	it('does not stage a whole-field template', async () => {
		const { wrapper, editor } = await mountPresets();

		editor.type('{{x}}');

		expect(wrapper.emitted('update:permission')).toBeUndefined();
	});
});
