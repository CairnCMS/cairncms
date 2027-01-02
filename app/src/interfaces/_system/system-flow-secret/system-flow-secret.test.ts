import VInput from '@/components/v-input.vue';
import VSegmentedControl from '@/components/v-segmented-control.vue';
import { i18n } from '@/lang';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { flowSecretNamingKey, suggestFlowSecretName, toFlowSecretNaming, type FlowSecretNaming } from './context';
import InterfaceSystemFlowSecret from './system-flow-secret.vue';

vi.mock('@/utils/notify', () => ({ notify: vi.fn() }));

const mounted: VueWrapper[] = [];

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
		attachTo: document.body,
		global: {
			plugins: [i18n],
			components: { VInput, VSegmentedControl },
			stubs: { 'v-icon': { props: ['name'], template: '<i :data-name="name"></i>' } },
			directives: { tooltip: {}, focus: {} },
			provide: { values: valuesRef, [flowSecretNamingKey as symbol]: namingRef },
		},
	});

	mounted.push(wrapper);
	return { wrapper, valuesRef, namingRef };
}

type Wrapper = ReturnType<typeof mountControl>['wrapper'];

const input = (wrapper: Wrapper) => wrapper.findComponent(VInput);
const nativeInput = (wrapper: Wrapper) => wrapper.find<HTMLInputElement>('input');
const lastEmitted = (wrapper: Wrapper) => wrapper.emitted('input')?.at(-1);
const checkedSource = (wrapper: Wrapper) => wrapper.find('[role="radio"][aria-checked="true"]').text();

async function chooseSource(wrapper: Wrapper, source: 'Value' | 'Flow secret') {
	const segment = wrapper.findAll('[role="radio"]').find((element) => element.text() === source);
	await segment!.trigger('click');
}

const useFlowSecret = (wrapper: Wrapper) => chooseSource(wrapper, 'Flow secret');

/** Types through the native input, where the control formats a name before VInput reads it. */
async function typeInto(wrapper: Wrapper, text: string, caret = text.length) {
	const element = nativeInput(wrapper).element;
	element.value = text;
	element.setSelectionRange(caret, caret);
	await nativeInput(wrapper).trigger('input');
}

