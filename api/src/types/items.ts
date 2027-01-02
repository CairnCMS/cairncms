/**
 * I know this looks a little silly, but it allows us to explicitly differentiate between when we're
 * expecting an item vs any other generic object.
 */

import type { BaseException } from '@cairncms/exceptions';
import type { EventContext } from '@cairncms/types';
import type { MutationTracker } from '../services/items.js';

export type Item = Record<string, any>;

export type PrimaryKey = string | number;

export type Alterations = {
	create: {
		[key: string]: any;
	}[];
	update: {
		[key: string]: any;
	}[];
	delete: (number | string)[];
};

export type MutationOptions = {
	/**
	 * Callback function that's fired whenever a revision is made in the mutation
	 */
	onRevisionCreate?: ((pk: PrimaryKey) => void) | undefined;

	/**
	 * Flag to disable the auto purging of the cache. Is ignored when CACHE_AUTO_PURGE isn't enabled.
	 */
	autoPurgeCache?: false | undefined;

	/**
	 * Flag to disable the auto purging of the system cache.
	 */
	autoPurgeSystemCache?: false | undefined;

	/**
	 * Allow disabling the emitting of hooks. Useful if a custom hook is fired (like files.upload)
	 */
	emitEvents?: boolean | undefined;

	/**
	 * To bypass the emitting of action events if emitEvents is enabled
	 * Can be used to queue up the nested events from item service's create, update and delete
	 */
	bypassEmitAction?: ((params: ActionEventParams) => void) | undefined;

	/**
	 * To bypass limits so that functions would work as intended
	 */
	bypassLimits?: boolean | undefined;

	/**
	 * To keep track of mutation limits
	 */
	mutationTracker?: MutationTracker | undefined;

	/*
	 * The validation error to throw right before the mutation takes place
	 */
	preMutationException?: BaseException | undefined;

	/**
	 * Called by `createOne`, including each create that `createMany` forwards, after filters and presets run but before
	 * any related writes. Throw synchronously to reject the payload. Updates, deletes and nested writes don't call it.
	 */
	onEffectivePayload?: ((payload: Partial<Item>) => void) | undefined;

	/**
	 * Applied to the activity and revision rows that `createOne` writes, including for each create that `createMany`
	 * forwards. Without it those rows don't inherit the parent write's action queue or cache settings. Updates, deletes
	 * and nested writes don't use it.
	 */
	auditOptions?: Pick<MutationOptions, 'autoPurgeCache' | 'bypassEmitAction'> | undefined;
};

export type ActionEventParams = {
	event: string | string[];
	meta: Record<string, any>;
	context: EventContext;
};
