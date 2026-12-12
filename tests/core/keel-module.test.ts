import { checkKeelModule } from 'keel/module';
import { describe, expect, it } from 'vitest';
import { EMPTY_DATA, summarizeChanges } from '../../src/core';
import keelModule, { describeChanges } from '../../src/keel-module';

describe('keel-module', () => {
	it('is a complete Keel module', () => {
		expect(checkKeelModule(keelModule)).toBe(keelModule);
	});

	it('has the keys and names that are on the users’ devices and on the wire', () => {
		expect(keelModule.workspace).toMatchObject({ storage: { layout: 'single', key: 'cashguard-workspace-v2' }, basePrefix: 'cashguard-base-v1:', channel: 'cashguard-workspace', defaultFileName: 'cashguard.json' });
		expect(keelModule.files).toEqual({ fileTypeName: 'CashGuard file', backupFileName: 'cashguard-backup.json' });
		expect(keelModule.sync.names).toEqual({
			appName: 'CashGuard',
			codePrefix: 'CG1',
			channelLabel: 'cashguard',
			storageKey: 'cashguard-sync-v1',
			lockName: 'cashguard-sync',
			lastSyncedKey: 'cashguard-last-synced-v1',
		});
	});

	it('describes what a round brought in', () => {
		const none = summarizeChanges(EMPTY_DATA, EMPTY_DATA);
		expect(describeChanges(none)).toBe('');
		expect(keelModule.describe?.({ ...none, transactions: { added: 3, changed: 1, deleted: 0 }, accounts: { added: 0, changed: 0, deleted: 2 } })).toBe('Transactions: 3 added, 1 changed. Accounts: 2 removed.');
	});
});
