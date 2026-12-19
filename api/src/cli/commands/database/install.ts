import installSeeds from '../../../database/seeds/run.js';
import getDatabase from '../../../database/index.js';
import logger from '../../../logger.js';

export default async function start(): Promise<void> {
	const database = getDatabase();

	try {
		await installSeeds(database);
		await database.destroy();
		process.exit(0);
	} catch (err: any) {
		logger.error(err);
		await database.destroy();
		process.exit(1);
	}
}
