import { hasFlowSecretMarker } from '@cairncms/constants';
import { parseJSON } from '@cairncms/utils';

/** A string field shows a stored flow secret reference as JSON text, which must save back as the reference. */
export function keepFlowSecretReference(opened: unknown, text: string): unknown {
	if (!hasFlowSecretMarker(opened)) return text;

	try {
		const parsed: unknown = parseJSON(text);
		return hasFlowSecretMarker(parsed) ? parsed : text;
	} catch {
		return text;
	}
}
