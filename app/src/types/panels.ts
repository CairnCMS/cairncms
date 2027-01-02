export const PANEL_FUNCTIONS = [
	'count',
	'countDistinct',
	'avg',
	'avgDistinct',
	'sum',
	'sumDistinct',
	'min',
	'max',
] as const;

export type PanelFunction = (typeof PANEL_FUNCTIONS)[number];

export type BaseConditionalFillOperators = '=' | '!=' | '>' | '>=' | '<' | '<=';

export type StringConditionalFillOperators =
	| BaseConditionalFillOperators
	| 'contains'
	| 'ncontains'
	| 'starts_with'
	| 'nstarts_with'
	| 'istarts_with'
	| 'nistarts_with'
	| 'ends_with'
	| 'nends_with'
	| 'iends_with'
	| 'niends_with';
