/**
 * The app's data: the working copy plus its sync state, persisted in the browser storage (also in
 * the desktop app, whose window is a browser engine). Keel's `keel/workspace` does the work (saving
 * before showing, undo/redo, import/export, the desktop backup file, clearing, other tabs, the
 * peers' bases); this sets CashGuard's format, storage keys and names.
 *
 * The storage keys, the base prefix and the channel are on the users' devices: never change them.
 */
import { hashText } from 'keel/sync';
import { Workspace as KeelWorkspace, type ImportCandidate as KeelImportCandidate } from 'keel/workspace';
import {
	EMPTY_DATA,
	nowUtcSeconds,
	parseCashGuard,
	planImport,
	serializeCashGuard,
	type CashGuardData,
	type ImportPlan,
	type UtcSeconds,
} from '../core';
import { files } from './desktop';
import { settings } from './settings.svelte';

export type ImportCandidate = KeelImportCandidate<CashGuardData, ImportPlan>;

export class Workspace extends KeelWorkspace<CashGuardData, ImportPlan, UtcSeconds> {
	constructor() {
		super({
			storage: { layout: 'single', key: 'cashguard-workspace-v2' },
			basePrefix: 'cashguard-base-v1:',
			channel: 'cashguard-workspace',
			hash: hashText,
			now: nowUtcSeconds,
			defaultFileName: 'cashguard.json',
			files,
			format: {
				empty: EMPTY_DATA,
				parse: parseCashGuard,
				serialize: serializeCashGuard,
				planImport,
				isNewer: (errors) => errors[0]?.path === 'Version' && errors[0].message.includes('newer version'),
				isEmpty: (d) => d.transactions.length + d.categories.length + d.accounts.length + d.recurring.length === 0,
			},
			backupPath: { get: () => settings.backupPath, set: (p) => (settings.backupPath = p) },
		});
	}
}
