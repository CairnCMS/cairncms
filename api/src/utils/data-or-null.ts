/** Read filters can replace the result. Preserve the response's `data` key when no item remains. */
export function dataOrNull(value: unknown): unknown {
	return value || null;
}
