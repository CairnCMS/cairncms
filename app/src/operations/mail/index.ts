import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'mail',
	icon: 'mail',
	name: '$t:operations.mail.name',
	description: '$t:operations.mail.description',
	overview: ({ subject, to, type }) => [
		{
			label: '$t:subject',
			text: subject,
		},
		{
			label: '$t:operations.mail.to',
			text: Array.isArray(to) ? to.join(', ') : to,
		},
		{
			label: '$t:type',
			text: type || 'markdown',
		},
	],
	options: (panel) =>
		fieldsFromMetadata(
			'mail',
			{
				to: {
					name: '$t:operations.mail.to',
					meta: {
						width: 'full',
						interface: 'tags',
						options: {
							placeholder: '$t:operations.mail.to_placeholder',
							iconRight: 'alternate_email',
						},
					},
				},
				subject: {
					name: '$t:subject',
					meta: {
						width: 'full',
						interface: 'input',
						options: {
							iconRight: 'title',
						},
					},
				},
				type: {
					name: '$t:type',
					meta: {
						interface: 'select-dropdown',
						width: 'half',
					},
					choiceText: {
						markdown: '$t:interfaces.input-rich-text-md.markdown',
						wysiwyg: '$t:interfaces.input-rich-text-html.wysiwyg',
						template: '$t:operations.mail.template',
					},
				},
				template: {
					name: '$t:operations.mail.template',
					meta: {
						interface: 'input',
						width: 'half',
						options: {
							placeholder: 'base',
						},
					},
				},
				body: {
					name: '$t:operations.mail.body',
					meta: {
						width: 'full',
						interface: panel.type === 'wysiwyg' ? 'input-rich-text-html' : 'input-rich-text-md',
					},
				},
				data: {
					name: '$t:operations.mail.data',
					meta: {
						width: 'full',
						interface: 'input-code',
						options: {
							language: 'json',
							placeholder: JSON.stringify(
								{
									url: 'example.com',
								},
								null,
								2
							),
							template: JSON.stringify(
								{
									url: 'example.com',
								},
								null,
								2
							),
						},
					},
				},
			},
			panel
		),
});
