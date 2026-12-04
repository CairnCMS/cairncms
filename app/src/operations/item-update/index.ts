import { defineOperationApp, toArray } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'item-update',
	icon: 'edit',
	name: '$t:operations.item-update.name',
	description: '$t:operations.item-update.description',
	overview: ({ collection, key }) => {
		const overviewItems = [
			{
				label: '$t:collection',
				text: collection,
			},
			{
				label: '$t:operations.item-update.key',
				text: toArray(key).length > 0 ? toArray(key).join(', ') : '--',
			},
		];

		return overviewItems;
	},
	options: fieldsFromMetadata('item-update', {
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
			name: '$t:operations.item-update.emit_events',
			meta: {
				width: 'half',
				interface: 'boolean',
			},
		},
		key: {
			name: '$t:operations.item-update.key',
			meta: {
				width: 'half',
				interface: 'tags',
				options: {
					iconRight: 'vpn_key',
				},
			},
		},
		payload: {
			name: '$t:operations.item-update.payload',
			meta: {
				width: 'full',
				interface: 'input-code',
				options: {
					language: 'json',
					placeholder: '$t:item_payload_placeholder',
				},
			},
		},
		query: {
			name: '$t:operations.item-update.query',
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
