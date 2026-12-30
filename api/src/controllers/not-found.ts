import { RouteNotFoundException } from '@cairncms/exceptions';
import type { NextFunction, Request, Response } from 'express';
import getDatabase from '../database/index.js';
import emitter from '../emitter.js';
import asyncHandler from '../utils/async-handler.js';

/** Pathname for the 404 diagnostic, with any credentials in a malformed authority dropped. */
function diagnosticPath(originalUrl: string): string {
	try {
		return new URL(originalUrl, 'http://localhost').pathname;
	} catch {
		return '';
	}
}

/**
 * Handles not found routes.
 *
 * - If a hook throws an error, the error gets forwarded to the error handler.
 * - If a hook returns true, the handler assumes the response has been
 *   processed and won't generate a response.
 *
 * @param req
 * @param res
 * @param next
 */
const notFound = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
	try {
		const hooksResult = await emitter.emitFilter(
			'request.not_found',
			false,
			{ request: req, response: res },
			{
				database: getDatabase(),
				schema: req.schema,
				accountability: req.accountability ?? null,
			}
		);

		if (hooksResult) {
			return next();
		}

		next(new RouteNotFoundException(diagnosticPath(req.originalUrl)));
	} catch (err: any) {
		next(err);
	}
};

export default asyncHandler(notFound);
