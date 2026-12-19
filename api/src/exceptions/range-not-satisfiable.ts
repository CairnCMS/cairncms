import { BaseException } from '@cairncms/exceptions';
import type { Range } from '@cairncms/storage';

export class RangeNotSatisfiableException extends BaseException<Record<string, unknown>> {
	/**
	 * `size` is the length of the file the range was measured against. The error handler reports it in
	 * `Content-Range`, so it's set only once the caller is allowed to read the file.
	 */
	constructor(range?: Range, size?: number) {
		const rangeString =
			range && (range?.start !== undefined || range?.end !== undefined)
				? `"${range.start ?? ''}-${range.end ?? ''}" `
				: '';

		super(
			`Range ${rangeString}is invalid or the file's size doesn't match the requested range.`,
			416,
			'RANGE_NOT_SATISFIABLE',
			size === undefined ? {} : { size }
		);
	}
}
