import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import VSegmentedControl, { type SegmentedControlItem } from './v-segmented-control.vue';

const items: SegmentedControlItem[] = [
	{ text: 'Day', value: 'day' },
	{ text: 'Week', value: 'week' },
	{ text: 'Month', value: 'month' },
];

const mounted: VueWrapper[] = [];

function mountControl(props: { modelValue?: string | null; items?: SegmentedControlItem[]; disabled?: boolean }) {
	const wrapper = mount(VSegmentedControl, {
		props: { label: 'Period', items, ...props },
		attachTo: document.body,
	});

	mounted.push(wrapper);
	return wrapper;
}

const segments = (wrapper: VueWrapper) => wrapper.findAll('[role="radio"]');
const tabStops = (wrapper: VueWrapper) => segments(wrapper).map((segment) => segment.attributes('tabindex'));
const emitted = (wrapper: VueWrapper) => wrapper.emitted('update:modelValue') ?? [];

afterEach(() => {
	for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

describe('VSegmentedControl', () => {
	it('renders a labeled radio group with the checked segment marked', () => {
		const wrapper = mountControl({ modelValue: 'week' });

		expect(wrapper.attributes('role')).toBe('radiogroup');
		expect(wrapper.attributes('aria-label')).toBe('Period');
		expect(segments(wrapper).map((segment) => segment.text())).toEqual(['Day', 'Week', 'Month']);
		expect(segments(wrapper).map((segment) => segment.attributes('aria-checked'))).toEqual(['false', 'true', 'false']);
	});

	it('emits the value of a clicked segment, and nothing for the one already checked', async () => {
		const wrapper = mountControl({ modelValue: 'week' });

		await segments(wrapper)[2]!.trigger('click');
		await segments(wrapper)[1]!.trigger('click');

		expect(emitted(wrapper)).toEqual([['month']]);
	});

	it('emits nothing from a disabled segment or a disabled group', async () => {
		const withDisabledItem = mountControl({
			modelValue: 'day',
			items: [items[0]!, { ...items[1]!, disabled: true }, items[2]!],
		});

		await segments(withDisabledItem)[1]!.trigger('click');
		expect(emitted(withDisabledItem)).toEqual([]);

		const disabledGroup = mountControl({ modelValue: 'day', disabled: true });

		await segments(disabledGroup)[2]!.trigger('click');
		expect(emitted(disabledGroup)).toEqual([]);
		expect(disabledGroup.attributes('aria-disabled')).toBe('true');
	});

	it.each([
		['the checked segment', { modelValue: 'month' }, ['-1', '-1', '0']],
		['the first segment when none is checked', { modelValue: null }, ['0', '-1', '-1']],
		[
			'the first enabled segment when the checked one is disabled',
			{ modelValue: 'day', items: [{ ...items[0]!, disabled: true }, items[1]!, items[2]!] },
			['-1', '0', '-1'],
		],
		['no segment when every segment is disabled', { modelValue: 'day', disabled: true }, ['-1', '-1', '-1']],
	])('gives the tab stop to %s', (_case, props, expected) => {
		expect(tabStops(mountControl(props))).toEqual(expected);
	});

	it.each([
		['ArrowRight', 1, 'month'],
		['ArrowDown', 1, 'month'],
		['ArrowLeft', 1, 'day'],
		['ArrowUp', 1, 'day'],
		['ArrowRight', 2, 'day'],
		['ArrowLeft', 0, 'month'],
		['Home', 2, 'day'],
		['End', 0, 'month'],
	] as const)('selects and focuses the target of %s from segment %i', async (key, from, value) => {
		const wrapper = mountControl({ modelValue: items[from]!.value as string });

		await segments(wrapper)[from]!.trigger('keydown', { key });

		expect(emitted(wrapper)).toEqual([[value]]);
		expect(document.activeElement?.textContent?.trim()).toBe(items.find((item) => item.value === value)!.text);
	});

	it('skips a disabled segment when moving with the arrow keys', async () => {
		const wrapper = mountControl({
			modelValue: 'day',
			items: [items[0]!, { ...items[1]!, disabled: true }, items[2]!],
		});

		await segments(wrapper)[0]!.trigger('keydown', { key: 'ArrowRight' });

		expect(emitted(wrapper)).toEqual([['month']]);
	});

	it('ignores other keys', async () => {
		const wrapper = mountControl({ modelValue: 'day' });

		await segments(wrapper)[0]!.trigger('keydown', { key: 'a' });

		expect(emitted(wrapper)).toEqual([]);
	});
});
