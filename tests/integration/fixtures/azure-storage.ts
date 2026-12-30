import { inject } from 'vitest';
import { BlobServiceClient, StorageSharedKeyCredential, type ContainerClient } from '@azure/storage-blob';
import { randomUUID } from 'node:crypto';
import { withService } from './service';
import { createEnvironmentTest, apiFixtures, type EnvironmentOptions } from './environment';
import { capturePrerequisite, requirePrerequisite, type Prerequisite } from './prerequisite';

export const azuriteImage =
	'mcr.microsoft.com/azure-storage/azurite@sha256:c26024d62bf4a5b88a40968afd217234c00e1fc9a4790dc6105d1ca7979f6eec';

const accountName = 'devstoreaccount1';

// Azurite's published development account key.
const accountKey = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==';

// The Azure SDK sends every request through a proxy named in any of these, including requests to Azurite.
const proxyVariables = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'];

export type AzureStorageService = {
	container: ContainerClient;
	env: Record<string, string>;
	available: () => boolean;
};

function withoutProxy<T>(create: () => T): T {
	const inherited = proxyVariables.map((name) => [name, process.env[name]] as const);

	for (const name of proxyVariables) process.env[name] = '';

	try {
		return create();
	} finally {
		for (const [name, value] of inherited) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}

export async function withAzureStorage(
	directory: string,
	signal: AbortSignal,
	use: (storage: AzureStorageService) => Promise<void>
) {
	await withService(
		{
			name: 'azurite',
			image: azuriteImage,
			port: 10000,
			command: ['azurite-blob', '--blobHost', '0.0.0.0', '--blobPort', '10000', '--location', '/data'],
		},
		directory,
		signal,
		async (service) => {
			const endpoint = `http://${service.host}:${service.port}/${accountName}`;
			const containerName = `integration-${randomUUID()}`;

			const client = withoutProxy(
				() =>
					new BlobServiceClient(endpoint, new StorageSharedKeyCredential(accountName, accountKey), {
						retryOptions: { maxTries: 1 },
					})
			);

			const container = client.getContainerClient(containerName);

			await container.create({ abortSignal: AbortSignal.timeout(10_000) });

			await use({
				container,
				available: service.available,
				env: {
					STORAGE_LOCATIONS: 'local,azure',
					STORAGE_AZURE_DRIVER: 'azure',
					STORAGE_AZURE_CONTAINER_NAME: containerName,
					STORAGE_AZURE_ACCOUNT_NAME: accountName,
					STORAGE_AZURE_ACCOUNT_KEY: accountKey,
					STORAGE_AZURE_ENDPOINT: endpoint,
					...Object.fromEntries(proxyVariables.map((name) => [name, ''])),
				},
			});
		}
	);
}

export function createAzureStorageTest(options: EnvironmentOptions = {}) {
	return createEnvironmentTest()
		.extend<{
			azureStorageState: Prerequisite<AzureStorageService>;
			azureStorage: AzureStorageService;
			configurationState: Prerequisite<EnvironmentOptions>;
		}>({
			azureStorageState: [
				async ({ cancellationSignal, teardownFailures }, use) => {
					await capturePrerequisite(
						(ready) => withAzureStorage(inject('integration').directory, cancellationSignal, ready),
						use,
						teardownFailures
					);
				},
				{ scope: 'file' },
			],
			configurationState: [
				async ({ azureStorageState }, use) => {
					if (!azureStorageState.ok) return use(azureStorageState);
					await use({ ok: true, value: { ...options, env: { ...options.env, ...azureStorageState.value.env } } });
				},
				{ scope: 'file' },
			],
			azureStorage: async ({ azureStorageState, task, skip }, use) => {
				const storage = requirePrerequisite(azureStorageState, 'Azure storage', { task, skip });
				if (!storage.available()) throw new Error('Owned Azure storage stopped');
				await use(storage);
			},
		})
		.extend(apiFixtures);
}
