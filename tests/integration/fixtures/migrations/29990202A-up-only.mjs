export async function up(database) {
	await database.schema.createTable('integration_up_only_migration', (table) => table.integer('id').primary());
}
