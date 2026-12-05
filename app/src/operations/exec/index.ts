import { defineOperationApp } from '@cairncms/utils';
import { fieldsFromMetadata } from '@/operations/fields-from-metadata';

export default defineOperationApp({
	id: 'exec',
	icon: 'code',
	name: '$t:operations.exec.name',
	description: '$t:operations.exec.description',
	overview: () => [],
	options: () =>
		fieldsFromMetadata('exec', {
			code: {
				name: '$t:code',
				meta: {
					width: 'full',
					interface: 'input-code',
					options: {
						language: 'javascript',
					},
				},
				editorDefault: `module.exports = async function(data) {
	// Transform data here. The script runs in an isolated sandbox without require().
	return {};
}`,
			},
		}),
});
