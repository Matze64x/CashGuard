/**
 * The app's data: the working copy plus its sync state, persisted in the browser storage (also in
 * the desktop app, whose window is a browser engine). Keel's `keel/workspace` does the work (saving
 * before showing, undo/redo, import/export, the desktop backup file, clearing, other tabs, the
 * peers' bases); `keel-module.ts` has CashGuard's format, storage keys and names.
 *
 * The storage keys, the base prefix and the channel are on the users' devices: never change them.
 */
import { Workspace as KeelWorkspace, type ImportCandidate as KeelImportCandidate } from 'keel/workspace';
import { nowUtcSeconds, type CashGuardData, type ImportPlan, type UtcSeconds } from '../core';
import keelModule from '../keel-module';
import { files } from './desktop';
import { keelSettings } from './keel-settings';

export type ImportCandidate = KeelImportCandidate<CashGuardData, ImportPlan>;

export class Workspace extends KeelWorkspace<CashGuardData, ImportPlan, UtcSeconds> {
	constructor() {
		super({
			...keelModule.workspace,
			now: nowUtcSeconds,
			files,
			backupPath: keelSettings.backupPathSetting,
		});
	}
}
