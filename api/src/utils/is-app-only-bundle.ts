import { APP_EXTENSION_TYPES } from '@cairncms/constants';
import type { Extension } from '@cairncms/types';
import { isIn } from '@cairncms/utils';

export function isAppOnlyBundle(extension: Extension): boolean {
	if (extension.type !== 'bundle' || extension.entries.length === 0) return false;

	return extension.entries.every((entry) => isIn(entry.type, APP_EXTENSION_TYPES));
}
