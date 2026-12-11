/**
 * Syncing with the user's other devices on the local network: Keel's `keel/sync`, with CashGuard's
 * format (`syncFormat`) and names. The names are literal: they're on the user's devices and on the
 * wire (the desktop app's Rust side has the same), so never change or derive them.
 */
import { createSync, type SyncReport } from 'keel/sync';
import { syncFormat, type ChangeSummary } from '../core';
import { keelSettings } from './keel-settings';
import { updates } from './updates.svelte';
import type { Workspace } from './workspace.svelte';

export const syncNames = {
	appName: 'CashGuard',
	codePrefix: 'CG1',
	channelLabel: 'cashguard',
	storageKey: 'cashguard-sync-v1',
	lockName: 'cashguard-sync',
	lastSyncedKey: 'cashguard-last-synced-v1',
} as const;

/** The sync for where the app runs (the desktop app's or a phone's/browser's) */
export function startSync(workspace: Workspace, report: (report: SyncReport<ChangeSummary>) => void) {
	return createSync({ workspace, format: syncFormat, names: syncNames, report, settings: keelSettings.forSync(updates) });
}

export type CashGuardSync = ReturnType<typeof startSync>;
