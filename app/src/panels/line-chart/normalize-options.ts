import { applyOptionsData } from '@cairncms/utils';

const AXIS_LABELS: Record<string, string> = { xOnly: 'xAxis', yOnly: 'yAxis' };

// Switching panel types preserves unrelated options, so these keys must be unique to line charts.
const CURRENT_KEYS = ['aggregation', 'categoryField', 'measureField'];

/** Raw charts can omit `aggregation`. Edits in different app versions can leave both sets of axis keys. */
function isCurrentChart(options: Record<string, any>): boolean {
	return CURRENT_KEYS.some((key) => options[key] !== undefined);
}

/** Only the unexpanded `group` template tells the editor that the chart can switch between raw and grouped data. */
export function isVariableDrivenChart(options: Record<string, any>): boolean {
	const group = options['group'];
	if (isCurrentChart(options) || typeof group !== 'string') return false;

	return applyOptionsData({ group }, {})['group'] !== group;
}

export function normalizeLineChartOptions(options: Record<string, any>): Record<string, any> {
	if (isVariableDrivenChart(options)) return options;

	const showAxisLabels = AXIS_LABELS[options['showAxisLabels']] ?? options['showAxisLabels'];
	const labels = showAxisLabels === undefined ? {} : { showAxisLabels };

	const isSavedChart = !isCurrentChart(options) && Boolean(options['group'] || options['xAxis']);
	if (!isSavedChart) return { ...options, ...labels };

	// Older clients treat xAxis as the measure on grouped charts and skip charts without it.
	const { group, function: fn, xAxis, yAxis, ...rest } = options;

	if (group) return { ...rest, ...labels, categoryField: group, measureField: xAxis, aggregation: fn ?? 'count' };

	return { ...rest, ...labels, categoryField: xAxis, measureField: yAxis, aggregation: 'none' };
}
