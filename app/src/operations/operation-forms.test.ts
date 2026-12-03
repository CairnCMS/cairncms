import { createTestingPinia } from '@pinia/testing';
import type { OperationAppConfig } from '@cairncms/types';
import { setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { getInternalOperations } from './index';

const PANEL_CONFIGURATIONS: Record<string, Record<string, unknown>[]> = {
	mail: [{ type: 'markdown' }, { type: 'wysiwyg' }, { type: 'template' }],
	trigger: [{ iterationMode: 'parallel' }, { iterationMode: 'serial' }, { iterationMode: 'batch' }],
};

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
