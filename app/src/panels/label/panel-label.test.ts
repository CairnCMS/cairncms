import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import label from './index';
import PanelLabel from './panel-label.vue';

enableAutoUnmount(afterEach);

afterEach(() => {
	document.documentElement.style.fontSize = '';
});

const textOf = (wrapper: ReturnType<typeof mount>) => wrapper.find('.label-text').element as HTMLElement;

describe('label panel', () => {
	it('applies its styling options to the text', () => {
		const wrapper = mount(PanelLabel, {
			props: {
				text: 'Revenue',
				whiteSpace: 'nowrap',
				textAlign: 'right',
				fontWeight: 300,
				fontStyle: 'italic',
				fontSize: '3rem',
				font: 'serif',
			},
		});

		const style = textOf(wrapper).style;

		expect(style.whiteSpace).toBe('nowrap');
		expect(style.textAlign).toBe('right');
		expect(style.fontWeight).toBe('300');
		expect(style.fontStyle).toBe('italic');
		expect(style.fontSize).toBe('3rem');
		expect(wrapper.find('.label').classes()).toContain('serif');
	});

	it('offers font sizes in rem', () => {
		const fields = typeof label.options === 'function' ? label.options({ options: {} }) : label.options ?? [];

		const choices = (fields.find((field) => field.field === 'fontSize')?.meta?.options?.['choices'] ?? []) as {
			value: string;
		}[];

		expect(choices.map(({ value }) => value)).toEqual(['2rem', '3rem', '4rem', 'auto']);
	});

	it('wraps text the same way by default in its settings and on the dashboard', () => {
		const fields = typeof label.options === 'function' ? label.options({ options: {} }) : label.options ?? [];
		const settingsDefault = fields.find((field) => field.field === 'whiteSpace')?.schema?.default_value;

		expect(settingsDefault).toBe('normal');
		expect(textOf(mount(PanelLabel, { props: { text: 'Revenue' } })).style.whiteSpace).toBe(settingsDefault);
	});

	it('shows a cleared label without failing', async () => {
		const rejections: unknown[] = [];
		const onRejection = (reason: unknown) => rejections.push(reason);
		process.on('unhandledRejection', onRejection);

		try {
			const wrapper = mount(PanelLabel, { props: { text: null, fontSize: 'auto' } });
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(rejections).toEqual([]);
			expect(textOf(wrapper).textContent?.trim()).toBe('');
		} finally {
			process.off('unhandledRejection', onRejection);
		}
	});

	it('still renders a font size saved in pixels', () => {
		const wrapper = mount(PanelLabel, { props: { text: 'Revenue', fontSize: '48px' } });

		expect(textOf(wrapper).style.fontSize).toBe('48px');
	});

	it('keeps the 8 by 6 minimum size, taller than the panel header', () => {
		expect([label.minWidth, label.minHeight]).toEqual([8, 6]);
		expect(label.minHeight! * 1.25).toBeGreaterThan(2.625);
	});
});

describe('label panel padding', () => {
	async function paddingFor(width: number, height: number, showHeader = false) {
		document.documentElement.style.fontSize = '20px';

		const wrapper = mount(PanelLabel, { props: { text: 'Revenue', showHeader } });
		const container = wrapper.find('.label').element as HTMLElement;

		Object.defineProperty(container, 'offsetWidth', { configurable: true, get: () => width });
		Object.defineProperty(container, 'offsetHeight', { configurable: true, get: () => height });

		await wrapper.setProps({ text: 'Revenue today' });
		await new Promise((resolve) => setTimeout(resolve, 0));

		const { paddingTop, paddingRight, paddingBottom, paddingLeft } = container.style;
		return paddingTop === paddingRight && paddingTop === paddingBottom && paddingTop === paddingLeft
			? paddingTop
			: [paddingTop, paddingRight, paddingBottom, paddingLeft].join(' ');
	}

	it.each([
		[800, 400, '1rem'],
		[200, 100, '0.75rem'],
	])('pads a %ix%i panel without a header by %s at a 20px root', async (width, height, expected) => {
		expect(await paddingFor(width, height)).toBe(expected);
	});

	it('uses fixed rem padding under a header', async () => {
		expect(await paddingFor(800, 400, true)).toMatch(/^0(px)? 0\.75rem 0\.75rem 0\.75rem$/);
	});
});
