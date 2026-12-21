import { isValidJSON } from '@cairncms/utils';

export function getStringifiedValue(value: unknown, isObjectLike: boolean): string {
	if (value === null || value === undefined) return '';

	if (typeof value === 'string') {
		if (!isObjectLike) return value;
		return isJSONStringLiteral(value) ? value : JSON.stringify(value);
	}

	if (typeof value === 'object') return JSON.stringify(value, null, 4);

	return String(value);
}

function isJSONStringLiteral(value: string): boolean {
	return value.trimStart().startsWith('"') && isValidJSON(value);
}
