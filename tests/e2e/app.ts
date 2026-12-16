/** Helpers shared by the end-to-end tests. */
import { expect, test, type Locator, type Page } from '@playwright/test';

/** Waits until the data is loaded: only then do shortcuts and the file actions work */
export async function waitForApp(page: Page) {
	// (the views are only rendered once the data is loaded)
	await expect(page.getByRole('listbox', { name: 'Transactions' })).toBeAttached();
}

/**
 * Picks `path` in the file chooser that `open` brings up (the app's hidden file input). Automated
 * Firefox now and then never finishes a file picker (its `cancel` event doesn't arrive, though the
 * files are set) and then ignores the page's next `input.click()`: there, once the app did click
 * the input, the file is set on it directly. Anywhere else a missing chooser fails.
 */
export async function chooseFile(page: Page, open: () => Promise<void>, path: string) {
	const input = page.locator('input[type=file]');
	await input.evaluate((el) => {
		el.dataset['clicked'] = '';
		el.addEventListener('click', () => (el.dataset['clicked'] = 'yes'), { once: true });
	});
	const firefox = test.info().project.name === 'firefox';
	const chooser = page.waitForEvent('filechooser', firefox ? { timeout: 10_000 } : {}).catch(() => null);
	await open();
	const opened = await chooser;
	if (opened) return opened.setFiles(path);
	expect(firefox, 'no file chooser opened').toBe(true);
	await expect(input, 'the app opened no file chooser').toHaveAttribute('data-clicked', 'yes');
	await input.setInputFiles(path);
}

export type SettingsPane = 'Appearance' | 'Sync' | 'Data' | 'App';

/** Opens the settings, and in them a section's pane (Settings is a menu of them) */
export async function openSettings(page: Page, section?: SettingsPane) {
	await page.getByRole('button', { name: 'Settings' }).click();
	const dialog = page.getByRole('dialog', { name: 'Settings' });
	await expect(dialog).toBeVisible();
	if (section) await dialog.getByRole('button', { name: section, exact: true }).click();
	return dialog;
}

/** In the open settings, goes back to their menu and opens another section */
export async function switchSettings(dialog: Locator, section: SettingsPane) {
	await dialog.getByRole('button', { name: 'Settings', exact: true }).click();
	await dialog.getByRole('button', { name: section, exact: true }).click();
}

/** Clicks one of the file actions, which are in the settings (the dialog closes) */
export async function fileAction(page: Page, name: 'Import' | 'Export') {
	const dialog = await openSettings(page, 'Data');
	await dialog.getByRole('button', { name, exact: true }).click();
}

/** The file name Export suggests (the last file imported or exported). Not on touch screens: mobile WebKit has no downloads */
export async function exportedName(page: Page): Promise<string> {
	const download = page.waitForEvent('download');
	await fileAction(page, 'Export');
	return (await download).suggestedFilename();
}

/** The banner after an import ("Imported." with Undo import) */
export const importBanner = (page: Page) => page.locator('.notices .notice').filter({ hasText: 'Imported.' });

/** Undoes the import with the banner's button */
export async function undoImport(page: Page) {
	await importBanner(page).getByRole('button', { name: 'Undo import' }).click();
}

/**
 * Deletes the shown profile, the only one, in Settings → Data (Keel's profiles: it's deleted on every
 * device it syncs with and an empty one starts; Clear data is only for data that can't be read)
 */
export async function deleteOnlyProfile(page: Page) {
	const settings = await openSettings(page, 'Data');
	await settings.getByRole('button', { name: 'Delete…' }).click();
	const confirm = page.getByRole('dialog', { name: /^Delete / });
	await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(confirm).toBeHidden();
	return settings;
}

/** The app without a profile (a new install, or every profile deleted): it asks for one instead of its views */
export async function expectNoProfile(page: Page) {
	await expect(page.getByRole('region', { name: 'New profile' })).toBeVisible();
}
