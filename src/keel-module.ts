/**
 * CashGuard's data format, merge, stored keys and sync names as one module (Keel's `keel/module`):
 * the app builds its Workspace and sync from it, and the build emits it as `keel-module.js`, which
 * the desktop app writes into its data folder so Keel's desktop app can sync CashGuard's data while
 * CashGuard is closed. Plain TypeScript: only the core and `keel/sync/core` (no Svelte, DOM or Tauri).
 *
 * The keys and names are on the users' devices and on the wire: never change them
 * (`tests/e2e/stored-data.spec.ts` seeds them literally).
 */
import { defineKeelModule } from 'keel/module';
import { hashText } from 'keel/sync/core';
import { EMPTY_DATA, parseCashGuard, planImport, serializeCashGuard, syncFormat, type CashGuardData, type ChangeSummary, type ImportPlan } from './core';

/** What a sync round brought in, e.g. "Transactions: 3 added, 1 changed." ("" for nothing) */
export function describeChanges(changes: ChangeSummary): string {
	const kinds = [
		['transactions', 'Transactions'],
		['categories', 'Categories'],
		['accounts', 'Accounts'],
		['recurring', 'Recurring transactions'],
	] as const;
	return kinds
		.flatMap(([kind, label]) => {
			const c = changes[kind];
			const counts = [c.added && `${c.added} added`, c.changed && `${c.changed} changed`, c.deleted && `${c.deleted} removed`].filter(Boolean);
			return counts.length ? [`${label}: ${counts.join(', ')}.`] : [];
		})
		.join(' ');
}

export default defineKeelModule<CashGuardData, ImportPlan, ChangeSummary>({
	keelModule: 1,
	workspace: {
		format: {
			empty: EMPTY_DATA,
			parse: parseCashGuard,
			serialize: serializeCashGuard,
			planImport,
			isNewer: (errors) => errors[0]?.path === 'Version' && errors[0].message.includes('newer version'),
			isEmpty: (d) => d.transactions.length + d.categories.length + d.accounts.length + d.recurring.length === 0,
		},
		storage: { layout: 'single', key: 'cashguard-workspace-v2' },
		basePrefix: 'cashguard-base-v1:',
		channel: 'cashguard-workspace',
		hash: hashText,
		defaultFileName: 'cashguard.json',
	},
	files: { fileTypeName: 'CashGuard file', backupFileName: 'cashguard-backup.json' },
	sync: {
		format: syncFormat,
		names: {
			appName: 'CashGuard',
			codePrefix: 'CG1',
			channelLabel: 'cashguard',
			storageKey: 'cashguard-sync-v1',
			lockName: 'cashguard-sync',
			lastSyncedKey: 'cashguard-last-synced-v1',
		},
	},
	describe: describeChanges,
});
