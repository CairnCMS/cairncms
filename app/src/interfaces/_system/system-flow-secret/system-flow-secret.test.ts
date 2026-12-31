import { i18n } from '@/lang';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { flowSecretNamingKey, suggestFlowSecretName, toFlowSecretNaming, type FlowSecretNaming } from './context';
import InterfaceSystemFlowSecret from './system-flow-secret.vue';

vi.mock('@/utils/notify', () => ({ notify: vi.fn() }));

const stubs = {
	'v-input': {
		name: 'v-input',
		props: ['modelValue', 'placeholder', 'disabled'],
		emits: ['update:modelValue'],
		template: '<div class="v-input" :data-placeholder="placeholder"><slot name="append" /></div>',
	},
	'v-icon': {
		props: ['name', 'disabled'],
		emits: ['click'],
		template: '<i :class="$attrs.class" :data-name="name" @click="$emit(\'click\')"></i>',
	},
	'v-menu': { template: '<div><slot name="activator" :toggle="() => {}" /><slot /></div>' },
	'v-list': { template: '<div><slot /></div>' },
	'v-list-item': { emits: ['click'], template: '<div :class="$attrs.class" @click="$emit(\'click\')"><slot /></div>' },
	'v-list-item-content': { template: '<span><slot /></span>' },
};

function mountControl(
	props: { value: unknown; field?: string; nameFrom?: string },
	{
		values = {},
		naming = { flowName: 'Contact sync', stepName: null },
	}: { values?: Record<string, unknown>; naming?: FlowSecretNaming } = {}
) {
	const valuesRef = ref(values);
	const namingRef = ref(naming);

	const wrapper = mount(InterfaceSystemFlowSecret, {
		props,
		global: {
			plugins: [i18n],
			stubs,
			directives: { tooltip: {} },
			provide: { values: valuesRef, [flowSecretNamingKey as symbol]: namingRef },
		},
	});

	return { wrapper, valuesRef, namingRef };
}

const input = (wrapper: ReturnType<typeof mountControl>['wrapper']) => wrapper.findComponent({ name: 'v-input' });
const lastEmitted = (wrapper: ReturnType<typeof mountControl>['wrapper']) => wrapper.emitted('input')?.at(-1);

async function useFlowSecret(wrapper: ReturnType<typeof mountControl>['wrapper']) {
	await wrapper.find('.use-flow-secret').trigger('click');
}

