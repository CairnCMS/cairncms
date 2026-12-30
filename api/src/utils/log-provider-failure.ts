import { errors } from 'openid-client';
import logger from '../logger.js';
import { redactSensitive } from './redact-sensitive.js';
import { safeLogFragment } from './safe-log-fragment.js';

const MAX_TEXT_LENGTH = 1024;

export type ProviderFailureContext = {
	provider: string;
	credentials: ReadonlyArray<string | null | undefined>;
};

/** The client joins arrays for Basic auth and sends each element separately in form posts. */
export function credentialForms(value: unknown): string[] {
	return Array.isArray(value) ? [value.join(','), ...value.map(String)] : [String(value)];
}

export function logProviderFailure(
	label: string,
	error: errors.OPError | errors.RPError,
	context: ProviderFailureContext
): void {
	logger.warn(failureDetails(error, context), label);
}

function failureDetails(
	error: errors.OPError | errors.RPError,
	context: ProviderFailureContext
): Record<string, string> {
	try {
		return { provider: context.provider, ...errorText(error, context.credentials) };
	} catch {
		return { provider: context.provider };
	}
}

function errorText(
	error: errors.OPError | errors.RPError,
	credentials: ProviderFailureContext['credentials']
): Record<string, string> {
	const secrets = new Set(credentials.filter((value): value is string => typeof value === 'string' && value !== ''));
	const text: Record<string, string> = {};

	if (error instanceof errors.OPError) {
		if (typeof error.error === 'string') text['code'] = safeLogFragment(redactSensitive(error.error, secrets));

		if (typeof error.error_description === 'string') {
			text['description'] = safeLogFragment(redactSensitive(error.error_description, secrets), MAX_TEXT_LENGTH);
		}

		return text;
	}

	text['reason'] = safeLogFragment(redactSensitive(error.message, secrets), MAX_TEXT_LENGTH);
	return text;
}
