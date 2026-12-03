import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'condition',
	icon: 'rule',
	name: '$t:operations.condition.name',
	description: '$t:operations.condition.description',
	overview: ({ filter }) => [
		{
			label: '$t:condition_rules',
			text: filter,
		},
	],
	options: () =>
		fieldsFromMetadata('condition', {
			filter: {
				name: '$t:condition_rules',
				meta: {
					width: 'full',
					interface: 'input-code',
					options: {
						language: 'json',
						placeholder: JSON.stringify(
							{
								$trigger: {
									category: {
										_eq: 'Example',
									},
								},
							},
							null,
							2
						),
						template: JSON.stringify(
							{
								$trigger: {
									category: {
										_eq: 'Example',
									},
								},
							},
							null,
							2
						),
					},
				},
			},
		}),
});
