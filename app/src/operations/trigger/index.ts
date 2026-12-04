import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';
import { useFlowsStore } from '@/stores/flows';

export default defineOperationApp({
	id: 'trigger',
	icon: 'flag',
	name: '$t:operations.trigger.name',
	description: '$t:operations.trigger.description',
	overview: ({ flow }) => [
		{
			label: '$t:operations.trigger.flow',
			text: flow,
		},
	],
	options: (panel) => {
		const flowStore = useFlowsStore();

		const flowChoices = flowStore.flows
			.filter((flow) => flow.trigger === 'operation')
			.map((flow) => {
				return { text: flow.name, value: flow.id };
			});

		return fieldsFromMetadata(
			'trigger',
			{
				flow: {
					name: '$t:operations.trigger.flow',
					meta: {
						width: 'half',
						interface: 'select-dropdown',
						options: {
							choices: flowChoices,
							iconRight: 'bolt',
							placeholder: '$t:a_flow_uuid',
						},
					},
				},
				iterationMode: {
					name: '$t:operations.trigger.iteration_mode',
					meta: {
						width: 'half',
						interface: 'select-dropdown',
						note: '$t:operations.trigger.iteration_mode_note',
					},
					choiceText: {
						parallel: '$t:operations.trigger.parallel',
						serial: '$t:operations.trigger.serial',
						batch: '$t:operations.trigger.batch',
					},
				},
				batchSize: {
					name: '$t:operations.trigger.batch_size',
					meta: {
						width: 'half',
						interface: 'input',
					},
					whenInapplicable: 'omit',
				},
				payload: {
					name: '$t:payload',
					meta: {
						width: 'full',
						interface: 'input-code',
						options: {
							language: 'json',
							placeholder: JSON.stringify(
								{
									user: '{{ $accountability.user }}',
									data: '{{ $last }}',
								},
								null,
								2
							),
							template: JSON.stringify(
								{
									user: '{{ $accountability.user }}',
									data: '{{ $last }}',
								},
								null,
								2
							),
						},
					},
				},
			},
			panel
		);
	},
});
