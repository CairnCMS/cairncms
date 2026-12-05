import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'sleep',
	icon: 'schedule',
	name: '$t:operations.sleep.name',
	description: '$t:operations.sleep.description',
	overview: ({ milliseconds }) => [
		{
			label: '$t:operations.sleep.milliseconds',
			text: milliseconds,
		},
	],
	options: fieldsFromMetadata('sleep', {
		milliseconds: {
			name: '$t:operations.sleep.milliseconds',
			meta: {
				width: 'full',
				interface: 'input',
				options: {
					min: 0,
					type: 'integer',
					placeholder: '1000',
				},
			},
		},
	}),
});