describe('system-flow-secret', () => {
	it('emits typed text in Value mode, as the plain input does', async () => {
		const { wrapper } = mountControl({ value: null, field: 'url' });

		input(wrapper).vm.$emit('update:modelValue', 'https://api.example.com/{{ $trigger.id }}');
		expect(lastEmitted(wrapper)).toEqual(['https://api.example.com/{{ $trigger.id }}']);

		input(wrapper).vm.$emit('update:modelValue', null);
		expect(lastEmitted(wrapper)).toEqual([null]);
	});

	it('emits a reference for a well-formed name in Flow secret mode', async () => {
		const { wrapper } = mountControl({ value: null, field: 'url' });

		await useFlowSecret(wrapper);
		input(wrapper).vm.$emit('update:modelValue', 'PAYMENTS_URL');

		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'PAYMENTS_URL' }]);
	});

	it.each(['payments_url', 'PAYMENTS URL', 'PAYMENTS-URL'])(
		'says why %j is refused, and emits it as written so the drawer can refuse to save it',
		async (name) => {
			const { wrapper } = mountControl({ value: null, field: 'url' });

			await useFlowSecret(wrapper);
			input(wrapper).vm.$emit('update:modelValue', name);
			await wrapper.vm.$nextTick();

			expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: name }]);
			expect(wrapper.find('.invalid').text()).toBe('Use only uppercase letters, digits and underscores');
			expect(wrapper.find('.environment-variable').exists()).toBe(false);
		}
	);

	it('shows the variable to set and copies it', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

		const { wrapper } = mountControl({ value: { $flowSecret: 'PAYMENTS_AUTH' }, field: 'value' });

		expect(wrapper.find('.variable-name > span').text()).toBe('Environment variable');
		expect(wrapper.find('.variable-name code').element.textContent).toBe('CAIRNCMS_FLOW_PAYMENTS_AUTH');
		expect(wrapper.findAll('.variable-name code wbr')).toHaveLength(3);

		await wrapper.find('.copy').trigger('click');

		expect(writeText).toHaveBeenCalledWith('CAIRNCMS_FLOW_PAYMENTS_AUTH');
	});

	it('reads both stored forms', () => {
		const text = mountControl({ value: 'Bearer {{ $trigger.token }}', field: 'value' }).wrapper;
		expect(input(text).props('modelValue')).toBe('Bearer {{ $trigger.token }}');
		expect(text.find('.source').text()).toBe('Value');

		const reference = mountControl({ value: { $flowSecret: 'PAYMENTS_AUTH' }, field: 'value' }).wrapper;
		expect(input(reference).props('modelValue')).toBe('PAYMENTS_AUTH');
		expect(reference.find('.source').text()).toBe('Flow secret');
	});

	it.each([
		['a value', 'https://api.example.com', null],
		['a value', 'https://api.example.com', undefined],
		['a flow secret', { $flowSecret: 'PAYMENTS_URL' }, null],
		['a flow secret', { $flowSecret: 'PAYMENTS_URL' }, undefined],
	])('shows an empty value when the form clears %s to %s', async (_stored, value, cleared) => {
		const { wrapper } = mountControl({ value, field: 'url' });

		await wrapper.setProps({ value: cleared });

		expect(input(wrapper).props('modelValue')).toBeNull();
		expect(wrapper.find('.source').text()).toBe('Value');
	});

	it('keeps a saved name across Value and back, with each emitted value fed back to it', async () => {
		const { wrapper } = mountControl({ value: { $flowSecret: 'VENDOR_URL' }, field: 'url' });

		await wrapper.find('.use-value').trigger('click');
		expect(lastEmitted(wrapper)).toEqual([null]);
		await wrapper.setProps({ value: null });

		await useFlowSecret(wrapper);
		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'VENDOR_URL' }]);
		await wrapper.setProps({ value: { $flowSecret: 'VENDOR_URL' } });

		expect(input(wrapper).props('modelValue')).toBe('VENDOR_URL');
	});

	it('forgets the name when the form clears a shown flow secret', async () => {
		const { wrapper } = mountControl({ value: { $flowSecret: 'VENDOR_URL' }, field: 'url' });

		await wrapper.setProps({ value: null });
		await useFlowSecret(wrapper);

		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: '' }]);
	});

	it('shows a stored malformed reference as a flow secret with its problem', () => {
		const { wrapper } = mountControl({ value: { $flowSecret: 'not valid' }, field: 'url' });

		expect(input(wrapper).props('modelValue')).toBe('not valid');
		expect(wrapper.find('.invalid').exists()).toBe(true);
	});

	it('keeps each mode’s text when switching between them', async () => {
		const { wrapper } = mountControl({ value: 'https://api.example.com', field: 'url' });

		await useFlowSecret(wrapper);
		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: '' }]);

		input(wrapper).vm.$emit('update:modelValue', 'PAYMENTS_URL');
		await wrapper.find('.use-value').trigger('click');

		expect(lastEmitted(wrapper)).toEqual(['https://api.example.com']);
	});

	describe('the suggested name', () => {
		it('uses the flow name and the field when the step is unnamed', async () => {
			const { wrapper } = mountControl({ value: null, field: 'url' });

			await useFlowSecret(wrapper);
			await wrapper.find('.suggest').trigger('click');

			expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'CONTACT_SYNC_URL' }]);
		});

		it('reads an unsaved header name from its own row', async () => {
			const { wrapper } = mountControl(
				{ value: null, field: 'value', nameFrom: 'header' },
				{ values: { header: 'Authorization' } }
			);

			await useFlowSecret(wrapper);
			await wrapper.find('.suggest').trigger('click');

			expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'CONTACT_SYNC_AUTHORIZATION' }]);
		});

		it('gives two named steps in one flow different names', async () => {
			const names = [];

			for (const stepName of ['Stripe', 'Mailchimp']) {
				const { wrapper } = mountControl(
					{ value: null, field: 'value', nameFrom: 'header' },
					{ values: { header: 'Authorization' }, naming: { flowName: 'Contact sync', stepName } }
				);

				await useFlowSecret(wrapper);
				await wrapper.find('.suggest').trigger('click');
				names.push(lastEmitted(wrapper));
			}

			expect(names).toEqual([
				[{ $flowSecret: 'CONTACT_SYNC_STRIPE_AUTHORIZATION' }],
				[{ $flowSecret: 'CONTACT_SYNC_MAILCHIMP_AUTHORIZATION' }],
			]);
		});

		it('fills in only when pressed, and leaves a filled-in or typed name alone afterwards', async () => {
			const { wrapper, valuesRef, namingRef } = mountControl(
				{ value: null, field: 'value', nameFrom: 'header' },
				{ values: { header: 'Authorization' } }
			);

			await useFlowSecret(wrapper);
			input(wrapper).vm.$emit('update:modelValue', 'CRM_AUTH');
			const emittedBefore = wrapper.emitted('input')!.length;

			namingRef.value = { flowName: 'Renamed flow', stepName: 'Renamed step' };
			valuesRef.value = { header: 'X-Api-Key' };
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('input')).toHaveLength(emittedBefore);
			expect(input(wrapper).props('modelValue')).toBe('CRM_AUTH');

			await wrapper.find('.suggest').trigger('click');
			expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'RENAMED_FLOW_RENAMED_STEP_X_API_KEY' }]);

			namingRef.value = { flowName: 'Contact sync', stepName: null };
			await wrapper.vm.$nextTick();

			expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'RENAMED_FLOW_RENAMED_STEP_X_API_KEY' }]);
		});

		it('is disabled when every part is empty', async () => {
			const { wrapper } = mountControl(
				{ value: null, field: 'value', nameFrom: 'header' },
				{ values: { header: '---' }, naming: { flowName: '!!!', stepName: null } }
			);

			await useFlowSecret(wrapper);

			expect(wrapper.find('.suggest').attributes('disabled')).toBeDefined();

			await wrapper.find('.suggest').trigger('click');
			expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: '' }]);
		});
	});
});

