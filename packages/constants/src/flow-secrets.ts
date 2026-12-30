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
