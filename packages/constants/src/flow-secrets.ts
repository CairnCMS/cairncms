import type { OperationMetadata, OperationValue } from './operations.js';

export const FLOW_SECRET_MARKER = '$flowSecret';

export const FLOW_SECRET_VARIABLE_PREFIX = 'CAIRNCMS_FLOW_';

const FLOW_SECRET_NAME_REGEX = /^[A-Z0-9_]+$/;

export type FlowSecretReference = { [FLOW_SECRET_MARKER]: string };

/** A name maps one to one to its variable, so it is matched exactly, with no case folding. */
export function isFlowSecretName(value: unknown): boolean {
	return typeof value === 'string' && FLOW_SECRET_NAME_REGEX.test(value);
}

/** A malformed reference must fail validation instead of passing through as ordinary data. */
export function hasFlowSecretMarker(value: unknown): value is { [FLOW_SECRET_MARKER]: unknown } {
	return (
		typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, FLOW_SECRET_MARKER)
	);
}

export function isFlowSecretReference(value: unknown): value is FlowSecretReference {
	return hasFlowSecretMarker(value) && Object.keys(value).length === 1 && isFlowSecretName(value[FLOW_SECRET_MARKER]);
}

export function getFlowSecretVariableName(name: string): string {
	return `${FLOW_SECRET_VARIABLE_PREFIX}${name}`;
}

type Path = readonly (string | number)[];

/** `[]` stands for each item of a list. */
type Position = readonly string[];

export type StoredFlowSecret = { path: Path; name: string };

export type StoredFlowSecrets = { references: StoredFlowSecret[] } | { malformedAt: Path };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

	if (!isRecord(value)) return undefined;

	return collect(value[segment], rest, [...path, segment], found);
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
