// @vitest-environment jsdom
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import Markdown from '@/directives/markdown';
import CommentsSidebarDetail from './comments-sidebar-detail.vue';

type User = { id: string; first_name: string; last_name: string | null; email: string };

let comments: { id: number; comment: string }[] = [];
let users: User[] = [];

const apiGet = vi.fn(async (path: string, config?: { params?: Record<string, any> }) => {
	if (path === '/activity') {
		return {
			data: {
				data: comments.map(({ id, comment }) => ({
					id,
					action: 'comment',
					timestamp: new Date().toISOString(),
					user: { id: 'author', email: 'author@example.com', first_name: 'Author', last_name: null, avatar: null },
					revisions: [],
					comment,
				})),
			},
		};
	}

	if (path === '/users') {
		const ids: string[] = config?.params?.filter?.id?._in ?? [];
		return { data: { data: users.filter((user) => ids.includes(user.id)) } };
	}

	throw new Error(`Unexpected request to ${path}`);
});

vi.mock('@/api', () => ({
	default: { get: (path: string, config?: { params?: Record<string, any> }) => apiGet(path, config) },
}));

vi.mock('@/lang', async () => {
	const { createI18n } = await import('vue-i18n');
	return { i18n: createI18n({ legacy: false, locale: 'en-US', missingWarn: false, fallbackWarn: false }) };
});

vi.mock('./comment-input.vue', () => ({
	default: { name: 'CommentInputStub', template: '<div class="comment-input-stub" />' },
}));

vi.mock('./comment-item-header.vue', () => ({
	default: { name: 'CommentItemHeaderStub', template: '<div class="comment-item-header-stub" />' },
}));

enableAutoUnmount(afterEach);

const i18n = createI18n({ legacy: false, missingWarn: false, fallbackWarn: false });

const sam: User = { id: randomUUID(), first_name: 'Sam', last_name: null, email: 'sam@example.com' };

beforeEach(() => {
	comments = [];
	users = [sam];
	apiGet.mockClear();
});

function lookedUpIds() {
	return apiGet.mock.calls
		.filter(([path]) => path === '/users')
		.flatMap(([, config]) => (config?.params?.filter?.id?._in ?? []) as string[]);
}

async function mountComments(...texts: string[]) {
	comments = texts.map((comment, index) => ({ id: texts.length - index, comment }));

	const wrapper = mount(CommentsSidebarDetail, {
		props: { collection: 'articles', primaryKey: 1 },
		global: {
			plugins: [i18n],
			directives: { md: Markdown },
			stubs: {
				'sidebar-detail': { template: '<div class="sidebar-detail-stub"><slot /></div>' },
				'v-progress-linear': { template: '<div />' },
				'v-divider': { template: '<div><slot /></div>' },
			},
		},
	});

	await flushPromises();

	return wrapper;
}

function contentsOf(wrapper: VueWrapper) {
	return wrapper.findAll('.comment-item .content').map((content) => content.element as HTMLElement);
}

async function renderComments(...texts: string[]) {
	return contentsOf(await mountComments(...texts));
}

describe('comment rendering', () => {
	it('shows HTML in a comment as text', async () => {
		const payload = '<h1>TEST <p style="color:red">HTML INJECTION</p> <a href="//evil.com">Test Link</a></h1>';
		const [content] = await renderComments(payload);

		expect(content!.querySelector('h1, p[style], a')).toBeNull();
		expect(content!.textContent).toContain(payload);
	});

	it('keeps a style element in a comment out of the page', async () => {
		const [content] = await renderComments('Thanks for the update.\n\n<style>#app { display: none; }</style>');

		expect(content!.querySelector('style')).toBeNull();
		expect(content!.textContent).toContain('<style>#app { display: none; }</style>');
	});

	it('still renders markdown formatting and safe links', async () => {
		const [content] = await renderComments('**bold** `a < b` [docs](https://example.com)');
		const link = content!.querySelector('a');

		expect(content!.querySelector('strong')?.textContent).toBe('bold');
		expect(content!.querySelector('code')?.textContent).toBe('a < b');
		expect(link?.getAttribute('href')).toBe('https://example.com');
		expect(link?.getAttribute('target')).toBe('_blank');
		expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
	});

	it('drops an unsafe link destination and keeps a safe one', async () => {
		const [content] = await renderComments('[click](javascript:alert(1)) and [docs](https://example.com)');
		const links = [...content!.querySelectorAll('a')];

		expect(links.map((link) => link.getAttribute('href'))).toEqual([null, 'https://example.com']);
		expect(content!.innerHTML).not.toContain('javascript:');
	});

	it('shows the comment again after editing is cancelled', async () => {
		const wrapper = await mountComments(`**Looks good** @${sam.id}`);

		wrapper.findComponent({ name: 'CommentItemHeaderStub' }).vm.$emit('edit');
		await flushPromises();

		expect(contentsOf(wrapper)).toHaveLength(0);

		wrapper.findAllComponents({ name: 'CommentInputStub' }).at(-1)!.vm.$emit('cancel');
		await flushPromises();

		const [content] = contentsOf(wrapper);

		expect(content!.querySelector('strong')?.textContent).toBe('Looks good');
		expect(content!.querySelector('mark')?.textContent).toBe('Sam');
	});

	it('never runs or keeps scripts and event handlers', async () => {
		const [content] = await renderComments(
			'<script>window.injected = 1</script><img src="x" onerror="window.injected = 2">'
		);

		expect(content!.querySelector('script, [onerror]')).toBeNull();
	});
});

