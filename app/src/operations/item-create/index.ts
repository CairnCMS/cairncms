import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'item-create',
	icon: 'add',
	name: '$t:operations.item-create.name',
	description: '$t:operations.item-create.description',
	overview: ({ collection, payload }) => [
		{
			label: '$t:collection',
			text: collection,
		},
		{
			label: '$t:operations.item-create.payload',
			text: payload,
		},
	],
	options: fieldsFromMetadata('item-create', {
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
			name: '$t:operations.item-create.emit_events',
			meta: {
				width: 'half',
				interface: 'boolean',
			},
		},
		payload: {
			name: '$t:operations.item-create.payload',
			meta: {
				width: 'full',
				interface: 'input-code',
				options: {
					language: 'json',
					placeholder: '$t:item_payload_placeholder',
				},
			},
		},
	}),
});
