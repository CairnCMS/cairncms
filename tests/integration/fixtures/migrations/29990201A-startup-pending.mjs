export async function up(database) {
	await database.schema.createTable('integration_pending_migration', (table) => table.integer('id').primary());
	await database('integration_pending_migration').insert({ id: 1 });
}

export async function down(database) {
	await database.schema.dropTable('integration_pending_migration');
}
