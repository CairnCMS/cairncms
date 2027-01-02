import { ForbiddenException } from '@cairncms/exceptions';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardDuplicatePostCommitFailedException } from '../exceptions/index.js';

const SOURCE = '10000000-0000-4000-8000-000000000001';
const COPY = '10000000-0000-4000-8000-000000000009';

const service = vi.hoisted(() => ({ duplicate: vi.fn(), readOne: vi.fn() }));

vi.mock('../services/dashboards.js', () => ({
	DashboardsService: class {
		duplicate = service.duplicate;
		readOne = service.readOne;
	},
}));

vi.mock('../services/meta.js', () => ({ MetaService: vi.fn() }));

vi.mock('../middleware/use-collection.js', () => ({
	default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../cache.js', () => ({ getCache: () => ({ cache: undefined }), setCacheValue: vi.fn() }));

vi.mock('../database/index.js', () => ({ default: vi.fn(() => ({})) }));

const { default: dashboardsController } = await import('./dashboards.js');
const { default: sanitizeQuery } = await import('../middleware/sanitize-query.js');
const { default: errorHandler } = await import('../middleware/error-handler.js');

function makeApp() {
	const app = express();

	app.use(express.json());

	app.use((req, _res, next) => {
		req['accountability'] = { user: 'u', admin: false, role: 'r', app: true, permissions: [] } as any;
		req.schema = { collections: {}, relations: [] } as any;
		next();
	});

	app.use(sanitizeQuery);
	app.use('/dashboards', dashboardsController);
	app.use(errorHandler);

	return app;
}

describe('POST /dashboards/:pk/duplicate', () => {
	beforeEach(() => {
		service.duplicate.mockReset().mockResolvedValue(COPY);
		service.readOne.mockReset().mockResolvedValue({ id: COPY, name: 'Sales (copy)' });
	});

	const queries = ['', '?fields=id&sort=absent_field', '?export=json', '?export=csv'];

	it.each(queries)('answers a reader with the copy as JSON for "%s"', async (query) => {
		const res = await request(makeApp()).post(`/dashboards/${SOURCE}/duplicate${query}`).send({ name: 'Sales (copy)' });

		expect(res.status).toBe(200);
		expect(res.headers['content-disposition']).toBeUndefined();
		expect(res.body).toEqual({ data: { id: COPY, name: 'Sales (copy)' } });
		expect(service.duplicate).toHaveBeenCalledTimes(1);
		expect(service.duplicate).toHaveBeenCalledWith(SOURCE, { name: 'Sales (copy)' });
		expect(service.readOne).toHaveBeenCalledWith(COPY);
	});

	it.each(queries)('answers a caller who cannot read the copy with an empty 204 for "%s"', async (query) => {
		service.readOne.mockRejectedValue(new ForbiddenException());

		const res = await request(makeApp()).post(`/dashboards/${SOURCE}/duplicate${query}`).send({});

		expect(res.status).toBe(204);
		expect(res.text).toBe('');
		expect(res.headers['content-disposition']).toBeUndefined();
		expect(service.duplicate).toHaveBeenCalledTimes(1);
	});

	it('copies without a body', async () => {
		const res = await request(makeApp()).post(`/dashboards/${SOURCE}/duplicate`);

		expect(res.status).toBe(200);
		expect(service.duplicate).toHaveBeenCalledWith(SOURCE, {});
	});

	it('passes a name with surrounding spaces through unchanged', async () => {
		const res = await request(makeApp()).post(`/dashboards/${SOURCE}/duplicate`).send({ name: '  Sales  ' });

		expect(res.status).toBe(200);
		expect(service.duplicate).toHaveBeenCalledWith(SOURCE, { name: '  Sales  ' });
	});

	it.each([
		['a name that is not a string', { name: 5 }],
		['a name of only whitespace', { name: '   ' }],
		['an unknown field', { panels: [] }],
	])('refuses %s before copying', async (_name, body) => {
		const res = await request(makeApp()).post(`/dashboards/${SOURCE}/duplicate`).send(body);

		expect(res.status).toBe(400);
		expect(res.body.errors[0].extensions.code).toBe('INVALID_PAYLOAD');
		expect(service.duplicate).not.toHaveBeenCalled();
	});

	it('reports a saved copy whose follow-up failed, without its key', async () => {
		service.duplicate.mockRejectedValue(new DashboardDuplicatePostCommitFailedException('cache'));

		const res = await request(makeApp()).post(`/dashboards/${SOURCE}/duplicate`).send({});

		expect(res.status).toBe(500);

		expect(res.body.errors[0].extensions).toEqual({
			code: 'DASHBOARD_DUPLICATE_POST_COMMIT_FAILED',
			committed: true,
			phase: 'cache',
		});

		expect(JSON.stringify(res.body)).not.toContain(COPY);
	});

	it('reports a saved copy whose read failed for a reason other than permission, without its key', async () => {
		service.readOne.mockRejectedValue(new Error('read hook down'));

		const res = await request(makeApp()).post(`/dashboards/${SOURCE}/duplicate`).send({});

		expect(res.status).toBe(500);

		expect(res.body).toEqual({
			errors: [
				{
					message: new DashboardDuplicatePostCommitFailedException('read').message,
					extensions: { code: 'DASHBOARD_DUPLICATE_POST_COMMIT_FAILED', committed: true, phase: 'read' },
				},
			],
		});

		expect(service.duplicate).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(res.body)).not.toContain(COPY);
		expect(JSON.stringify(res.body)).not.toContain('read hook down');
	});
});
