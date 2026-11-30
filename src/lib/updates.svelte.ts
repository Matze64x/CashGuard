/**
 * Updates of the installed web app (Keel's `updates` module): with automatic updates a new version
 * installs in the background and takes over when the app goes to the background; otherwise only
 * after "Update". The setting is per device (`settings.updates`).
 */
import { Updates } from 'keel/updates';
import { settings } from './settings.svelte';
import { POLICY_KEY } from './update-key';

export { APP_VERSION } from 'keel/updates';

export const updates = new Updates({
	policyKey: POLICY_KEY,
	isAutomatic: () => settings.updates === 'auto',
	setAutomatic: (auto) => (settings.updates = auto ? 'auto' : 'ask'),
});
