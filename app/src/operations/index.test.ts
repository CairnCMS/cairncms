import type { OperationAppConfig } from '@cairncms/types';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { withoutBuiltinOperations } from './index';

function operation(id: string, name = id): OperationAppConfig {
	return { id, name, icon: 'bolt', overview: null, options: null };
}

describe('withoutBuiltinOperations', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('drops an extension operation with a built-in ID and keeps one with its own ID', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const unique = operation('acme-notify');

		const kept = withoutBuiltinOperations([operation('log', 'Claimed log'), unique], [operation('log')]);

		expect(kept).toEqual([unique]);
		expect(warn).toHaveBeenCalledOnce();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('"log"'));
	});
});
