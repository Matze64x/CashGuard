/**
 * Syncing with the user's other devices on the local network: Keel's `keel/sync`, with CashGuard's
 * format and names from `keel-module.ts` (literal: on the user's devices and on the wire; the
 * desktop app's Rust side has the same).
 */
import { createSync, type SyncReport } from 'keel/sync';
import type { ChangeSummary } from '../core';
import keelModule from '../keel-module';
import { keelSettings } from './keel-settings';
import { updates } from './updates.svelte';
import type { Workspace } from './workspace.svelte';

export const syncNames = keelModule.sync.names;

/** The sync for where the app runs (the desktop app's or a phone's/browser's) */
export function startSync(workspace: Workspace, report: (report: SyncReport<ChangeSummary>) => void) {
	return createSync({ workspace, format: keelModule.sync.format, names: syncNames, report, settings: keelSettings.forSync(updates) });
}

export type CashGuardSync = ReturnType<typeof startSync>;
