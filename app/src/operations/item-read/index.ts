import { defineOperationApp } from '@cairncms/utils';
import { toArray } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'item-read',
	icon: 'visibility',
	name: '$t:operations.item-read.name',
	description: '$t:operations.item-read.description',
	overview: ({ collection, key }) => {
		const overviewItems = [
			{
				label: '$t:collection',
				text: collection,
			},
			{
				label: '$t:operations.item-read.key',
				text: toArray(key).length > 0 ? toArray(key).join(', ') : '--',
			},
		];

		return overviewItems;
	},
	options: fieldsFromMetadata('item-read', {
		permissions: {
			name: '$t:permissions',
			meta: {
				width: 'full',
				interface: 'select-dropdown',
			},
			choiceText: {
				$trigger: 'From Trigger',
				$public: 'Public Role',
				$full: 'Full Access',
			},
		},
		collection: {
			name: '$t:collection',
			meta: {
				width: 'half',
				interface: 'system-collection',
			},
		},
		key: {
			name: '$t:operations.item-read.key',
			meta: {
				width: 'half',
				interface: 'tags',
				options: {
					iconRight: 'vpn_key',
				},
			},
		},
		query: {
			name: '$t:operations.item-read.query',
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
		emitEvents: {
			name: '$t:operations.item-create.emit_events',
			meta: {
				width: 'half',
				interface: 'boolean',
			},
		},
	}),
});
