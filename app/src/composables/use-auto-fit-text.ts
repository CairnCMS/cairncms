import type { Ref } from 'vue';

const MIN_FONT_SIZE_REM = 0.125;
const MAX_FONT_SIZE_REM = 32;

// Search steps are in pixels, because element dimensions are only reported in pixels
const PRECISION_PX = 0.15;
const BINARY_SEARCH_STOP_PX = PRECISION_PX * 4;

function pixels(value: string): number {
	return parseFloat(value) || 0;
}

/**
 * Sizes the child's text to the largest font that fits inside the parent, writing the result in rem.
 * Leaves the font size alone when either element is missing or the parent has no room to measure.
 */
export function useAutoFontFit(parent: Ref<HTMLElement | null>, child: Ref<HTMLElement | null>) {
	const adjustFontSize = () => {
		const parentContainer = parent.value;
		const childContainer = child.value;

		if (!parentContainer || !childContainer) return;

		const rootFontSize = pixels(getComputedStyle(document.documentElement).fontSize);
		if (rootFontSize <= 0) return;

		const parentStyle = getComputedStyle(parentContainer);
		const childStyle = getComputedStyle(childContainer);

		const width =
			parentContainer.offsetWidth -
			pixels(parentStyle.paddingLeft) -
			pixels(parentStyle.paddingRight) -
			pixels(childStyle.marginLeft) -
			pixels(childStyle.marginRight);

		const height =
			parentContainer.offsetHeight -
			pixels(parentStyle.paddingTop) -
			pixels(parentStyle.paddingBottom) -
			pixels(childStyle.marginTop) -
			pixels(childStyle.marginBottom);

		if (width <= 0 || height <= 0) return;

		const fits = (fontSize: number) => {
			childContainer.style.fontSize = `${fontSize / rootFontSize}rem`;
			return childContainer.offsetHeight <= height && childContainer.offsetWidth <= width;
		};

		const maxFontSize = MAX_FONT_SIZE_REM * rootFontSize;
		let low = MIN_FONT_SIZE_REM * rootFontSize;
		let high = maxFontSize;

		while (high - low > BINARY_SEARCH_STOP_PX) {
			const middle = (low + high) / 2;

			if (fits(middle)) {
				low = middle;
			} else {
				high = middle;
			}
		}

		let fontSize = low;

		while (fontSize + PRECISION_PX <= maxFontSize && fits(fontSize + PRECISION_PX)) {
			fontSize += PRECISION_PX;
		}

		fits(fontSize);
	};

	return { adjustFontSize };
}
