import { inject } from 'vitest';
import { randomUUID } from 'node:crypto';
import { withService } from './service';
import { createEnvironmentTest, apiFixtures, type EnvironmentOptions } from './environment';
import { capturePrerequisite, requirePrerequisite, type Prerequisite } from './prerequisite';
import { setupRequest } from './request';

export const fakeGcsImage =
	'fsouza/fake-gcs-server@sha256:797ce226d62f947c009dc40246b30cfb456b8473d8241407f9d6f2c04e4d69ef';

export type GcsStorageService = {
	names: (prefix: string) => Promise<string[]>;
	bytes: (name: string) => Promise<Buffer>;
	env: Record<string, string>;
	available: () => boolean;
};

export async function withGcsStorage(
	directory: string,
	signal: AbortSignal,
	use: (storage: GcsStorageService) => Promise<void>
) {
	await withService(
		{
			name: 'fake-gcs-server',
			image: fakeGcsImage,
			port: 4443,
			command: ['-scheme', 'http', '-port', '4443'],
		},
		directory,
		signal,
		async (service) => {
			const endpoint = `http://${service.host}:${service.port}`;
			const bucket = `integration-${randomUUID()}`;
			const objects = `/storage/v1/b/${bucket}/o`;

			await setupRequest(endpoint).post('/storage/v1/b').query({ project: 'cairncms' }).send({ name: bucket });

			const names = async (prefix: string) => {
				const found: string[] = [];
				let pageToken: string | undefined;

				do {
					const page = await setupRequest(endpoint)
						.get(objects)
						.query({ prefix, ...(pageToken ? { pageToken } : {}) });

					found.push(...(page.body.items ?? []).map((item: { name: string }) => item.name));
					pageToken = page.body.nextPageToken;
				} while (pageToken);

				return found.sort();
			};

			const bytes = async (name: string) => {
				const response = await setupRequest(endpoint)
					.get(`${objects}/${encodeURIComponent(name)}`)
					.query({ alt: 'media' })
					.responseType('arraybuffer');

				return response.body as Buffer;
			};

			await use({
				names,
				bytes,
				available: service.available,
				env: {
					STORAGE_LOCATIONS: 'local,gcs',
					STORAGE_GCS_DRIVER: 'gcs',
					STORAGE_GCS_BUCKET: bucket,
					STORAGE_GCS_API_ENDPOINT: endpoint,
				},
			});
		}
	);
}

export function createGcsStorageTest(options: EnvironmentOptions = {}) {
	return createEnvironmentTest()
		.extend<{
			gcsStorageState: Prerequisite<GcsStorageService>;
			gcsStorage: GcsStorageService;
			configurationState: Prerequisite<EnvironmentOptions>;
		}>({
			gcsStorageState: [
				async ({ cancellationSignal, teardownFailures }, use) => {
					await capturePrerequisite(
						(ready) => withGcsStorage(inject('integration').directory, cancellationSignal, ready),
						use,
						teardownFailures
					);
				},
				{ scope: 'file' },
			],
			configurationState: [
				async ({ gcsStorageState }, use) => {
					if (!gcsStorageState.ok) return use(gcsStorageState);
					await use({ ok: true, value: { ...options, env: { ...options.env, ...gcsStorageState.value.env } } });
				},
				{ scope: 'file' },
			],
			gcsStorage: async ({ gcsStorageState, task, skip }, use) => {
				const storage = requirePrerequisite(gcsStorageState, 'GCS storage', { task, skip });
				if (!storage.available()) throw new Error('Owned GCS storage stopped');
				await use(storage);
			},
		})
		.extend(apiFixtures);
}
