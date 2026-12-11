/**
 * The settings that are Keel's rather than CashGuard's: the Updates choice and (desktop) the backup
 * file. Keel's desktop app shows and changes them for every app (desktop: `keel-settings.json` in
 * the data folder, changed while the app is closed; a phone's Updates choice over sync). CashGuard's
 * own settings keep `updates` and `backupPath` as the mirror and the upgrade path.
 *
 * `keelSettings.load()` must be done before `workspace.start()` and `updates.start()`.
 */
import { KeelSettings } from 'keel/settings';
import { settings } from './settings.svelte';

export const keelSettings = new KeelSettings({
	own: {
		get: () => ({ updates: settings.updates, backupPath: settings.backupPath }),
		set: (v) => {
			settings.updates = v.updates;
			settings.backupPath = v.backupPath;
		},
	},
});
