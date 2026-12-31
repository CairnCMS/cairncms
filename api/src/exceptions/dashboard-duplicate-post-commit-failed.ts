import { BaseException } from '@cairncms/exceptions';

export const DASHBOARD_DUPLICATE_POST_COMMIT_PHASES = ['cache', 'actions', 'cache_and_actions', 'read'] as const;

export type DashboardDuplicatePostCommitPhase = (typeof DASHBOARD_DUPLICATE_POST_COMMIT_PHASES)[number];

const MESSAGES: Record<DashboardDuplicatePostCommitPhase, string> = {
	cache:
		'The dashboard was copied, but cache invalidation failed afterward. Clear the cache with POST /utils/cache/clear to recover. Do not retry the copy.',
	actions:
		'The dashboard was copied, but delivering post-commit events failed afterward. Some hooks or flows bound to these events may not have run. Do not retry the copy.',
	cache_and_actions:
		'The dashboard was copied, but post-commit steps failed afterward. Clear the cache with POST /utils/cache/clear to recover, and note that some hooks or flows bound to post-commit events may not have run. Do not retry the copy.',
	read: 'The dashboard was copied, but reading the copy for the response failed afterward. Refresh the dashboard list to find it. Do not retry the copy.',
};

type Extensions = {
	committed: true;
	phase: DashboardDuplicatePostCommitPhase;
};

export class DashboardDuplicatePostCommitFailedException extends BaseException<Extensions> {
	constructor(phase: DashboardDuplicatePostCommitPhase) {
		super(MESSAGES[phase], 500, 'DASHBOARD_DUPLICATE_POST_COMMIT_FAILED', {
			committed: true,
			phase,
		});
	}
}