describe('suggestFlowSecretName', () => {
	it.each([
		[['Café Sync', null, 'Authorization'], 'CAF_SYNC_AUTHORIZATION'],
		[['Billing & Invoices!', 'Step #2', 'X-API--Key'], 'BILLING_INVOICES_STEP_2_X_API_KEY'],
		[['2024 import', null, 'url'], '2024_IMPORT_URL'],
		[['__Contact   sync__', '  ', 'api_key'], 'CONTACT_SYNC_API_KEY'],
	])('builds %j into %s, which matches the name grammar', (parts, expected) => {
		const suggested = suggestFlowSecretName(parts);

		expect(suggested).toBe(expected);
		expect(suggested).toMatch(/^[A-Z0-9_]+$/);
	});

	it('has no suggestion when every part is empty', () => {
		expect(suggestFlowSecretName(['', null, '***'])).toBeNull();
	});
});

describe('toFlowSecretNaming', () => {
	it('skips a step name that is only its operation’s name', () => {
		expect(toFlowSecretNaming('Contact sync', 'Webhook / Request URL', 'Webhook / Request URL')).toEqual({
			flowName: 'Contact sync',
			stepName: null,
		});

		expect(toFlowSecretNaming('Contact sync', 'Stripe', 'Webhook / Request URL')).toEqual({
			flowName: 'Contact sync',
			stepName: 'Stripe',
		});

		expect(toFlowSecretNaming(undefined, null, 'Webhook / Request URL')).toEqual({ flowName: null, stepName: null });
	});
});

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	Reflect.deleteProperty(navigator, 'clipboard');
});
