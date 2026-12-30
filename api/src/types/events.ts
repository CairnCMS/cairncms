import type { ActionHandler, FilterHandler, InitHandler } from '@cairncms/types';
import type { ScheduledJob } from '../utils/schedule.js';

/** An action listener the API registers. It may return a promise, whose rejection the emitter catches and logs. */
export type AsyncActionHandler = (...args: Parameters<ActionHandler>) => void | Promise<void>;

export type EventHandler =
	| { type: 'filter'; name: string; handler: FilterHandler }
	| { type: 'action'; name: string; handler: AsyncActionHandler }
	| { type: 'init'; name: string; handler: InitHandler }
	| { type: 'schedule'; job: ScheduledJob };
