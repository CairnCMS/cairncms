import { defineInterface } from '@cairncms/utils';
import InterfaceSystemFlowSecret from './system-flow-secret.vue';

export default defineInterface({
	id: 'system-flow-secret',
	name: '$t:interfaces.system-flow-secret.name',
	icon: 'key',
	component: InterfaceSystemFlowSecret,
	types: ['string'],
	system: true,
	options: [],
});
