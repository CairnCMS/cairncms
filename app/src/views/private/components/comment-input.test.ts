// @vitest-environment jsdom
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { createI18n } from 'vue-i18n';
import CommentInput from './comment-input.vue';

vi.mock('@/api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

vi.mock('@/composables/use-shortcut', () => ({ useShortcut: vi.fn() }));

vi.mock('@/lang', async () => {
	const { createI18n } = await import('vue-i18n');
	return { i18n: createI18n({ legacy: false, locale: 'en-US', missingWarn: false, fallbackWarn: false }) };
});

enableAutoUnmount(afterEach);

const i18n = createI18n({ legacy: false, missingWarn: false, fallbackWarn: false });

const TemplateInputStub = defineComponent({
	name: 'VTemplateInput',
	props: {
		modelValue: { type: String, default: null },
		captureGroup: { type: String, default: '' },
		triggerCharacter: { type: String, default: '' },
		items: { type: Object, default: () => ({}) },
		multiline: { type: Boolean, default: false },
		placeholder: { type: String, default: '' },
	},
	template: '<div class="template-input-stub" />',
});

it('starts editing a comment from its stored markdown', () => {
	const id = randomUUID();
	const comment = `**Looks good** @${id}`;

	const wrapper = mount(CommentInput, {
		props: {
			refresh: vi.fn(),
			collection: 'articles',
			primaryKey: 1,
			existingComment: { id: 3, action: 'comment', user: null, timestamp: '', edited_on: null, comment },
			previews: { [id]: 'Sam' },
		},
		global: {
			plugins: [i18n],
			stubs: {
				'v-menu': { template: '<div><slot name="activator" /><slot /></div>' },
				'v-template-input': TemplateInputStub,
				'v-list': true,
				'v-button': true,
				'v-emoji-picker': true,
				'v-icon': true,
			},
		},
	});

	expect(wrapper.findComponent(TemplateInputStub).props('modelValue')).toBe(comment);
});
