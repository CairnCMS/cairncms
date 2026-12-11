import { h } from 'vue';

export const interfaces = [
	{
		id: 'cairn-fixture-app-bundle-interface',
		name: 'Cairn Fixture App Bundle Interface',
		icon: 'box',
		component: {
			setup: () => () => h('div', 'cairn fixture app bundle interface'),
		},
		types: ['string'],
	},
];

export const displays = [
	{
		id: 'cairn-fixture-app-bundle-display',
		name: 'Cairn Fixture App Bundle Display',
		icon: 'box',
		component: {
			setup: () => () => h('div', 'cairn fixture app bundle display'),
		},
		types: ['string'],
	},
];
