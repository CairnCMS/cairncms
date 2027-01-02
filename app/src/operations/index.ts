import { App } from 'vue';
import { OperationAppConfig } from '@cairncms/types';
import { sortBy } from 'lodash';

export function getInternalOperations(): OperationAppConfig[] {
	const operations = import.meta.glob<OperationAppConfig>('./*/index.ts', { import: 'default', eager: true });

	return sortBy(Object.values(operations), 'id');
}

/** Matches the API, which refuses an extension operation that claims a built-in ID. */
export function withoutBuiltinOperations(
	extensionOperations: OperationAppConfig[],
	internalOperations: OperationAppConfig[]
): OperationAppConfig[] {
	const builtinIds = new Set(internalOperations.map(({ id }) => id));

	return extensionOperations.filter(({ id }) => {
		if (!builtinIds.has(id)) return true;

		// eslint-disable-next-line no-console -- Report operation ID conflicts in the browser for extension debugging.
		console.warn(`Skipped the extension operation "${id}": the ID belongs to a built-in operation`);
		return false;
	});
}

export function registerOperations(operations: OperationAppConfig[], app: App): void {
	for (const operation of operations) {
		if (
			typeof operation.overview !== 'function' &&
			Array.isArray(operation.overview) === false &&
			operation.overview !== null
		) {
			app.component(`operation-overview-${operation.id}`, operation.overview);
		}

		if (
			typeof operation.options !== 'function' &&
			Array.isArray(operation.options) === false &&
			operation.options !== null
		) {
			app.component(`operation-options-${operation.id}`, operation.options);
		}
	}
}
