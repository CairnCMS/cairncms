import run from '../../../database/migrations/run.js';
import getDatabase from '../../../database/index.js';
import logger from '../../../logger.js';

export default async function migrate(direction: 'latest' | 'up' | 'down'): Promise<void> {
	const database = getDatabase();

	try {
		logger.info('Running migrations...');

		await run(database, direction);

		if (direction === 'down') {
			logger.info('Downgrade successful');
		} else {
			logger.info('Database up to date');
		}

		await database.destroy();
		process.exit();
	} catch (err: any) {
		logger.error(err);
		await database.destroy();
		process.exit(1);
	}
}
