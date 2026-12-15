import { afterEach, expect, test, vi } from 'vitest';

vi.mock('../../services/notifications.js', () => {
	const NotificationsService = vi.fn();
	NotificationsService.prototype.createMany = vi.fn();
	return { NotificationsService };
});

vi.mock('../../utils/get-accountability-for-role.js', () => ({
	getAccountabilityForRole: vi.fn((role: string | null, _context) => Promise.resolve(role)),
}));

import { NotificationsService } from '../../services/notifications.js';
import config from './index.js';

const testId = '00000000-0000-0000-0000-000000000000';

const testAccountability = { user: testId, role: testId };

const testRecipient = [testId];

const getSchema = vi.fn().mockResolvedValue({});

afterEach(() => {
	vi.clearAllMocks();
});

test.each([
	{ permissions: undefined, expected: testAccountability },
	{ permissions: '$trigger', expected: testAccountability },
	{ permissions: '$full', expected: null },
	{ permissions: '$public', expected: null },
	{ permissions: 'test', expected: 'test' },
])('accountability for permissions "$permissions" should be $expected', async ({ permissions, expected }) => {
	await config.handler({ permissions } as any, { accountability: testAccountability, getSchema } as any);

	expect(vi.mocked(NotificationsService)).toHaveBeenCalledWith(expect.objectContaining({ accountability: expected }));
});

test.each([
	{ message: null, expected: null },
	{ message: 123, expected: '123' },
	{ message: { test: 'test' }, expected: '{"test":"test"}' },
])('message $message should be sent as string $expected', async ({ message, expected }) => {
	await config.handler(
		{ recipient: testRecipient, message } as any,
		{ accountability: testAccountability, getSchema } as any
	);

	expect(vi.mocked(NotificationsService).prototype.createMany).toHaveBeenCalledWith(
		expect.arrayContaining([expect.objectContaining({ message: expected })])
	);
});

async function sentRows(options: Record<string, unknown>): Promise<Record<string, unknown>[]> {
	await config.handler(
		{ recipient: testRecipient, subject: 'Review', ...options } as any,
		{ accountability: testAccountability, getSchema } as any
	);

	return vi.mocked(NotificationsService).prototype.createMany.mock.calls[0]![0] as Record<string, unknown>[];
}

test('omits collection and item when no target is set', async () => {
	const [row] = await sentRows({ message: 'Body' });

	expect(Object.keys(row!).sort()).toEqual(['message', 'recipient', 'sender', 'subject']);
});

test.each([
	['undefined', undefined],
	['null', null],
	['an empty string', ''],
])('leaves out a collection and item that are %s', async (_label, value) => {
	const [row] = await sentRows({ collection: value, item: value });

	expect(row).not.toHaveProperty('collection');
	expect(row).not.toHaveProperty('item');
});

test.each([
	['a-b', 'a-b', 'a-b'],
	['the number 0', 0, '0'],
	['the number 7', 7, '7'],
	['the string 0', '0', '0'],
])('sends item %s as a string with its collection', async (_label, item, expected) => {
	const [row] = await sentRows({ collection: 'articles', item });

	expect(row).toMatchObject({ collection: 'articles', item: expected });
});

test('sends a target without a message', async () => {
	const [row] = await sentRows({ collection: 'articles', item: 3 });

	expect(row).toMatchObject({ subject: 'Review', message: null, collection: 'articles', item: '3' });
});

test('sends a collection without an item, and an item without a collection', async () => {
	const [collectionOnly] = await sentRows({ collection: 'settings' });
	vi.clearAllMocks();
	const [itemOnly] = await sentRows({ item: '/settings/flows' });

	expect(collectionOnly).toMatchObject({ collection: 'settings' });
	expect(collectionOnly).not.toHaveProperty('item');
	expect(itemOnly).toMatchObject({ item: '/settings/flows' });
	expect(itemOnly).not.toHaveProperty('collection');
});

test('sends the same target to every recipient', async () => {
	const second = '11111111-1111-1111-1111-111111111111';

	await config.handler(
		{ recipient: [testId, second], subject: 'Review', collection: 'articles', item: 5 } as any,
		{ accountability: testAccountability, getSchema } as any
	);

	const rows = vi.mocked(NotificationsService).prototype.createMany.mock.calls[0]![0] as Record<string, unknown>[];

	expect(rows.map((row) => [row['recipient'], row['collection'], row['item']])).toEqual([
		[testId, 'articles', '5'],
		[second, 'articles', '5'],
	]);
});
