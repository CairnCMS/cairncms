import { toConfigSegment } from '@cairncms/constants';
import type { InjectionKey, Ref } from 'vue';

export type FlowSecretNaming = { flowName: string | null; stepName: string | null };

export const flowSecretNamingKey: InjectionKey<Readonly<Ref<FlowSecretNaming>>> = Symbol('flow-secret-naming');

/** An unnamed step is saved under its operation's name, which says nothing about this step. */
export function toFlowSecretNaming(
	flowName: string | null | undefined,
	stepName: string | null | undefined,
	defaultStepName: string
): FlowSecretNaming {
	return {
		flowName: flowName || null,
		stepName: stepName && stepName !== defaultStepName ? stepName : null,
	};
}

export function suggestFlowSecretName(parts: ReadonlyArray<string | null | undefined>): string | null {
	const segments = parts.map((part) => toConfigSegment(part ?? '')).filter((segment) => segment.length > 0);

	return segments.length > 0 ? segments.join('_') : null;
}
