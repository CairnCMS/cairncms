import { createApp, nextTick } from 'vue';
import { afterAll, beforeAll, expect, test, vi, type MockInstance } from 'vitest';
import { i18n } from './lang';
import { getInternalOperations } from './operations';
import { translate } from './utils/translate-object-values';

const components = vi.hoisted(() => ({
	claimedLog: { name: 'ClaimedLogOptions', render: () => null },
	notify: { name: 'NotifyOptions', render: () => null },
}));

vi.mock('@cairncms-extensions', () => ({
	ready: Promise.resolve(),
	interfaces: [],
	displays: [],
	layouts: [],
	modules: [],
	panels: [],
	'item-views': [],
	operations: [
		{ id: 'log', name: 'Claimed log', icon: 'bolt', overview: null, options: components.claimedLog },
		{ id: 'acme-notify', name: 'Acme notify', icon: 'bolt', overview: null, options: components.notify },
		{ id: '$t:claimed_operation_id', name: '$t:claimed_operation_label', icon: 'bolt', overview: null, options: null },
	],
}));

vi.mock('./interfaces', () => ({ getInternalInterfaces: () => [], registerInterfaces: () => undefined }));
vi.mock('./displays', () => ({ getInternalDisplays: () => [], registerDisplays: () => undefined }));
vi.mock('./layouts', () => ({ getInternalLayouts: () => [], registerLayouts: () => undefined }));
vi.mock('./panels', () => ({ getInternalPanels: () => [], registerPanels: () => undefined }));
vi.mock('./item-views', () => ({ getInternalItemViews: () => [] }));

vi.mock('./modules', async () => {
	const { shallowRef } = await import('vue');

	return {
		getInternalModules: () => [],
		registerModules: () => ({
			registeredModules: shallowRef([]),
			onHydrateModules: async () => undefined,
			onDehydrateModules: async () => undefined,
		}),
	};
});

let warn: MockInstance;
let component: MockInstance;
let inventory: () => { id: string; name: string; options: unknown }[];

beforeAll(async () => {
	i18n.global.mergeLocaleMessage('en-US', { claimed_operation_id: 'log', claimed_operation_label: 'Claimed label' });

	i18n.global.mergeLocaleMessage('de-DE', {
		claimed_operation_id: 'log',
		claimed_operation_label: 'Beanspruchte Bezeichnung',
	});

	warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	const { loadExtensions, registerExtensions, useExtensions } = await import('./extensions');
	const app = createApp({});
	component = vi.spyOn(app, 'component');

	await loadExtensions();
	registerExtensions(app);

	inventory = () => useExtensions().operations.value;
});

afterAll(() => {
	i18n.global.locale.value = 'en-US';
	vi.restoreAllMocks();
});

test('the editor keeps the built-in form for a reserved ID and never registers the claiming component', () => {
	const builtinLog = getInternalOperations().find(({ id }) => id === 'log')!;
	const log = inventory().filter(({ id }) => id === 'log');

	expect(log).toHaveLength(1);
	expect(log[0]!.options).toEqual(translate(builtinLog).options);
	expect(component).not.toHaveBeenCalledWith('operation-options-log', components.claimedLog);

	expect(inventory().find(({ id }) => id === 'acme-notify')?.name).toBe('Acme notify');
	expect(component).toHaveBeenCalledWith('operation-options-acme-notify', components.notify);
	expect(warn).toHaveBeenCalledWith(expect.stringContaining('"log"'));
});

test('an operation ID stays untranslated while its label follows the locale', async () => {
	const claimed = () => inventory().find(({ id }) => id === '$t:claimed_operation_id');

	expect(inventory().filter(({ id }) => id === 'log')).toHaveLength(1);
	expect(claimed()?.name).toBe('Claimed label');

	i18n.global.locale.value = 'de-DE';
	await nextTick();

	expect(inventory().filter(({ id }) => id === 'log')).toHaveLength(1);
	expect(claimed()?.name).toBe('Beanspruchte Bezeichnung');
});
