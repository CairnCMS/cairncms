import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'log',
	icon: 'terminal',
	name: '$t:operations.log.name',
	description: '$t:operations.log.description',
	overview: ({ message }) => [
		{
			label: '$t:operations.log.message',
			text: message,
		},
	],
	options: fieldsFromMetadata('log', {
		message: {
			name: '$t:operations.log.message',
			meta: {
				width: 'full',
				interface: 'input',
				options: {
					placeholder: '$t:operations.log.message_placeholder',
				},
				note: '$t:operation_variables_note',
			},
		},
	}),
});
