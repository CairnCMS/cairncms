import type { BundleExtension } from '@cairncms/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));

vi.mock('../logger.js', () => ({ default: log }));

import {
	logExtensionStatus,
	recordBundleOutcomes,
	reservedOperationReason,
	type DiagnosticsView,
	type ExtensionDiagnostic,
} from './diagnostics.js';

const reserved = reservedOperationReason('log');

function view(): DiagnosticsView {
	return { diagnostics: [], capabilitiesOf: () => undefined, settingsStatusOf: () => undefined };
}

function bundle(entries: BundleExtension['entries']): BundleExtension {
	return {
		path: '/extensions/audit-bundle',
		name: 'audit-bundle',
		type: 'bundle',
		entrypoint: { app: 'app.js', api: 'api.js' },
		entries,
		local: true,
	};
}

describe('logExtensionStatus', () => {
	beforeEach(() => {
		log.info.mockClear();
		log.warn.mockClear();
	});

	it('names a partial bundle without calling it confined', () => {
		const diagnostics: ExtensionDiagnostic[] = [
			{
				name: 'audit-bundle',
				type: 'bundle',
				local: true,
				status: 'partial',
				entries: [
					{ name: 'audit-hook', type: 'hook', status: 'loaded' },
					{ name: 'audit-log', type: 'operation', status: 'failed', reason: reserved },
				],
			},
		];

		logExtensionStatus(diagnostics);

		expect(log.warn).toHaveBeenCalledWith(
			'Partially loaded bundles: audit-bundle [operation:audit-log (OPERATION_RESERVED)]'
		);
	});

	it('lists the entry reasons of a failed bundle that has no reason of its own', () => {
		const diagnostics: ExtensionDiagnostic[] = [
			{
				name: 'audit-bundle',
				type: 'bundle',
				local: true,
				status: 'failed',
				entries: [
					{ name: 'audit-panel', type: 'interface' },
					{ name: 'audit-log', type: 'operation', status: 'failed', reason: reserved },
				],
			},
			{
				name: 'broken-endpoint',
				type: 'endpoint',
				local: true,
				status: 'failed',
				reason: { code: 'ENTRYPOINT_NOT_FOUND', detail: 'missing' },
			},
		];

		logExtensionStatus(diagnostics);

		expect(log.warn).toHaveBeenCalledWith(
			'Failed to load extensions: audit-bundle [operation:audit-log (OPERATION_RESERVED)], broken-endpoint (ENTRYPOINT_NOT_FOUND)'
		);
	});

	it('cannot be made to print extra lines by an extension or entry name', () => {
		const diagnostics: ExtensionDiagnostic[] = [
			{
				name: 'audit\nbundle',
				type: 'bundle',
				local: true,
				status: 'partial',
				entries: [
					{ name: 'audit-hook', type: 'hook', status: 'loaded' },
					{ name: 'audit\r\nlog', type: 'operation', status: 'failed', reason: reserved },
				],
			},
			{ name: 'audit\ntool', type: 'hook', local: true, status: 'loaded' },
		];

		logExtensionStatus(diagnostics);

		expect(log.warn).toHaveBeenCalledWith(
			'Partially loaded bundles: audit?bundle [operation:audit??log (OPERATION_RESERVED)]'
		);

		expect(log.info).toHaveBeenCalledWith('Loaded extensions: audit?tool');
	});
});

describe('recordBundleOutcomes', () => {
	const loaded = (type: string, name: string) => ({ name, type, status: 'loaded' as const });
	const refused = (name: string) => ({ name, type: 'operation', status: 'failed' as const, reason: reserved });

	it('decides the bundle status from its server entries and leaves app entries without a status', () => {
		const target = view();

		recordBundleOutcomes(
			target,
			bundle([
				{ type: 'interface', name: 'audit-panel' },
				{ type: 'endpoint', name: 'audit-endpoint' },
				{ type: 'operation', name: 'audit-log' },
			]),
			[loaded('endpoint', 'audit-endpoint'), refused('audit-log')]
		);

		expect(target.diagnostics[0]).toMatchObject({
			status: 'partial',
			entries: [
				{ name: 'audit-panel', type: 'interface' },
				{ name: 'audit-endpoint', type: 'endpoint', status: 'loaded' },
				{ name: 'audit-log', type: 'operation', status: 'failed', reason: reserved },
			],
		});

		expect(target.diagnostics[0]!.entries![0]).not.toHaveProperty('status');
	});

	it('keeps both outcomes of two registrations under one entry name', () => {
		const target = view();

		recordBundleOutcomes(target, bundle([{ type: 'operation', name: 'report' }]), [
			loaded('operation', 'report'),
			refused('report'),
		]);

		expect(target.diagnostics[0]).toMatchObject({
			status: 'partial',
			entries: [loaded('operation', 'report'), refused('report')],
		});
	});

	it('never reports a manifest entry the artifact did not register', () => {
		const target = view();

		recordBundleOutcomes(
			target,
			bundle([
				{ type: 'endpoint', name: 'stale-endpoint' },
				{ type: 'operation', name: 'audit-log' },
			]),
			[refused('audit-log')]
		);

		expect(target.diagnostics[0]).toMatchObject({
			status: 'failed',
			entries: [{ name: 'stale-endpoint', type: 'endpoint' }, refused('audit-log')],
		});

		expect(target.diagnostics[0]!.entries![0]).not.toHaveProperty('status');
	});

	it('still lists an outcome that the manifest does not name', () => {
		const target = view();

		recordBundleOutcomes(target, bundle([{ type: 'interface', name: 'audit-panel' }]), [refused('log')]);

		expect(target.diagnostics[0]).toMatchObject({
			status: 'failed',
			entries: [{ name: 'audit-panel', type: 'interface' }, refused('log')],
		});
	});
});
