import {
	FLOW_SECRET_MARKER,
	getFlowSecretVariableName,
	hasFlowSecretMarker,
	isFlowSecretReference,
} from '@cairncms/constants';
import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'request',
	icon: 'link',
	name: '$t:operations.request.name',
	description: '$t:operations.request.description',
	overview: ({ url, method }) => [
		{
			label: '$t:operations.request.url',
			text: isFlowSecretReference(url) ? getFlowSecretVariableName(url[FLOW_SECRET_MARKER]) : url,
		},
		{
			label: '$t:operations.request.method',
			text: method ?? 'GET',
		},
	],
	options: (values) =>
		fieldsFromMetadata(
			'request',
			{
				method: {
					name: '$t:operations.request.method',
					meta: {
						width: 'half',
						interface: 'select-dropdown',
					},
				},
				url: {
					name: '$t:operations.request.url',
					meta: {
						width: 'half',
						interface: 'system-flow-secret',
						...(hasFlowSecretMarker(values?.['url']) && { required: true }),
						options: {
							placeholder: '$t:operations.request.url_placeholder',
						},
					},
				},
				query: {
					name: '$t:operations.request.query',
					meta: {
						width: 'full',
						interface: 'list',
						options: {
							fields: [
								{
									field: 'name',
									name: '$t:name',
									type: 'string',
									meta: {
										width: 'half',
										interface: 'input',
										required: true,
										options: {
											placeholder: '$t:operations.request.query_name_placeholder',
										},
									},
								},
								{
									field: 'value',
									name: '$t:value',
									type: 'string',
									meta: {
										width: 'half',
										interface: 'system-flow-secret',
										required: true,
										options: {
											placeholder: '$t:operations.request.query_value_placeholder',
											nameFrom: 'name',
										},
									},
								},
							],
						},
					},
				},
				headers: {
					name: '$t:operations.request.headers',
					meta: {
						width: 'full',
						interface: 'list',
						options: {
							fields: [
								{
									field: 'header',
									name: '$t:operations.request.header',
									type: 'string',
									meta: {
										width: 'half',
										interface: 'input',
										required: true,
										options: {
											placeholder: '$t:operations.request.header_placeholder',
										},
									},
								},
								{
									field: 'value',
									name: '$t:value',
									type: 'string',
									meta: {
										width: 'half',
										interface: 'system-flow-secret',
										required: true,
										options: {
											placeholder: '$t:operations.request.value_placeholder',
											nameFrom: 'header',
										},
									},
								},
							],
						},
					},
				},
				body: {
					name: '$t:request_body',
					meta: {
						width: 'full',
						interface: 'input-multiline',
						options: {
							font: 'monospace',
							placeholder: '$t:any_string_or_json',
						},
					},
				},
			},
			values
		),
});
