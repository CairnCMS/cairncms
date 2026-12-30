import type { Knex } from 'knex';
import { describe, expect, it, vi } from 'vitest';
import { appendMutationGuard, getMutationGuard, withMutationGuard, type MutationGuard } from './mutation-guard.js';

const trx = {} as Knex;

describe('appendMutationGuard', () => {
	it('uses the added guard alone and keeps the other options when none is present', () => {
		const guard: MutationGuard = { beforeDelete: vi.fn() };

		const opts = appendMutationGuard({ emitEvents: false }, guard);

		expect(opts).toMatchObject({ emitEvents: false });
		expect(getMutationGuard(opts)).toBe(guard);
	});

	it('runs an existing guard before the added one', async () => {
		const calls: string[] = [];

		const existing: MutationGuard = {
			beforeDelete: async () => {
				calls.push('existing');
			},
		};

		const added: MutationGuard = {
			beforeDelete: async () => {
				calls.push('added');
			},
		};

		const opts = appendMutationGuard(withMutationGuard({ emitEvents: false }, existing), added);
		await getMutationGuard(opts)!.beforeDelete!([1], trx);

		expect(opts).toMatchObject({ emitEvents: false });
		expect(calls).toEqual(['existing', 'added']);
	});

	it('does not run the added guard when an existing guard refuses', async () => {
		const refusal = new Error('Refused by the existing guard');
		const added: MutationGuard = { beforeDelete: vi.fn() };

		const opts = appendMutationGuard(
			withMutationGuard({}, { beforeDelete: vi.fn().mockRejectedValue(refusal) }),
			added
		);

		await expect(getMutationGuard(opts)!.beforeDelete!([1], trx)).rejects.toBe(refusal);
		expect(added.beforeDelete).not.toHaveBeenCalled();
	});
});