describe('mentions', () => {
	it('shows the name of a mentioned user', async () => {
		const [content] = await renderComments(`Thanks @${sam.id}, see above`);
		const marks = content!.querySelectorAll('mark');

		expect(marks).toHaveLength(1);
		expect(marks[0]!.textContent).toBe('Sam');
	});

	it('keeps the space before a mention', async () => {
		const [content] = await renderComments(`Thanks @${sam.id}`);

		expect(content!.textContent?.trim()).toBe('Thanks Sam');
	});

	it('shows a name containing HTML as text', async () => {
		const name = 'Sam <style>#app { outline: 6px solid orange; }</style>';
		users = [{ ...sam, first_name: name }];

		const [content] = await renderComments(`Thanks @${sam.id}`);

		expect(content!.querySelector('style')).toBeNull();
		expect(content!.querySelector('mark')?.textContent).toBe(name);
	});

	it('recognizes a mention at the start of a comment', async () => {
		const [content] = await renderComments(`@${sam.id} please review`);

		expect(content!.querySelector('mark')?.textContent).toBe('Sam');
		expect(content!.textContent).not.toContain(sam.id);
	});

	it('recognizes a mention after a line break', async () => {
		const [content] = await renderComments(`First line\n@${sam.id} please review`);

		expect(content!.querySelector('mark')?.textContent).toBe('Sam');
	});

	it('recognizes a comment that is only a mention', async () => {
		const [content] = await renderComments(`@${sam.id}`);

		expect(content!.querySelector('mark')?.textContent).toBe('Sam');
	});

	it.each([
		{ label: 'on its own', others: [] as string[] },
		{ label: 'when the user is also mentioned elsewhere', others: ['Thanks @MENTION'] },
	])('shows a formatted mention as the name in that formatting, $label', async ({ others }) => {
		const contents = await renderComments(`**@${sam.id}**`, ...others.map((other) => other.replace('MENTION', sam.id)));

		const formatted = contents.find((content) => content.querySelector('strong'));

		expect(formatted!.querySelector('strong > mark')?.textContent).toBe('Sam');
		expect(formatted!.textContent).not.toContain(sam.id);
	});

	it('leaves a mention inside a link address alone', async () => {
		const linked = randomUUID();
		const [content] = await renderComments(`Thanks @${sam.id}, see [the page](https://example.com/@${linked})`);

		expect(content!.querySelector('a')?.getAttribute('href')).toBe(`https://example.com/@${linked}`);
		expect(lookedUpIds()).toEqual([sam.id]);
	});

	it('leaves a mention inside inline code as written', async () => {
		const [content] = await renderComments(`Run \` @${sam.id}\` now`);

		expect(content!.querySelector('code')?.textContent).toBe(` @${sam.id}`);
		expect(content!.querySelector('code mark')).toBeNull();
		expect(apiGet.mock.calls.filter(([path]) => path === '/users')).toEqual([]);
	});

	it.each([
		{ label: 'after a space', text: 'Thanks LOOKALIKE' },
		{ label: 'at the start', text: 'LOOKALIKE thanks' },
	])('leaves text that only looks like a mention alone, $label', async ({ text }) => {
		const lookalike = '@zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz';
		const [content] = await renderComments(text.replace('LOOKALIKE', lookalike));

		expect(content!.textContent).toContain(lookalike);
		expect(lookedUpIds()).not.toContain(lookalike.slice(1));
	});

	it('keeps the mention text when the user has no name to show', async () => {
		const unknown = randomUUID();
		const [content] = await renderComments(`Thanks @${unknown}`);

		expect(content!.querySelector('mark')).toBeNull();
		expect(content!.textContent).toContain(`@${unknown}`);
	});
});
