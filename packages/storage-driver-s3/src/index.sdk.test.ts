import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DriverS3Config } from './index.js';
import { DriverS3 } from './index.js';

type RequestAddress = { protocol: string; hostname: string; port?: number; path: string };

class Stopped extends Error {}

// FIPS or dual-stack makes the SDK reject a custom endpoint, and the auto defaults mode queries the EC2 metadata service.
beforeEach(() => {
	vi.stubEnv('AWS_USE_FIPS_ENDPOINT', 'false');
	vi.stubEnv('AWS_USE_DUALSTACK_ENDPOINT', 'false');
	vi.stubEnv('AWS_EC2_METADATA_DISABLED', 'true');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

async function requestAddress(config: Pick<DriverS3Config, 'endpoint' | 'root'>) {
	const driver = new DriverS3({
		key: 'access-key',
		secret: 'secret-key',
		bucket: 'media',
		region: 'us-east-1',
		forcePathStyle: true,
		...config,
	});

	let address: string | undefined;

	driver['client'].middlewareStack.add(
		() => async (args) => {
			const { protocol, hostname, port, path } = args.request as RequestAddress;
			address = `${protocol}//${hostname}${port ? `:${port}` : ''}${path}`;
			throw new Stopped();
		},
		{ step: 'finalizeRequest', priority: 'low' }
	);

	await expect(driver.stat('a1b2.png')).rejects.toBeInstanceOf(Stopped);

	return address;
}

const endpoints = [
	['https://storage.example.com', 'https://storage.example.com'],
	['http://localhost:9000', 'http://localhost:9000'],
	['https://project.storage.example.com/storage/v1/s3', 'https://project.storage.example.com/storage/v1/s3'],
	['http://127.0.0.1:54321/storage/v1/s3', 'http://127.0.0.1:54321/storage/v1/s3'],
	['project.storage.example.com/storage/v1/s3', 'https://project.storage.example.com/storage/v1/s3'],
];

describe('request addresses', () => {
	test.each(endpoints)('%s without a root', async (endpoint, base) => {
		expect(await requestAddress({ endpoint })).toBe(`${base}/media/a1b2.png`);
	});

	test.each(endpoints)('%s with a root', async (endpoint, base) => {
		expect(await requestAddress({ endpoint, root: 'uploads' })).toBe(`${base}/media/uploads/a1b2.png`);
	});
});