describe('system-flow-secret', () => {
	it('labels the source choice for assistive technology', () => {
		const { wrapper } = mountControl({ value: null, field: 'url' });

		expect(wrapper.find('[role="radiogroup"]').attributes('aria-label')).toBe('Source');
		expect(wrapper.findAll('[role="radio"]').map((segment) => segment.text())).toEqual(['Value', 'Flow secret']);
	});

	it('emits typed text in Value mode as written, as the plain input does', async () => {
		const { wrapper } = mountControl({ value: null, field: 'url' });

		await typeInto(wrapper, 'https://api.example.com/a-b c/{{ $trigger.id }}');
		expect(lastEmitted(wrapper)).toEqual(['https://api.example.com/a-b c/{{ $trigger.id }}']);
		expect(nativeInput(wrapper).element.value).toBe('https://api.example.com/a-b c/{{ $trigger.id }}');

		input(wrapper).vm.$emit('update:modelValue', null);
		expect(lastEmitted(wrapper)).toEqual([null]);
	});

	it('emits a reference for a well-formed name in Flow secret mode', async () => {
		const { wrapper } = mountControl({ value: null, field: 'url' });

		await useFlowSecret(wrapper);
		await typeInto(wrapper, 'PAYMENTS_URL');

		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'PAYMENTS_URL' }]);
	});

	it.each(['payments_auth', 'Payments Auth', 'payments-auth'])(
		'formats the typed name %j to PAYMENTS_AUTH, in the input and the reference',
		async (typed) => {
			const { wrapper } = mountControl({ value: null, field: 'value' });

			await useFlowSecret(wrapper);
			await typeInto(wrapper, typed);

			expect(nativeInput(wrapper).element.value).toBe('PAYMENTS_AUTH');
			expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'PAYMENTS_AUTH' }]);
			expect(wrapper.find('.invalid').exists()).toBe(false);
		}
	);

	it('keeps the caret where the author typed in the middle of a name', async () => {
		const { wrapper } = mountControl({ value: { $flowSecret: 'PAYMENTS_UTH' }, field: 'value' });

		nativeInput(wrapper).element.focus();
		await typeInto(wrapper, 'PAYMENTS_aUTH', 10);
		await wrapper.setProps({ value: lastEmitted(wrapper)![0] });

		expect(nativeInput(wrapper).element.value).toBe('PAYMENTS_AUTH');
		expect(nativeInput(wrapper).element.selectionStart).toBe(10);
		expect(nativeInput(wrapper).element.selectionEnd).toBe(10);
	});

	it('shows the formatted name when a paste formats to the name already stored', async () => {
		const { wrapper } = mountControl({ value: { $flowSecret: 'PAYMENTS_KEY' }, field: 'value' });

		await typeInto(wrapper, 'payments-key');

		expect(nativeInput(wrapper).element.value).toBe('PAYMENTS_KEY');
		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'PAYMENTS_KEY' }]);
	});

	it('keeps a character formatting can’t map, says why the name is refused, and emits it so the drawer can refuse to save it', async () => {
		const { wrapper } = mountControl({ value: null, field: 'value' });

		await useFlowSecret(wrapper);
		await typeInto(wrapper, 'café');

		expect(nativeInput(wrapper).element.value).toBe('CAFé');
		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'CAFé' }]);
		expect(wrapper.find('.invalid').text()).toBe('Use only uppercase letters, digits and underscores');
		expect(wrapper.find('.copy').exists()).toBe(false);
	});

	it('copies the environment variable for a valid name', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

		const { wrapper } = mountControl({ value: { $flowSecret: 'PAYMENTS_AUTH' }, field: 'value' });

		expect(wrapper.find('button.copy').attributes('aria-label')).toBe('Copy environment variable name');

		await wrapper.find('button.copy').trigger('click');

		expect(writeText).toHaveBeenCalledWith('CAIRNCMS_FLOW_PAYMENTS_AUTH');
	});

	it('shows the suggest and copy buttons only in Flow secret mode', async () => {
		Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn() }, configurable: true });

		const { wrapper } = mountControl({ value: 'https://api.example.com', field: 'url' });

		expect(wrapper.find('.actions').exists()).toBe(false);

		await useFlowSecret(wrapper);
		await typeInto(wrapper, 'PAYMENTS_URL');

		expect(wrapper.find('button.suggest').attributes('aria-label')).toBe('Fill with Suggested Name');
		expect(wrapper.find('button.copy').exists()).toBe(true);
	});

	it('reads both stored forms', () => {
		const text = mountControl({ value: 'Bearer {{ $trigger.token }}', field: 'value' }).wrapper;
		expect(input(text).props('modelValue')).toBe('Bearer {{ $trigger.token }}');
		expect(checkedSource(text)).toBe('Value');

		const reference = mountControl({ value: { $flowSecret: 'PAYMENTS_AUTH' }, field: 'value' }).wrapper;
		expect(input(reference).props('modelValue')).toBe('PAYMENTS_AUTH');
		expect(checkedSource(reference)).toBe('Flow secret');
	});

	it('shows a stored number in Value mode', () => {
		const { wrapper } = mountControl({ value: 123, field: 'value' });

		expect(checkedSource(wrapper)).toBe('Value');
		expect(input(wrapper).props('modelValue')).toBe(123);
		expect(nativeInput(wrapper).element.value).toBe('123');
	});

	it('keeps a stored number across Flow secret and back, with each emitted value fed back to it', async () => {
		const { wrapper } = mountControl({ value: 123, field: 'value' });

		await useFlowSecret(wrapper);
		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: '' }]);
		await wrapper.setProps({ value: { $flowSecret: '' } });

		await chooseSource(wrapper, 'Value');
		expect(lastEmitted(wrapper)).toEqual([123]);
		await wrapper.setProps({ value: 123 });

		expect(nativeInput(wrapper).element.value).toBe('123');
	});

	it('emits typed text over a stored number as a string, as the plain input does', async () => {
		const { wrapper } = mountControl({ value: 123, field: 'value' });

		await typeInto(wrapper, '1234');

		expect(lastEmitted(wrapper)).toEqual(['1234']);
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
		expect(checkedSource(wrapper)).toBe('Value');
	});

	it('keeps a saved name across Value and back, with each emitted value fed back to it', async () => {
		const { wrapper } = mountControl({ value: { $flowSecret: 'VENDOR_URL' }, field: 'url' });

		await chooseSource(wrapper, 'Value');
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

	it('leaves a stored malformed name as it is across Value and back', async () => {
		const { wrapper } = mountControl({ value: { $flowSecret: 'payments-key' }, field: 'url' });

		await chooseSource(wrapper, 'Value');
		await wrapper.setProps({ value: null });
		await useFlowSecret(wrapper);

		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: 'payments-key' }]);
		expect(nativeInput(wrapper).element.value).toBe('payments-key');
		expect(wrapper.find('.invalid').exists()).toBe(true);
	});

	it('keeps each mode’s text when switching between them', async () => {
		const { wrapper } = mountControl({ value: 'https://api.example.com', field: 'url' });

		await useFlowSecret(wrapper);
		expect(lastEmitted(wrapper)).toEqual([{ $flowSecret: '' }]);

		await typeInto(wrapper, 'PAYMENTS_URL');
		await chooseSource(wrapper, 'Value');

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
	for (const wrapper of mounted.splice(0)) wrapper.unmount();
	Reflect.deleteProperty(navigator, 'clipboard');
});
