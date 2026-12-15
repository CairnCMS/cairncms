import type { Request, Response } from 'express';
import '../../src/types/express.d.ts';
import asyncHandler from './async-handler.js';
import { expect, vi, test } from 'vitest';

const mockRequest: Partial<Request & { token?: string }> = {};
const mockResponse: Partial<Response> = {};
const nextFunction = vi.fn();

test('Wraps async middleware in Promise resolve that will catch rejects and pass them to the nextFn', async () => {
	const err = new Error('testing');

	const middleware = async () => {
		throw err;
	};

	asyncHandler(middleware)(mockRequest as Request, mockResponse as Response, nextFunction);

	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalledWith(err));
});
