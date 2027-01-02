import {
	FLOW_SECRET_VARIABLE_PREFIX,
	getFlowSecretVariableName,
	readStoredFlowSecrets,
	type OperationMetadata,
	type StoredFlowSecret,
	type StoredFlowSecrets,
} from '@cairncms/constants';
import { ServiceUnavailableException } from '@cairncms/exceptions';
import encodeUrl from 'encodeurl';
import { omitBy } from 'lodash-es';
import { InvalidConfigException } from '../exceptions/invalid-config.js';
import logger from '../logger.js';
import { safeLogFragment } from './safe-log-fragment.js';

type Path = StoredFlowSecret['path'];

export type ResolvedFlowSecret = { path: Path; value: string };

export function classifyStoredFlowSecretsColumn(metadata: OperationMetadata, column: unknown): StoredFlowSecrets {
	let options: unknown = column;

	if (typeof column === 'string') {
		try {
			// Not the shared parser: it drops `__proto__` members, which can turn a malformed reference into a well-formed one.
			options = JSON.parse(column);
		} catch {
			return { references: [] };
		}
	}

	return readStoredFlowSecrets(metadata, options);
}

/**
 * Reads raw `process.env`, which keeps each value as written, unlike the coerced env object. A failure names
 * neither the secret nor its place, which the step's caller may not be allowed to see. The server log identifies
 * the operation and the relevant configuration detail.
 */
export function resolveFlowSecrets(stored: StoredFlowSecrets, operationId: string): ResolvedFlowSecret[] {
	if ('malformedAt' in stored) {
		logger.warn(
			`Operation "${safeLogFragment(operationId)}" has a malformed flow secret reference at "${safeLogFragment(
				stored.malformedAt.join('.')
			)}"`
		);

		throw new InvalidConfigException("A flow secret reference in this step isn't well formed.");
	}

	return stored.references.map(({ path, name }) => {
		const variable = getFlowSecretVariableName(name);
		const value: unknown = process.env[variable];

		if (typeof value !== 'string' || value.length === 0) {
			logger.warn(
				`Operation "${safeLogFragment(operationId)}" uses the flow secret "${safeLogFragment(
					variable
				)}", which isn't available on this instance`
			);

			throw new ServiceUnavailableException("A flow secret this step uses isn't available on this instance.", {
				service: 'flows',
			});
		}

		return { path, value };
	});
}

function replaceAt(value: unknown, path: Path, replacement: string): unknown {
	const [segment, ...rest] = path;

	if (segment === undefined) return replacement;

	if (Array.isArray(value)) {
		const copy = [...value];
		copy[segment as number] = replaceAt(value[segment as number], rest, replacement);
		return copy;
	}

	const record = value as Record<string, unknown>;
	return { ...record, [segment]: replaceAt(record[segment], rest, replacement) };
}

/** Returns a copy for the handler, so the step's recorded options keep each reference's name. */
export function withFlowSecretValues(
	options: Record<string, unknown>,
	secrets: readonly ResolvedFlowSecret[]
): Record<string, unknown> {
	return secrets.reduce<Record<string, unknown>>(
		(current, { path, value }) => replaceAt(current, path, value) as Record<string, unknown>,
		options
	);
}

/** The forms a server sees a URL in, parsed as the HTTP client parses the URL the Request step sends. */
function sentUrlForms(value: string): string[] {
	let parsed: URL;

	// The Request step reports a URL it can't parse on its failure path, so this adds nothing for one.
	try {
		parsed = new URL(encodeUrl(value));
	} catch {
		return [];
	}

	const target = `${parsed.pathname}${parsed.search}`;
	const forms = [parsed.href];

	if (target !== '/') forms.push(target);
	// A server can name the path without its query, as a 404 does.
	if (parsed.pathname !== '/') forms.push(parsed.pathname);

	return forms;
}

function sentForms([position]: Path, value: string): string[] {
	if (position === 'url') return sentUrlForms(value);

	// The HTTP client re-serializes the query the Request step builds with encodeURIComponent.
	if (position === 'query') return [new URL(`http://query.invalid/?v=${encodeURIComponent(value)}`).search.slice(3)];

	// A server reads a header value without its surrounding spaces and tabs.
	if (position === 'headers') {
		const trimmed = value.replace(/^[ \t]+|[ \t]+$/g, '');
		return trimmed === '' ? [] : [trimmed];
	}

	return [];
}

/** Each flow secret's value, plus the forms a server sees it in at its position, for the run to redact. */
export function flowSecretSentForms(secrets: readonly ResolvedFlowSecret[]): string[] {
	const forms = new Set<string>();

	for (const { path, value } of secrets) {
		forms.add(value);
		for (const form of sentForms(path, value)) forms.add(form);
	}

	return [...forms];
}

/** Flow secrets never enter `$env`, even when the allow list names one. */
export function omitFlowSecrets(picked: Record<string, unknown>): Record<string, unknown> {
	return omitBy(picked, (_value, key) => key.startsWith(FLOW_SECRET_VARIABLE_PREFIX));
}
