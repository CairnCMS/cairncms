import VInput from '@/components/v-input.vue';
import VSegmentedControl from '@/components/v-segmented-control.vue';
import { i18n } from '@/lang';
import InterfaceSystemFlowSecret from '@/interfaces/_system/system-flow-secret/system-flow-secret.vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, ref } from 'vue';
import OperationDetail from './operation-detail.vue';

vi.mock('@/utils/notify', () => ({ notify: vi.fn() }));
vi.mock('@/composables/use-dialog-route', () => ({ useDialogRoute: () => ref(true) }));
vi.mock('@/extensions', () => ({ useExtensions: () => ({ operations: ref([]) }) }));

vi.mock('@/composables/use-extension', () => ({
	useExtension: () =>
		computed(() => ({
			id: 'request',
			name: 'Webhook / Request URL',
			options: [
				{ field: 'url', name: 'URL' },
				{ field: 'headers', name: 'Headers' },
			],
		})),
}));

// The step's options form, reduced to the URL field. The raw editor replaces the control or writes the value directly.
const UrlOptions = defineComponent({
	components: { InterfaceSystemFlowSecret },
	props: { modelValue: { type: Object, default: () => ({}) } },
	emits: ['update:modelValue'],
	setup() {
		return { raw: ref(false) };
	},
	template: `<div>
		<button class="toggle-raw" @click="raw = !raw" />
		<button class="raw-edit" @click="$emit('update:modelValue', { ...modelValue, url: { $flowSecret: 'not valid' } })" />
		<button
			class="fix-second-header"
			@click="$emit('update:modelValue', { ...modelValue, headers: [modelValue.headers[0], { ...modelValue.headers[1], value: { $flowSecret: 'VENDOR_KEY' } }] })"
		/>
		<interface-system-flow-secret
			v-if="!raw"
			:value="modelValue.url"
			field="url"
			@input="$emit('update:modelValue', { ...modelValue, url: $event })"
		/>
	</div>`,
});

const stubs = {
	'extension-options': UrlOptions,
	'v-drawer': { template: '<div><slot name="actions" /><slot /></div>' },
	'v-button': {
		props: ['disabled'],
		emits: ['click'],
		template: '<button class="done" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
	},
	'v-icon': { props: ['name'], template: '<i :data-name="name"></i>' },
	'v-divider': true,
	'v-fancy-select': true,
	'v-notice': { template: '<div :class="$attrs.class"><slot /></div>' },
};

function mountDrawer(options: Record<string, unknown>) {
	return mount(OperationDetail, {
		props: {
			primaryKey: 'flow-1',
			operationId: 'op-1',
			operation: { type: 'request', key: 'send', name: 'Send', options },
			existingOperationKeys: ['send'],
			flow: { id: 'flow-1', name: 'Contact sync' } as any,
		},
		global: {
			plugins: [i18n],
			components: { VInput, VSegmentedControl },
			stubs,
			directives: { tooltip: {}, focus: {} },
		},
	});
}

type Wrapper = ReturnType<typeof mountDrawer>;

const isDoneDisabled = (wrapper: Wrapper) => wrapper.find('button.done').attributes('disabled') !== undefined;

async function chooseUrlSource(wrapper: Wrapper, source: 'Value' | 'Flow secret') {
	const segments = wrapper.findComponent(InterfaceSystemFlowSecret).findAll('[role="radio"]');
	await segments.find((segment) => segment.text() === source)!.trigger('click');
}

async function typeUrlName(wrapper: Wrapper, name: string) {
	const input = wrapper.findComponent(InterfaceSystemFlowSecret).find<HTMLInputElement>('input');
	input.element.value = name;
	await input.trigger('input');
}

