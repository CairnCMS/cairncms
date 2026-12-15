import type { Request, Response } from 'express';
import { validateBatch } from './validate-batch.js';
import '../../src/types/express.d.ts';
import { FailedValidationException, InvalidPayloadException, InvalidQueryException } from '@cairncms/exceptions';
import { vi, beforeEach, test, expect } from 'vitest';

let mockRequest: Partial<Request & { token?: string }>;
let mockResponse: Partial<Response>;
const nextFunction = vi.fn();

beforeEach(() => {
	mockRequest = {};
	mockResponse = {};
	vi.clearAllMocks();
});

test('Sets body to empty, calls next on GET requests', async () => {
	mockRequest.method = 'GET';

	validateBatch('read')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(mockRequest.body).toEqual({});
	expect(nextFunction).toHaveBeenCalledTimes(1);
});

test(`Short circuits on singletons that aren't queried through SEARCH`, async () => {
	mockRequest.method = 'PATCH';
	mockRequest.singleton = true;
	mockRequest.body = { title: 'test' };

	validateBatch('update')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(nextFunction).toHaveBeenCalledTimes(1);
});

test('Throws InvalidPayloadException on missing body', async () => {
	mockRequest.method = 'SEARCH';

	validateBatch('read')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(nextFunction).toHaveBeenCalledTimes(1);
	expect(vi.mocked(nextFunction).mock.calls[0]![0]).toBeInstanceOf(InvalidPayloadException);
});

test(`Short circuits on Array body in update/delete use`, async () => {
	mockRequest.method = 'PATCH';
	mockRequest.body = [1, 2, 3];

	validateBatch('update')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(mockRequest.sanitizedQuery).toBe(undefined);
	expect(nextFunction).toHaveBeenCalled();
});

test(`Sets sanitizedQuery based on body.query in read operations`, async () => {
	mockRequest.method = 'SEARCH';

	mockRequest.body = {
		query: {
			sort: 'id',
		},
	};

	validateBatch('read')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(mockRequest.sanitizedQuery).toEqual({
		sort: ['id'],
	});
});

test(`Validates the body query on SEARCH and rejects an invalid limit`, async () => {
	mockRequest.method = 'SEARCH';

	mockRequest.body = {
		query: { deep: { translations: { _limit: -2 } } },
	};

	validateBatch('read')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(nextFunction).toHaveBeenCalledTimes(1);
	expect(vi.mocked(nextFunction).mock.calls[0]![0]).toBeInstanceOf(InvalidQueryException);
});

test(`Doesn't allow both query and keys in a batch delete`, async () => {
	mockRequest.method = 'DELETE';

	mockRequest.body = {
		keys: [1, 2, 3],
		query: { filter: {} },
	};

	validateBatch('delete')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(nextFunction).toHaveBeenCalledTimes(1);
	expect(vi.mocked(nextFunction).mock.calls[0]![0]).toBeInstanceOf(FailedValidationException);
});

test(`Requires 'data' on batch update`, async () => {
	mockRequest.method = 'PATCH';

	mockRequest.body = {
		keys: [1, 2, 3],
		query: { filter: {} },
	};

	validateBatch('update')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(nextFunction).toHaveBeenCalledTimes(1);
	expect(vi.mocked(nextFunction).mock.calls[0]![0]).toBeInstanceOf(FailedValidationException);
});

test(`Calls next when all is well`, async () => {
	mockRequest.method = 'PATCH';

	mockRequest.body = {
		query: { filter: {} },
		data: {},
	};

	validateBatch('update')(mockRequest as Request, mockResponse as Response, nextFunction);
	await vi.waitFor(() => expect(nextFunction).toHaveBeenCalled());

	expect(nextFunction).toHaveBeenCalledTimes(1);
	expect(vi.mocked(nextFunction).mock.calls[0]![0]).toBeUndefined();
});
