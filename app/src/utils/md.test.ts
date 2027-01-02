// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { md } from './md';

const advisoryPayload = '<h1>TEST <p style="color:red">HTML INJECTION</p> <a href="//evil.com">Test Link</a></h1>';

afterEach(() => {
	vi.restoreAllMocks();
});

function render(html: string) {
	const container = document.createElement('div');
	container.innerHTML = html;
	return container;
}

test('renders headings without generated id attributes', () => {
	expect(md('# Big Heading')).toBe('<h1>Big Heading</h1>\n');

	const container = document.createElement('div');
	container.innerHTML = md('# Big Heading');
	expect(container.querySelector('h1')?.hasAttribute('id')).toBe(false);
});

test.each([
	{ str: '### Heading Text', expected: '<h3>Heading Text</h3>\n' },
	{
		str: '<user@example.com>',
		expected: '<p><a target="_self" href="mailto:user@example.com">user@example.com</a></p>\n',
	},
])('renders "$str" into "$expected"', ({ str, expected }) => {
	expect(md(str)).toBe(expected);
});

test('links with target _blank keep the rel noopener noreferrer contract', () => {
	expect(md('[link](https://example.com)', { target: '_blank' })).toBe(
		'<p><a target="_blank" href="https://example.com" rel="noopener noreferrer">link</a></p>\n'
	);
});

test('sanitizes dangerous HTML in rendered markdown', () => {
	const clean = md('<script>alert(1)</script><img src=x onerror="alert(2)">');
	expect(clean).not.toContain('<script');
	expect(clean).not.toContain('onerror');
});

test('drops javascript URLs from links', () => {
	expect(md('[click](javascript:alert(1))')).not.toContain('javascript:');
});

test('writes rel once per render across repeated renders', () => {
	const setAttribute = vi.spyOn(Element.prototype, 'setAttribute');

	const relWritesPerRender = Array.from({ length: 3 }, () => {
		setAttribute.mockClear();
		md('[link](https://example.com)', { target: '_blank' });
		return setAttribute.mock.calls.filter(([name]) => name === 'rel').length;
	});

	expect(relWritesPerRender).toEqual([1, 1, 1]);
});

test('shows block HTML as text when HTML is turned off', () => {
	const container = render(md(advisoryPayload, { target: '_blank', html: false }));

	expect(container.querySelector('h1, p, a')).toBeNull();
	expect(container.textContent?.trim()).toBe(advisoryPayload);
});

test('shows inline HTML as text when HTML is turned off', () => {
	const container = render(md('hello <b>bold</b> end', { target: '_blank', html: false }));

	expect(container.querySelector('b')).toBeNull();
	expect(container.textContent?.trim()).toBe('hello <b>bold</b> end');
});

test('still renders markdown when HTML is turned off', () => {
	const container = render(md('**bold** `a < b` [link](https://example.com)', { target: '_blank', html: false }));
	const link = container.querySelector('a');

	expect(container.querySelector('strong')?.textContent).toBe('bold');
	expect(container.querySelector('code')?.textContent).toBe('a < b');
	expect(link?.getAttribute('href')).toBe('https://example.com');
	expect(link?.getAttribute('target')).toBe('_blank');
	expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
});

test('keeps each render to its own HTML setting', () => {
	const comment = () => render(md('<b>x</b>', { target: '_blank', html: false })).querySelector('b');
	const field = () => render(md('<b>x</b>')).querySelector('b');

	expect(comment()).toBeNull();
	expect(field()).not.toBeNull();
	expect(comment()).toBeNull();
	expect(field()).not.toBeNull();
});

test('keeps HTML where markdown allows it', () => {
	const container = render(md('<b>bold</b> and <span style="color: red">red</span>'));

	expect(container.querySelector('b')?.textContent).toBe('bold');
	expect(container.querySelector('span')?.getAttribute('style')).toBe('color: red');
});

test('drops a style element that follows other content', () => {
	const container = render(md('hi\n\n<style>body { display: none; }</style>'));

	expect(container.querySelector('style')).toBeNull();
	expect(container.textContent?.trim()).toBe('hi');
});

test('drops the attributes that open content above the page', () => {
	const container = render(
		md(
			'<button popovertarget="p" popovertargetaction="show">Open</button><div id="p" popover>Covered</div>' +
				'<button commandfor="d" command="show-modal">Open</button><dialog id="d">Covered</dialog>'
		)
	);

	expect(
		container.querySelector('[popover], [popovertarget], [popovertargetaction], [command], [commandfor]')
	).toBeNull();

	expect(container.querySelectorAll('button')).toHaveLength(2);
});