describe('the step drawer with a flow secret field', () => {
	it('keeps Done disabled until a chosen flow secret has a valid name, then saves the reference', async () => {
		const wrapper = mountDrawer({ url: 'https://api.example.com' });

		expect(isDoneDisabled(wrapper)).toBe(false);

		await chooseUrlSource(wrapper, 'Flow secret');
		expect(isDoneDisabled(wrapper)).toBe(true);

		await typeUrlName(wrapper, 'not.valid');
		expect(isDoneDisabled(wrapper)).toBe(true);

		await typeUrlName(wrapper, 'PAYMENTS_URL');
		expect(isDoneDisabled(wrapper)).toBe(false);

		await wrapper.find('button.done').trigger('click');

		expect(wrapper.emitted('save')).toEqual([
			[expect.objectContaining({ options: { url: { $flowSecret: 'PAYMENTS_URL' } } })],
		]);
	});

	it('saves a typed lowercase, hyphenated name in its formatted form', async () => {
		const wrapper = mountDrawer({ url: 'https://api.example.com' });

		await chooseUrlSource(wrapper, 'Flow secret');
		await typeUrlName(wrapper, 'payments-url');
		expect(isDoneDisabled(wrapper)).toBe(false);

		await wrapper.find('button.done').trigger('click');

		expect(wrapper.emitted('save')).toEqual([
			[expect.objectContaining({ options: { url: { $flowSecret: 'PAYMENTS_URL' } } })],
		]);
	});

	it('keeps Done disabled when the raw editor replaces a control holding an invalid name', async () => {
		const wrapper = mountDrawer({ url: 'https://api.example.com' });

		await chooseUrlSource(wrapper, 'Flow secret');
		await typeUrlName(wrapper, 'not.valid');
		await wrapper.find('.toggle-raw').trigger('click');

		expect(wrapper.findComponent(InterfaceSystemFlowSecret).exists()).toBe(false);
		expect(isDoneDisabled(wrapper)).toBe(true);
	});

	it('keeps Done disabled after a raw edit leaves an invalid reference', async () => {
		const wrapper = mountDrawer({ url: { $flowSecret: 'PAYMENTS_URL' } });

		expect(isDoneDisabled(wrapper)).toBe(false);

		await wrapper.find('.toggle-raw').trigger('click');
		await wrapper.find('.raw-edit').trigger('click');

		expect(isDoneDisabled(wrapper)).toBe(true);
	});

	it.each([
		['a stored URL reference', { url: { $flowSecret: 'not valid' } }],
		['a URL reference with no name yet', { url: { $flowSecret: '' } }],
		[
			'a header value whose row is closed',
			{ url: 'https://api.example.com', headers: [{ header: 'X-API-Key', value: { $flowSecret: 'not valid' } }] },
		],
	])('keeps Done disabled for an invalid name in %s', async (_case, options) => {
		const wrapper = mountDrawer(options);
		await wrapper.vm.$nextTick();

		expect(isDoneDisabled(wrapper)).toBe(true);
	});

	it('keeps Done disabled for an empty name in a closed header row, and enables it once the row is fixed', async () => {
		const wrapper = mountDrawer({
			url: 'https://api.example.com',
			headers: [
				{ header: 'Content-Type', value: 'application/json' },
				{ header: 'X-API-Key', value: { $flowSecret: '' } },
			],
		});

		expect(isDoneDisabled(wrapper)).toBe(true);

		await wrapper.find('.fix-second-header').trigger('click');

		expect(isDoneDisabled(wrapper)).toBe(false);
	});

	it('enables Done when every flow secret has a valid name', () => {
		const wrapper = mountDrawer({ url: { $flowSecret: 'PAYMENTS_URL' } });

		expect(isDoneDisabled(wrapper)).toBe(false);
	});

	it('enables Done again when the author goes back to a value', async () => {
		const wrapper = mountDrawer({ url: 'https://api.example.com' });

		await chooseUrlSource(wrapper, 'Flow secret');
		await chooseUrlSource(wrapper, 'Value');

		expect(isDoneDisabled(wrapper)).toBe(false);

		await wrapper.find('button.done').trigger('click');

		expect(wrapper.emitted('save')).toEqual([
			[expect.objectContaining({ options: { url: 'https://api.example.com' } })],
		]);
	});
});
