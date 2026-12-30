import { HitRateLimitException } from '@cairncms/exceptions';
import type { RequestHandler } from 'express';
import ms from 'ms';
import type { RateLimiterMemcache, RateLimiterMemory, RateLimiterRedis } from 'rate-limiter-flexible';
import env from '../env.js';
import { createRateLimiter } from '../rate-limiter.js';
import asyncHandler from '../utils/async-handler.js';
import { getIPFromReq } from '../utils/get-ip-from-req.js';
import { validateEnv } from '../utils/validate-env.js';

let checkRateLimit: RequestHandler = (_req, _res, next) => next();

export let rateLimiter: RateLimiterRedis | RateLimiterMemcache | RateLimiterMemory | undefined;

if (env['RATE_LIMITER_ENABLED'] === true) {
	validateEnv(['RATE_LIMITER_STORE', 'RATE_LIMITER_DURATION', 'RATE_LIMITER_POINTS']);

	const limiter = createRateLimiter('RATE_LIMITER');
	rateLimiter = limiter;

	checkRateLimit = asyncHandler(async (req, res, next) => {
		try {
			await limiter.consume(getIPFromReq(req), 1);
		} catch (rateLimiterRes: any) {
			if (rateLimiterRes instanceof Error) throw rateLimiterRes;

			res.set('Retry-After', String(Math.round(rateLimiterRes.msBeforeNext / 1000)));
			throw new HitRateLimitException(`Too many requests, retry after ${ms(rateLimiterRes.msBeforeNext)}.`, {
				limit: +env['RATE_LIMITER_POINTS'],
				reset: new Date(Date.now() + rateLimiterRes.msBeforeNext),
			});
		}

		next();
	});
}

export default checkRateLimit;

export type RateLimitConsumption = { allowed: true } | { allowed: false; retryAfterMs: number };

export async function consumeIpRateLimit(ip: string): Promise<RateLimitConsumption> {
	if (!rateLimiter) return { allowed: true };

	try {
		await rateLimiter.consume(ip, 1);
		return { allowed: true };
	} catch (rateLimiterRes: any) {
		if (rateLimiterRes instanceof Error) throw rateLimiterRes;
		return { allowed: false, retryAfterMs: rateLimiterRes.msBeforeNext };
	}
}
