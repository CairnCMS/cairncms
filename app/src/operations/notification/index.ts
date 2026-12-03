import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'notification',
	icon: 'notifications',
	name: '$t:operations.notification.name',
	description: '$t:operations.notification.description',
	overview: ({ subject, message }) => [
		{
			label: '$t:subject',
			text: subject,
		},
		{
			label: '$t:message',
			text: message,
		},
	],
	options: fieldsFromMetadata('notification', {
		recipient: {
			name: '$t:operations.notification.recipient',
			meta: {
				width: 'half',
				interface: 'tags',
				options: {
					iconRight: 'people_alt',
					placeholder: '$t:operations.notification.recipient_placeholder',
				},
				note: '$t:operations.notification.recipient_note',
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
		subject: {
			name: '$t:title',
			meta: {
				width: 'full',
				interface: 'input',
				options: {
					iconRight: 'title',
				},
			},
		},
		message: {
			name: '$t:operations.notification.message',
			meta: {
				width: 'full',
				interface: 'input-rich-text-md',
			},
		},
	}),
});
