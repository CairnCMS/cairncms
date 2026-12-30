import { afterEach, describe, expect, test } from 'vitest';
import { ref } from 'vue';
import { useAutoFontFit } from './use-auto-fit-text';

const MAX_READS = 5000;

/** Gives an element fixed dimensions in pixels. */
function sized(element: HTMLElement, width: number, height: number) {
	Object.defineProperty(element, 'offsetWidth', { configurable: true, get: () => width });
	Object.defineProperty(element, 'offsetHeight', { configurable: true, get: () => height });
	return element;
}

/** Gives an element dimensions that grow with its font size, and fails once it has been measured too often. */
function text(element: HTMLElement, widthPerPixel: number, heightPerPixel: number) {
	let reads = 0;

	const measure = (perPixel: number) => {
		if (++reads > MAX_READS) throw new Error('measured too many times');
		const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
		return parseFloat(element.style.fontSize || '0') * rootFontSize * perPixel;
	};

	Object.defineProperty(element, 'offsetWidth', { configurable: true, get: () => measure(widthPerPixel) });
	Object.defineProperty(element, 'offsetHeight', { configurable: true, get: () => measure(heightPerPixel) });
	return element;
}

function fit(parent: HTMLElement, child: HTMLElement) {
	useAutoFontFit(ref(parent), ref(child)).adjustFontSize();
	return child.style.fontSize;
}

afterEach(() => {
	document.documentElement.style.fontSize = '';
});

describe('useAutoFontFit', () => {
	test('settles on the largest size that fits and writes it in rem', () => {
		document.documentElement.style.fontSize = '16px';

		const fontSize = fit(sized(document.createElement('div'), 300, 100), text(document.createElement('p'), 5, 1.2));

		expect(fontSize).toMatch(/rem$/);
		expect(parseFloat(fontSize) * 16).toBeLessThanOrEqual(60);
		expect(parseFloat(fontSize) * 16).toBeGreaterThan(59.7);
	});

	test('scales with the root font size', () => {
		document.documentElement.style.fontSize = '20px';

		const fontSize = fit(sized(document.createElement('div'), 300, 100), text(document.createElement('p'), 5, 1.2));

		expect(parseFloat(fontSize)).toBeCloseTo(3, 1);
	});

	test.each([
		[0, 100],
		[300, 0],
		[0, 0],
	])('leaves the font size alone for a %ix%i container', (width, height) => {
		document.documentElement.style.fontSize = '16px';
		const child = text(document.createElement('p'), 5, 1.2);
		child.style.fontSize = '1rem';

		expect(fit(sized(document.createElement('div'), width, height), child)).toBe('1rem');
	});

	test('stops at the upper bound when the text never overflows', () => {
		document.documentElement.style.fontSize = '16px';

		const fontSize = fit(sized(document.createElement('div'), 300, 100), text(document.createElement('p'), 0, 0));

		expect(parseFloat(fontSize)).toBeLessThanOrEqual(32);
		expect(parseFloat(fontSize)).toBeGreaterThan(31.9);
	});
});
