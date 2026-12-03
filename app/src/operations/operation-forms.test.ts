import { createTestingPinia } from '@pinia/testing';
import { CORE_OPERATIONS } from '@cairncms/constants';
import type { DeepPartial, Field, OperationAppConfig } from '@cairncms/types';
import { setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { getInternalOperations } from './index';

const PANEL_CONFIGURATIONS: Record<string, Record<string, unknown>[]> = {
	mail: [{ type: 'markdown' }, { type: 'wysiwyg' }, { type: 'template' }],
	trigger: [{ iterationMode: 'parallel' }, { iterationMode: 'serial' }, { iterationMode: 'batch' }],
};

const EDITOR_ONLY_DEFAULTS = ['exec.code'];
const EDITOR_ONLY_CHOICES = ['trigger.flow'];

const FORM_CASES = CORE_OPERATIONS.flatMap(({ id }) =>
	(PANEL_CONFIGURATIONS[id] ?? [{}]).map((panel) => [[id, ...Object.values(panel)].join(':'), id, panel] as const)
);

beforeEach(() => {
	setActivePinia(
		createTestingPinia({
			createSpy: vi.fn,
			initialState: {
				flowsStore: {
					flows: [
						{ id: 'child-flow', name: 'Child flow', trigger: 'operation' },
						{ id: 'webhook-flow', name: 'Webhook flow', trigger: 'webhook' },
					],
				},
			},
		})
	);
});

function formsOf(operation: OperationAppConfig): Record<string, unknown> {
	if (typeof operation.options !== 'function') return { [operation.id]: operation.options };

	const options = operation.options;
	const panels = PANEL_CONFIGURATIONS[operation.id] ?? [{}];

	return Object.fromEntries(panels.map((panel) => [[operation.id, ...Object.values(panel)].join(':'), options(panel)]));
}

test('defines the fields, defaults, and controls for built-in operations', () => {
	const forms = Object.assign({}, ...getInternalOperations().map(formsOf));

	expect(forms).toMatchSnapshot();
});

test.each([
	['mail', { type: 'markdown' }],
	['trigger', { iterationMode: 'parallel' }],
])('shows the default %s form when a step is first given that type', (id, defaults) => {
	const operation = getInternalOperations().find((candidate) => candidate.id === id)!;
	if (typeof operation.options !== 'function') throw new Error(`${id} builds its form from a function`);

	expect(operation.options({})).toEqual(operation.options(defaults));
});

test.each(FORM_CASES)('shows the %s inputs that apply, as their metadata declares them', (_label, id, panel) => {
	const operation = getInternalOperations().find((candidate) => candidate.id === id)!;

	const fields = (
		typeof operation.options === 'function' ? operation.options(panel) : operation.options
	) as DeepPartial<Field>[];

	const { inputs } = CORE_OPERATIONS.find((entry) => entry.id === id)!;
	if (inputs === 'undeclared') throw new Error(`${id} declares its inputs`);

	const applicable = inputs.filter(({ appliesWhen }) => {
		if (!appliesWhen) return true;
		const value = panel[appliesWhen.input];
		return 'equals' in appliesWhen ? value === appliesWhen.equals : value !== appliesWhen.notEquals;
	});

	const visible = fields.filter(({ meta }) => meta?.hidden !== true);

	expect(inputs.map(({ field }) => field)).toEqual(expect.arrayContaining(fields.map(({ field }) => field)));
	expect(visible.map(({ field }) => field)).toEqual(applicable.map(({ field }) => field));

	for (const input of applicable) {
		const rendered = visible.find(({ field }) => field === input.field)!;
		const name = `${id}.${input.field}`;

		expect(rendered.type, name).toBe(input.type);

		if (!EDITOR_ONLY_DEFAULTS.includes(name)) {
			expect(rendered.schema?.default_value, name).toBe(input.default);
		}

		if (!EDITOR_ONLY_CHOICES.includes(name)) {
			const choices = rendered.meta?.options?.choices as { value: string }[] | undefined;

			expect(
				choices?.map(({ value }) => value),
				name
			).toEqual(input.choices);

			expect(rendered.meta?.options?.allowOther, name).toBe(input.allowOther);
		}
	}
});
