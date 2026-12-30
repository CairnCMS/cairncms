import {
	FLOW_SECRET_MARKER,
	FLOW_SECRET_VARIABLE_PREFIX,
	getFlowSecretVariableName,
	hasFlowSecretMarker,
	isFlowSecretReference,
	type OperationMetadata,
	type OperationValue,
} from '@cairncms/constants';
import { ServiceUnavailableException } from '@cairncms/exceptions';
import { isPlainObject, omitBy } from 'lodash-es';
import { InvalidConfigException } from '../exceptions/invalid-config.js';

type Path = readonly (string | number)[];

/** `[]` stands for each item of a list. */
type Position = readonly string[];

export type StoredFlowSecret = { path: Path; name: string };

export type StoredFlowSecrets = { references: StoredFlowSecret[] } | { malformedAt: Path };

export type ResolvedFlowSecret = { path: Path; value: string };

function positionsOf(shape: OperationValue | undefined, position: Position): Position[] {
	switch (shape?.kind) {
		case 'flowSecret':
			return [position];
		case 'oneOf':
			return shape.options.flatMap((option) => positionsOf(option, position));
		case 'list':
			return positionsOf(shape.items, [...position, '[]']);
		case 'object':
			return Object.entries(shape.properties ?? {}).flatMap(([name, property]) =>
				positionsOf(property, [...position, name])
			);
		default:
			return [];
	}
}

function declaredPositions(metadata: OperationMetadata | undefined): Position[] {
	if (metadata === undefined || metadata.inputs === 'undeclared') return [];

	return metadata.inputs.flatMap(({ field, accepts }) => positionsOf(accepts, [field]));
}

export function acceptsFlowSecrets(metadata: OperationMetadata): boolean {
	return declaredPositions(metadata).length > 0;
}

/** Returns the path of the first malformed reference. */
function collect(value: unknown, position: Position, path: Path, found: StoredFlowSecret[]): Path | undefined {
	const [segment, ...rest] = position;

	if (segment === undefined) {
		if (!hasFlowSecretMarker(value)) return undefined;
		if (!isFlowSecretReference(value)) return path;

		found.push({ path, name: value[FLOW_SECRET_MARKER] });
		return undefined;
	}

	if (segment === '[]') {
		if (!Array.isArray(value)) return undefined;

		for (const [index, item] of value.entries()) {
			const malformedAt = collect(item, rest, [...path, index], found);
			if (malformedAt !== undefined) return malformedAt;
		}

		return undefined;
	}

	if (!isPlainObject(value)) return undefined;

	return collect((value as Record<string, unknown>)[segment], rest, [...path, segment], found);
}

/** Reads references only where the metadata accepts one, before interpolation can produce look-alikes. */
export function readStoredFlowSecrets(metadata: OperationMetadata | undefined, options: unknown): StoredFlowSecrets {
	const references: StoredFlowSecret[] = [];

	for (const position of declaredPositions(metadata)) {
		const malformedAt = collect(options, position, [], references);
		if (malformedAt !== undefined) return { malformedAt };
	}

	return { references };
}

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

/** Reads raw `process.env`, which keeps each value as written, unlike the coerced env object. */
export function resolveFlowSecrets(stored: StoredFlowSecrets): ResolvedFlowSecret[] {
	if ('malformedAt' in stored) {
		throw new InvalidConfigException(
			`The flow secret reference at "${stored.malformedAt.join('.')}" isn't well formed.`
		);
	}

	return stored.references.map(({ path, name }) => {
		const value: unknown = process.env[getFlowSecretVariableName(name)];

		if (typeof value !== 'string' || value.length === 0) {
			throw new ServiceUnavailableException(`The flow secret ${name} isn't set on this instance.`, {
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

/** Flow secrets never enter `$env`, even when the allow list names one. */
export function omitFlowSecrets(picked: Record<string, unknown>): Record<string, unknown> {
	return omitBy(picked, (_value, key) => key.startsWith(FLOW_SECRET_VARIABLE_PREFIX));
}
