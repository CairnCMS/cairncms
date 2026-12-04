import { CORE_OPERATIONS, type OperationAppliesWhen } from '@cairncms/constants';
import type { DeepPartial, Field, FieldMeta } from '@cairncms/types';

export type InputPresentation = {
	name: string;
	meta?: DeepPartial<FieldMeta>;
	choiceText?: Record<string, string>;
	/** Run Script's starter code is an editor-only default. */
	editorDefault?: string;
	whenInapplicable?: 'hide' | 'omit';
};

export function fieldsFromMetadata(
	id: string,
	presentation: Record<string, InputPresentation>,
	values: Record<string, unknown> = {}
): DeepPartial<Field>[] {
	const inputs = CORE_OPERATIONS.find((entry) => entry.id === id)?.inputs;
	if (!inputs || inputs === 'undeclared') throw new Error(`No core operation metadata declares inputs for "${id}"`);

	return inputs.flatMap((input) => {
		const shown = presentation[input.field];
		if (!shown) throw new Error(`The "${id}" form doesn't present its "${input.field}" input`);

		const applies = !input.appliesWhen || appliesIn(input.appliesWhen, values);
		if (!applies && shown.whenInapplicable === 'omit') return [];

		const options = { ...shown.meta?.options };

		if (input.choices) {
			options.choices = input.choices.map((value) => ({ text: shown.choiceText?.[value] ?? value, value }));
		}

		if (input.allowOther) options.allowOther = true;

		const meta: DeepPartial<FieldMeta> = { ...shown.meta };
		if (Object.keys(options).length > 0) meta.options = options;
		if (input.appliesWhen && shown.whenInapplicable !== 'omit') meta.hidden = !applies;

		const field: DeepPartial<Field> = { field: input.field, name: shown.name, type: input.type, meta };
		const defaultValue = input.default ?? shown.editorDefault;
		if (defaultValue !== undefined) field.schema = { default_value: defaultValue };

		return [field];
	});
}

function appliesIn(condition: OperationAppliesWhen, values: Record<string, unknown>): boolean {
	const value = values[condition.input];
	return 'equals' in condition ? value === condition.equals : value !== condition.notEquals;
}
