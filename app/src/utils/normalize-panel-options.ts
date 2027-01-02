import type { PanelConfig } from '@cairncms/types';
import { cloneDeep } from 'lodash';

export function normalizePanelOptions(
	panelType: Pick<PanelConfig, 'normalizeOptions'> | null | undefined,
	options: Record<string, any>
): Record<string, any> {
	return panelType?.normalizeOptions ? panelType.normalizeOptions(cloneDeep(options)) : options;
}
