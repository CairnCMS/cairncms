import type { Accountability, SchemaOverview } from '@cairncms/types';
import type { Knex } from 'knex';
import { merge } from 'lodash-es';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { performance } from 'perf_hooks';
import { getCache } from '../cache.js';
import getDatabase, { hasDatabaseConnection } from '../database/index.js';
import env from '../env.js';
import logger from '../logger.js';
import { getMessengerStatus } from '../messenger.js';
import { getScheduleCoordinationStatus, isCoordinationEnabled } from '../schedule-coordination.js';
import { getQueryLimitConfig } from '../utils/query-limit.js';
import getMailer from '../mailer.js';
import { rateLimiterGlobal } from '../middleware/rate-limiter-global.js';
import { rateLimiter } from '../middleware/rate-limiter-ip.js';
import { SERVER_ONLINE } from '../server.js';
import { getStorageLocations, INVALID_DEFAULT_LOCATION } from '../storage/get-storage-locations.js';
import { getStorage } from '../storage/index.js';
import type { AbstractServiceOptions } from '../types/index.js';
import { version } from '../utils/package.js';
import { getActiveRealtime } from '../websocket/controllers/active.js';
import { SettingsService } from './settings.js';

export class ServerService {
	knex: Knex;
	accountability: Accountability | null;
	settingsService: SettingsService;
	schema: SchemaOverview;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.schema = options.schema;
		this.settingsService = new SettingsService({ knex: this.knex, schema: this.schema });
	}

	async serverInfo(): Promise<Record<string, any>> {
		const info: Record<string, any> = {};

		const projectInfo = await this.settingsService.readSingleton({
			fields: [
				'project_name',
				'project_descriptor',
				'project_logo',
				'project_color',
				'default_language',
				'public_foreground',
				'public_background',
				'public_note',
				'custom_css',
			],
		});

		info['project'] = projectInfo;

		if (this.accountability?.user) {
			if (env['RATE_LIMITER_ENABLED']) {
				info['rateLimit'] = {
					points: env['RATE_LIMITER_POINTS'],
					duration: env['RATE_LIMITER_DURATION'],
				};
			} else {
				info['rateLimit'] = false;
			}

			if (env['RATE_LIMITER_GLOBAL_ENABLED']) {
				info['rateLimitGlobal'] = {
					points: env['RATE_LIMITER_GLOBAL_POINTS'],
					duration: env['RATE_LIMITER_GLOBAL_DURATION'],
				};
			} else {
				info['rateLimitGlobal'] = false;
			}

			const realtime = getActiveRealtime();
			info['websocket'] = realtime ? realtime.info() : false;
		}

		if (this.accountability?.user || this.accountability?.share) {
			const queryLimit = getQueryLimitConfig(env);

			info['queryLimit'] = {
				default: queryLimit.default,
				max: queryLimit.max,
			};
		}

		if (this.accountability?.admin === true) {
			info['cairncms'] = {
				version,
			};
		}

		return info;
	}

	async health(): Promise<Record<string, any>> {
		const { nanoid } = await import('nanoid');

		const checkID = nanoid(5);

		// Shape follows the IETF draft for API health-check responses (draft-inadarei-api-health-check-05).
		type HealthData = {
			status: 'ok' | 'warn' | 'error';
			releaseId: string;
			serviceId: string;
			checks: {
				[service: string]: HealthCheck[];
			};
		};

		type HealthCheck = {
			componentType:
				| 'system'
				| 'datastore'
				| 'objectstore'
				| 'email'
				| 'cache'
				| 'ratelimiter'
				| 'messenger'
				| 'coordination';
			observedValue?: number | string | boolean;
			observedUnit?: string;
			status: 'ok' | 'warn' | 'error';
			output?: any;
			threshold?: number;
		};

		const data: HealthData = {
			status: 'ok',
			releaseId: version,
			serviceId: env['KEY'],
			checks: merge(
				...(await Promise.all([
					testDatabase(),
					testCache(),
					testRateLimiter(),
					testRateLimiterGlobal(),
					testStorage(),
					testEmail(),
					testMessenger(),
					testScheduleCoordination(),
				]))
			),
		};

		if (SERVER_ONLINE === false) {
			data.status = 'error';
		}

		for (const [service, healthData] of Object.entries(data.checks)) {
			for (const healthCheck of healthData) {
				if (healthCheck.status === 'warn' && data.status === 'ok') {
					// Status checks own their transition logs; only threshold checks log here.
					if (healthCheck.threshold !== undefined) {
						logger.warn(
							`${service} in WARN state, the observed value ${healthCheck.observedValue} is above the threshold of ${healthCheck.threshold}${healthCheck.observedUnit}`
						);
					}

					data.status = 'warn';
					continue;
				}

				if (healthCheck.status === 'error' && (data.status === 'ok' || data.status === 'warn')) {
					logger.error(healthCheck.output, '%s in ERROR state', service);
					data.status = 'error';
					break;
				}
			}

			// No need to continue checking if parent status is already error
			if (data.status === 'error') break;
		}

		if (this.accountability?.admin !== true) {
			return { status: data.status };
		} else {
			return data;
		}

		async function testDatabase(): Promise<Record<string, HealthCheck[]>> {
			const database = getDatabase();
			const client = env['DB_CLIENT'];

			const checks: Record<string, HealthCheck[]> = {};

			// Response time
			// ----------------------------------------------------------------------------------------
			checks[`${client}:responseTime`] = [
				{
					status: 'ok',
					componentType: 'datastore',
					observedUnit: 'ms',
					observedValue: 0,
					threshold: env['DB_HEALTHCHECK_THRESHOLD'] ? +env['DB_HEALTHCHECK_THRESHOLD'] : 150,
				},
			];

			const startTime = performance.now();

			if (await hasDatabaseConnection()) {
				checks[`${client}:responseTime`]![0]!.status = 'ok';
			} else {
				checks[`${client}:responseTime`]![0]!.status = 'error';
				checks[`${client}:responseTime`]![0]!.output = `Can't connect to the database.`;
			}

			const endTime = performance.now();
			checks[`${client}:responseTime`]![0]!.observedValue = +(endTime - startTime).toFixed(3);

			if (
				Number(checks[`${client}:responseTime`]![0]!.observedValue!) >
					checks[`${client}:responseTime`]![0]!.threshold! &&
				checks[`${client}:responseTime`]![0]!.status !== 'error'
			) {
				checks[`${client}:responseTime`]![0]!.status = 'warn';
			}

			checks[`${client}:connectionsAvailable`] = [
				{
					status: 'ok',
					componentType: 'datastore',
					observedValue: database.client.pool.numFree(),
				},
			];

			checks[`${client}:connectionsUsed`] = [
				{
					status: 'ok',
					componentType: 'datastore',
					observedValue: database.client.pool.numUsed(),
				},
			];

			return checks;
		}

		async function testCache(): Promise<Record<string, HealthCheck[]>> {
			if (env['CACHE_ENABLED'] !== true) {
				return {};
			}

			const { cache } = getCache();

			const checks: Record<string, HealthCheck[]> = {
				'cache:responseTime': [
					{
						status: 'ok',
						componentType: 'cache',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env['CACHE_HEALTHCHECK_THRESHOLD'] ? +env['CACHE_HEALTHCHECK_THRESHOLD'] : 150,
					},
				],
			};

			const startTime = performance.now();

			try {
				await cache!.set(`health-${checkID}`, true, 5);
				await cache!.delete(`health-${checkID}`);
			} catch (err: any) {
				checks['cache:responseTime']![0]!.status = 'error';
				checks['cache:responseTime']![0]!.output = err;
			} finally {
				const endTime = performance.now();
				checks['cache:responseTime']![0]!.observedValue = +(endTime - startTime).toFixed(3);

				if (
					checks['cache:responseTime']![0]!.observedValue > checks['cache:responseTime']![0]!.threshold! &&
					checks['cache:responseTime']![0]!.status !== 'error'
				) {
					checks['cache:responseTime']![0]!.status = 'warn';
				}
			}

			return checks;
		}

		async function testRateLimiter(): Promise<Record<string, HealthCheck[]>> {
			if (env['RATE_LIMITER_ENABLED'] !== true || !rateLimiter) {
				return {};
			}

			const checks: Record<string, HealthCheck[]> = {
				'rateLimiter:responseTime': [
					{
						status: 'ok',
						componentType: 'ratelimiter',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env['RATE_LIMITER_HEALTHCHECK_THRESHOLD'] ? +env['RATE_LIMITER_HEALTHCHECK_THRESHOLD'] : 150,
					},
				],
			};

			const startTime = performance.now();

			try {
				await rateLimiter.consume(`health-${checkID}`, 1);
				await rateLimiter.delete(`health-${checkID}`);
			} catch (err: any) {
				checks['rateLimiter:responseTime']![0]!.status = 'error';
				checks['rateLimiter:responseTime']![0]!.output = err;
			} finally {
				const endTime = performance.now();
				checks['rateLimiter:responseTime']![0]!.observedValue = +(endTime - startTime).toFixed(3);

				if (
					checks['rateLimiter:responseTime']![0]!.observedValue > checks['rateLimiter:responseTime']![0]!.threshold! &&
					checks['rateLimiter:responseTime']![0]!.status !== 'error'
				) {
					checks['rateLimiter:responseTime']![0]!.status = 'warn';
				}
			}

			return checks;
		}

		async function testRateLimiterGlobal(): Promise<Record<string, HealthCheck[]>> {
			if (env['RATE_LIMITER_GLOBAL_ENABLED'] !== true || !rateLimiterGlobal) {
				return {};
			}

			const checks: Record<string, HealthCheck[]> = {
				'rateLimiterGlobal:responseTime': [
					{
						status: 'ok',
						componentType: 'ratelimiter',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env['RATE_LIMITER_GLOBAL_HEALTHCHECK_THRESHOLD']
							? +env['RATE_LIMITER_GLOBAL_HEALTHCHECK_THRESHOLD']
							: 150,
					},
				],
			};

			const startTime = performance.now();

			try {
				await rateLimiterGlobal.consume(`health-${checkID}`, 1);
				await rateLimiterGlobal.delete(`health-${checkID}`);
			} catch (err: any) {
				checks['rateLimiterGlobal:responseTime']![0]!.status = 'error';
				checks['rateLimiterGlobal:responseTime']![0]!.output = err;
			} finally {
				const endTime = performance.now();
				checks['rateLimiterGlobal:responseTime']![0]!.observedValue = +(endTime - startTime).toFixed(3);

				if (
					checks['rateLimiterGlobal:responseTime']![0]!.observedValue >
						checks['rateLimiterGlobal:responseTime']![0]!.threshold! &&
					checks['rateLimiterGlobal:responseTime']![0]!.status !== 'error'
				) {
					checks['rateLimiterGlobal:responseTime']![0]!.status = 'warn';
				}
			}

			return checks;
		}

		async function testStorage(): Promise<Record<string, HealthCheck[]>> {
			const storage = await getStorage();
			const { names, defaultLocation } = getStorageLocations();

			const checks: Record<string, HealthCheck[]> = {};

			if (defaultLocation === undefined) {
				checks['storage:locations'] = [
					{ status: 'error', componentType: 'objectstore', output: INVALID_DEFAULT_LOCATION },
				];
			}

			for (const location of names) {
				const disk = storage.location(location);
				const envThresholdKey = `STORAGE_${location}_HEALTHCHECK_THRESHOLD`.toUpperCase();

				checks[`storage:${location}:responseTime`] = [
					{
						status: 'ok',
						componentType: 'objectstore',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env[envThresholdKey] ? +env[envThresholdKey] : 750,
					},
				];

				const startTime = performance.now();
				let endTime: number | undefined;

				try {
					await disk.write(`health-${checkID}`, Readable.from(['check']));

					try {
						await buffer(await disk.read(`health-${checkID}`));
					} finally {
						endTime = performance.now();
						await disk.delete(`health-${checkID}`);
					}
				} catch (err: any) {
					checks[`storage:${location}:responseTime`]![0]!.status = 'error';
					checks[`storage:${location}:responseTime`]![0]!.output = err;
				} finally {
					endTime ??= performance.now();
					checks[`storage:${location}:responseTime`]![0]!.observedValue = +(endTime - startTime).toFixed(3);

					if (
						Number(checks[`storage:${location}:responseTime`]![0]!.observedValue!) >
							checks[`storage:${location}:responseTime`]![0]!.threshold! &&
						checks[`storage:${location}:responseTime`]![0]!.status !== 'error'
					) {
						checks[`storage:${location}:responseTime`]![0]!.status = 'warn';
					}
				}
			}

			return checks;
		}

		async function testEmail(): Promise<Record<string, HealthCheck[]>> {
			const checks: Record<string, HealthCheck[]> = {
				'email:connection': [
					{
						status: 'ok',
						componentType: 'email',
					},
				],
			};

			const mailer = getMailer();

			try {
				await mailer.verify();
			} catch (err: any) {
				checks['email:connection']![0]!.status = 'error';
				checks['email:connection']![0]!.output = err;
			}

			return checks;
		}

		async function testMessenger(): Promise<Record<string, HealthCheck[]>> {
			if (env['MESSENGER_STORE'] !== 'redis') {
				return {};
			}

			return {
				'messenger:status': [
					{
						status: getMessengerStatus() === 'available' ? 'ok' : 'warn',
						componentType: 'messenger',
					},
				],
			};
		}

		async function testScheduleCoordination(): Promise<Record<string, HealthCheck[]>> {
			if (!isCoordinationEnabled()) {
				return {};
			}

			const status = getScheduleCoordinationStatus();

			if (status === 'inactive') {
				return {};
			}

			return {
				'scheduleCoordination:status': [
					{
						status: status === 'ready' ? 'ok' : 'warn',
						componentType: 'coordination',
					},
				],
			};
		}
	}
}
