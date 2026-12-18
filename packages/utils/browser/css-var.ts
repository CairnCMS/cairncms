/**
 * Get the value of a globally registered CSS variable
 */
export function cssVar(name: string, element: Element = document.body) {
	// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Vue template refs become null on unmount.
	return getComputedStyle(element ?? document.body)
		.getPropertyValue(name)
		.trim();
}
