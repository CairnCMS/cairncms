import { StorageManager } from '@cairncms/storage';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { _cache, getStorage } from './index.js';
import { registerDrivers, type DriverFailure } from './register-drivers.js';
import { registerLocations } from './register-locations.js';

vi.mock('@cairncms/storage');

// Factories prevent the real env module from processing the developer's .env during test setup.
vi.mock('./register-drivers.js', () => ({ registerDrivers: vi.fn() }));
vi.mock('./register-locations.js', () => ({ registerLocations: vi.fn() }));

let managers: StorageManager[];
let driverFailures: Map<string, DriverFailure>;

beforeEach(() => {
	managers = [];
	driverFailures = new Map([['bogus', { reason: 'unknown' }]]);
	_cache.storage = null;

	vi.mocked(StorageManager).mockImplementation(function () {
		const manager = {} as StorageManager;
		managers.push(manager);
		return manager;
	});

	vi.mocked(registerDrivers).mockResolvedValue(driverFailures);
});

afterEach(() => {
	vi.resetAllMocks();
});

/** Resolves once every pending promise continuation and queued callback has run. */
function settle() {
	return new Promise((resolve) => setImmediate(resolve));
}

/** Records whether a promise has settled, without awaiting it. */
function track(promise: Promise<unknown>) {
	const state = { settled: false };

	promise.then(
		() => (state.settled = true),
		() => (state.settled = true)
	);

	return state;
}

/** A promise that the test resolves or rejects. */
function deferred<T = void>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;

	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});

	return { promise, resolve, reject };
}

test('registers drivers and locations on a new manager, then returns it', async () => {
	const storage = await getStorage();

	expect(managers).toHaveLength(1);
	expect(storage).toBe(managers[0]);
	expect(registerDrivers).toHaveBeenCalledWith(storage);
	expect(registerLocations).toHaveBeenCalledWith(storage, driverFailures);
});

test('reuses the manager after a successful setup', async () => {
	const first = await getStorage();
	const second = await getStorage();

	expect(second).toBe(first);
	expect(StorageManager).toHaveBeenCalledOnce();
	expect(registerLocations).toHaveBeenCalledOnce();
});

test('makes a caller that arrives during setup wait for the fully registered manager', async () => {
	const registration = deferred<Map<string, DriverFailure>>();
	vi.mocked(registerDrivers).mockReturnValueOnce(registration.promise);

	const first = getStorage();
	await settle();

	const second = getStorage();
	const secondState = track(second);
	await settle();

	expect(secondState.settled).toBe(false);
	expect(registerLocations).not.toHaveBeenCalled();

	registration.resolve(driverFailures);

	const [firstStorage, secondStorage] = await Promise.all([first, second]);

	expect(secondStorage).toBe(firstStorage);
	expect(StorageManager).toHaveBeenCalledOnce();
	expect(registerDrivers).toHaveBeenCalledOnce();
	expect(registerLocations).toHaveBeenCalledOnce();
	expect(registerLocations).toHaveBeenCalledWith(firstStorage, driverFailures);
});

test('resolves only after location registration finishes', async () => {
	const registration = deferred();
	let entered!: () => void;
	const entry = new Promise<void>((resolve) => (entered = resolve));

	vi.mocked(registerLocations).mockImplementationOnce(() => {
		entered();
		return registration.promise;
	});

	const first = getStorage();
	await entry;

	const second = getStorage();
	const firstState = track(first);
	const secondState = track(second);
	await settle();

	expect(firstState.settled).toBe(false);
	expect(secondState.settled).toBe(false);

	registration.resolve();

	const [firstStorage, secondStorage] = await Promise.all([first, second]);

	expect(secondStorage).toBe(firstStorage);
});

test('rejects every caller waiting on a failed setup, and runs setup again on the next call', async () => {
	const registration = deferred<Map<string, DriverFailure>>();
	const failure = new Error('registration failed');
	vi.mocked(registerDrivers).mockReturnValueOnce(registration.promise);

	const first = getStorage();
	await settle();

	const second = getStorage();

	registration.reject(failure);

	await expect(first).rejects.toBe(failure);
	await expect(second).rejects.toBe(failure);
	expect(registerLocations).not.toHaveBeenCalled();

	const retried = await getStorage();

	expect(managers).toHaveLength(2);
	expect(retried).toBe(managers[1]);
	expect(registerLocations).toHaveBeenCalledWith(retried, driverFailures);
});

test('keeps a newer setup cached when an earlier one fails', async () => {
	const registration = deferred<Map<string, DriverFailure>>();
	vi.mocked(registerDrivers).mockReturnValueOnce(registration.promise);

	const abandoned = getStorage();
	await settle();

	_cache.storage = null;
	const current = getStorage();

	registration.reject(new Error('registration failed'));

	await expect(abandoned).rejects.toThrow('registration failed');
	expect(_cache.storage).toBe(current);

	const storage = await current;

	expect(storage).toBe(managers[1]);
});
