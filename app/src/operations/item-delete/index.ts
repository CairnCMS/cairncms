import { defineOperationApp } from '@cairncms/utils';
import { toArray } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'item-delete',
	icon: 'delete',
	name: '$t:operations.item-delete.name',
	description: '$t:operations.item-delete.description',
	overview: ({ collection, key }) => {
		const overviewItems = [
			{
				label: '$t:collection',
				text: collection,
			},
			{
				label: '$t:operations.item-delete.key',
				text: toArray(key).length > 0 ? toArray(key).join(', ') : '--',
			},
		];

		return overviewItems;
	},
	options: fieldsFromMetadata('item-delete', {
		collection: {
			name: '$t:collection',
			meta: {
				width: 'half',
				interface: 'system-collection',
			},
		},
		permissions: {
			name: '$t:permissions',
			meta: {
				width: 'half',
				interface: 'select-dropdown',
			},
			choiceText: {
				$trigger: 'From Trigger',
				$public: 'Public Role',
				$full: 'Full Access',
			},
		},
		emitEvents: {
			name: '$t:operations.item-delete.emit_events',
			meta: {
				width: 'half',
				interface: 'boolean',
			},
		},
		key: {
			name: '$t:operations.item-delete.key',
			meta: {
				width: 'half',
				interface: 'tags',
				options: {
					iconRight: 'vpn_key',
				},
			},
		},
		query: {
			name: '$t:operations.item-delete.query',
			meta: {
				width: 'full',
				interface: 'input-code',
				options: {
					language: 'json',
					placeholder: JSON.stringify(
						{
							filter: {
								status: {
									_eq: 'active',
								},
							},
						},
						null,
						2
					),
					template: JSON.stringify(
						{
							filter: {
								status: {
									_eq: 'active',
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
