import type { Driver } from '@cairncms/storage';
import type { Readable } from 'node:stream';

/**
 * Stands in for a storage location that couldn't be set up. Every operation rejects with the
 * reason it was given, so the failure stays with this location.
 */
export class UnavailableLocation implements Driver {
	private readonly message: string;

	constructor(config: Record<string, unknown>) {
		this.message = String(config['message']);
	}

	async read(): Promise<Readable> {
		throw this.failure();
	}

	async write(_filepath: string, content: Readable): Promise<void> {
		content.destroy();
		throw this.failure();
	}

	async delete(): Promise<void> {
		throw this.failure();
	}

	async stat(): Promise<never> {
		throw this.failure();
	}

	async exists(): Promise<boolean> {
		throw this.failure();
	}

	async move(): Promise<void> {
		throw this.failure();
	}

	async copy(): Promise<void> {
		throw this.failure();
	}

	list(): AsyncIterable<string> {
		return {
			[Symbol.asyncIterator]: () => ({
				next: () => Promise.reject(this.failure()),
			}),
		};
	}

	private failure(): Error {
		return new Error(this.message);
	}
}
