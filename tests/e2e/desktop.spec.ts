/**
 * The desktop app's files (import, export, the backup file), run in a normal browser against a
 * fake Tauri backend: an in-memory "disk" (kept in sessionStorage, so it survives reloads like a
 * real disk), file dialogs that return a configured path, and a window whose closing the test
 * requests like the user would. Matches @tauri-apps/api 2.x's IPC (invoke, transformCallback,
 * plugin:event|listen, plugin:dialog|open/save/message, plugin:path|resolve_directory/join,
 * plugin:window|destroy), Keel's updater commands (updater_status, _check, _download,
 * _install_on_exit, _install, _open_page), Keel's settings file (keel_settings_read, _write) and
 * the crate's file store for the data (workspace_open, _read, _commit; off unless `fileStore`).
 */
import { expect, test, type Page } from '@playwright/test';
import { makeProfile } from 'keel/test/playwright';
import { expectNoProfile, fileAction, importBanner, openSettings, switchSettings } from './app';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FIXTURE = readFileSync(fileURLToPath(new URL('../fixtures/edge-cases.json', import.meta.url)), 'utf8');
const FILE = '/home/user/Sync/cashguard.json';
const BACKUP = '/home/user/Backups/cashguard-backup.json';
/** The file a profile with a data set backs up to: the setting plus the start of the data set's id */
const SHOWN_BACKUP = /\/home\/user\/Backups\/cashguard-backup( \([0-9a-f]{12}\))?\.json/;
const BACKUP_FILE = /^\/home\/user\/Backups\/cashguard-backup \([0-9a-f]{12}\)\.json$/;

interface Fake {
	disk: Record<string, string>;
	writes: string[];
	dialogPath: string | null;
	failWrites: boolean;
	destroyed: boolean;
	/** The answer to the next "replace?" question */
	replace: boolean;
	asked: string[];
	/** The paths the save dialogs suggested */
	suggested: string[];
	/** The copy's kind for the updater ("installed", "portable", …); null: built without it */
	updateMode: string | null;
	/** What the release's latest.json announces */
	update: { version: string; display: string | null; notes: null; date: null; page: null } | null;
	/** Updater commands and file writes, in order */
	log: string[];
	/** keel-settings.json in the data folder (null: none yet) */
	keelSettings: string | null;
	/** keel_settings_read/_write reject (as a fake that doesn't know them) */
	keelSettingsFail: boolean;
	/** The crate's file store (keys → JSON text; null: none yet); off: no store commands (IndexedDB) */
	fileStore: boolean;
	store: Record<string, string> | null;
	revisions: Record<string, number>;
	fire(event: string): void;
	save(): void;
}

async function installFakeTauri(page: Page) {
	await page.addInitScript(
		({ file, content }) => {
			const stored = sessionStorage.getItem('fake');
			const callbacks: Record<number, (payload: unknown) => void> = {};
			const listeners = new Map<number, string>();
			let nextId = 1;
			const fake = {
				disk: { [file]: content } as Record<string, string>,
				writes: [] as string[],
				dialogPath: file as string | null,
				failWrites: false,
				destroyed: false,
				replace: true,
				asked: [] as string[],
				suggested: [] as string[],
				updateMode: null as string | null,
				update: null as unknown,
				log: [] as string[],
				keelSettings: null as string | null,
				keelSettingsFail: false,
				fileStore: false,
				store: null as Record<string, string> | null,
				revisions: {} as Record<string, number>,
				...(stored ? JSON.parse(stored) : {}),
				fire: (event: string) => listeners.forEach((name, id) => name === event && callbacks[id]?.({ event, id, payload: null })),
				save: () => sessionStorage.setItem('fake', JSON.stringify(fake)),
			};
			const commands: Record<string, (args: Record<string, unknown>) => unknown> = {
				'plugin:dialog|open': () => fake.dialogPath,
				'plugin:dialog|save': ({ options }) => {
					fake.suggested.push((options as { defaultPath: string }).defaultPath);
					fake.save();
					return fake.dialogPath;
				},
				// (any directory: the documents folder)
				'plugin:path|resolve_directory': () => '/home/user/Documents',
				'plugin:path|join': ({ paths }) => (paths as string[]).join('/'),
				// `ask` (Yes/No buttons)
				'plugin:dialog|message': ({ message }) => {
					fake.asked.push(message as string);
					fake.save();
					return fake.replace ? 'Yes' : 'No';
				},
				file_exists: ({ path }) => fake.disk[path as string] !== undefined,
				read_file: ({ path }) => {
					const text = fake.disk[path as string];
					if (text === undefined) throw `Can't read ${path}: No such file or directory`;
					return text;
				},
				write_file: ({ path, contents }) => {
					if (fake.failWrites) throw `Can't write ${path}: No space left on device`;
					fake.disk[path as string] = contents as string;
					fake.writes.push(path as string);
					fake.log.push(`write ${path}`);
					fake.save();
				},
				data_location: () => ['/home/me/CashGuard-data', true],
				// (the crate's desktop::store, as in Keel's workspace-desktop.spec.ts: ops in order, the revision check)
				workspace_open: () => {
					if (!fake.fileStore) throw 'unknown command workspace_open';
					return { fresh: fake.store === null };
				},
				workspace_read: ({ keys, prefixes }) => {
					const s = fake.store ?? {};
					return {
						values: Object.fromEntries((keys as string[]).filter((k) => k in s).map((k) => [k, s[k]])),
						ranges: Object.fromEntries((prefixes as string[]).map((p) => [p, Object.entries(s).filter(([k]) => k.startsWith(p))])),
					};
				},
				workspace_commit: ({ check, ops }) => {
					const s = { ...(fake.store ?? {}) };
					const r = { ...fake.revisions };
					const { key, revision } = check as { key: string; revision: number };
					if ((r[key] ?? 0) !== revision) throw 'keel:stale';
					for (const op of ops as ({ put: string; value: string; revision?: number } | { delete: string } | { deletePrefix: string })[]) {
						if ('put' in op) {
							s[op.put] = op.value;
							if (op.revision === undefined) delete r[op.put];
							else r[op.put] = op.revision;
						} else if ('delete' in op) {
							delete s[op.delete];
							delete r[op.delete];
						} else for (const k of Object.keys(s)) if (k.startsWith(op.deletePrefix)) (delete s[k], delete r[k]);
					}
					fake.store = s;
					fake.revisions = r;
					fake.save();
					return null;
				},
				keel_settings_read: () => {
					if (fake.keelSettingsFail) throw 'unknown command keel_settings_read';
					return fake.keelSettings;
				},
				keel_settings_write: ({ text }) => {
					if (fake.keelSettingsFail) throw 'unknown command keel_settings_write';
					fake.keelSettings = text as string;
					fake.save();
				},
				updater_status: () => {
					if (!fake.updateMode) throw 'unknown command updater_status';
					return { mode: fake.updateMode, version: '2026.1130.7', problem: null };
				},
				...Object.fromEntries(
					['updater_check', 'updater_download', 'updater_install_on_exit', 'updater_install', 'updater_open_page'].map((name) => [
						name,
						() => {
							fake.log.push(name);
							fake.save();
							return name === 'updater_check' ? fake.update : null;
						},
					]),
				),
				'plugin:event|listen': ({ event, handler }) => (listeners.set(handler as number, event as string), handler),
				'plugin:event|unlisten': ({ eventId }) => void listeners.delete(eventId as number),
				'plugin:window|destroy': () => {
					fake.destroyed = true;
					fake.save();
				},
			};
			Object.assign(window, {
				fake,
				__TAURI_INTERNALS__: {
					metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
					invoke: async (cmd: string, args: Record<string, unknown>) => {
						const command = commands[cmd];
						if (!command) throw `unknown command ${cmd}`;
						return command(args);
					},
					transformCallback: (callback: (payload: unknown) => void) => {
						const id = nextId++;
						callbacks[id] = callback;
						return id;
					},
				},
				__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
			});
		},
		{ file: FILE, content: FIXTURE },
	);
}

/** Runs `change` on the fake (in the page) and saves it */
async function onFake(page: Page, change: string, arg: unknown = null) {
	await page.evaluate(
		({ change, arg }) => {
			const fake = (window as unknown as { fake: Fake }).fake;
			new Function('fake', 'arg', change)(fake, arg);
			fake.save();
		},
		{ change, arg },
	);
}
const fakeState = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as unknown as { fake: Fake }).fake)) as Fake);
const transactionsIn = async (page: Page, path: string) => {
	const text = (await fakeState(page)).disk[path];
	return text === undefined ? null : (JSON.parse(text) as { Transactions: unknown[] }).Transactions.length;
};
/** The profiles' backup files (path: transaction count) */
const backups = async (page: Page) => {
	const disk = (await fakeState(page)).disk;
	return Object.fromEntries(
		Object.keys(disk)
			.filter((path) => BACKUP_FILE.test(path))
			.map((path) => [path, (JSON.parse(disk[path]!) as { Transactions: unknown[] }).Transactions.length]),
	);
};
/** The transactions in the only profile's backup file (null: none written yet) */
const backedUp = async (page: Page) => {
	const counts = Object.values(await backups(page));
	expect(counts.length).toBeLessThanOrEqual(1);
	return counts[0] ?? null;
};

async function importFile(page: Page) {
	await fileAction(page, 'Import');
	const dialog = page.getByRole('dialog', { name: 'Import “cashguard.json”' });
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
}

async function chooseBackup(page: Page) {
	await onFake(page, 'fake.dialogPath = arg', BACKUP);
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Data', exact: true }).click();
	await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Choose…' }).click();
	await expect(page.getByRole('dialog', { name: 'Settings' })).toContainText(/cashguard-backup \([0-9a-f]{12}\)\.json/);
	await page.keyboard.press('Escape');
}

async function addTransaction(page: Page, description: string) {
	await page.keyboard.press('n');
	await page.keyboard.type(description);
	await page.getByRole('dialog').getByLabel('Amount', { exact: true }).fill('1');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('dialog')).toBeHidden();
}

test.beforeEach(async ({ page }) => {
	await installFakeTauri(page);
	await page.goto('/');
	await makeProfile(page);
});

test('import with a preview, and export where the user chooses', async ({ page }) => {
	await importFile(page);
	await expect(importBanner(page).getByRole('button', { name: 'Undo import' })).toBeVisible();

	await addTransaction(page, 'Bought on the desktop');
	await onFake(page, 'fake.dialogPath = arg', '/home/user/export');
	await fileAction(page, 'Export');
	await expect(page.getByRole('status')).toContainText('Exported.');
	// the extension is added
	expect(await transactionsIn(page, '/home/user/export.json')).toBe(47);
	await expect((await openSettings(page, 'Data')).getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
});

test('a canceled dialog changes nothing', async ({ page }) => {
	await onFake(page, 'fake.dialogPath = null');
	await fileAction(page, 'Import');
	await fileAction(page, 'Export');
	await expect(page.getByRole('dialog')).toBeHidden();
	expect((await fakeState(page)).writes).toEqual([]);
});

test('the backup file: written when chosen, after changes, and when the window closes', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	// written right away
	expect(await backedUp(page)).toBe(46);

	// a few seconds after a change
	await addTransaction(page, 'First');
	expect(await backedUp(page)).toBe(46);
	await expect.poll(() => backedUp(page), { timeout: 8000 }).toBe(47);

	// closing writes a pending backup at once, then closes the window
	await addTransaction(page, 'Second');
	await page.evaluate(() => (window as unknown as { fake: Fake }).fake.fire('tauri://close-requested'));
	await expect.poll(async () => (await fakeState(page)).destroyed).toBe(true);
	expect(await backedUp(page)).toBe(48);
	// the original file was only read
	expect((await fakeState(page)).writes.filter((p) => p === FILE)).toEqual([]);
});

test('a new backup file is suggested in the documents folder; a chosen one where it is', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	await page.getByRole('button', { name: 'Settings' }).click();
	await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Data', exact: true }).click();
	await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Change…' }).click();
	await expect.poll(async () => (await fakeState(page)).suggested.length).toBe(2);
	expect((await fakeState(page)).suggested).toEqual(['/home/user/Documents/cashguard-backup.json', BACKUP]);
});

test('a failing backup shows, and the next change tries again', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	await onFake(page, 'fake.failWrites = true');
	await addTransaction(page, 'Not backed up yet');
	await expect(page.getByRole('alert')).toContainText("The backup file couldn't be written: Can't write", { timeout: 8000 });

	// it stays until dismissed or fixed
	await page.waitForTimeout(6500);
	await expect(page.getByRole('alert')).toBeVisible();
	await page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click();
	await expect(page.getByRole('alert')).toBeHidden();
	await addTransaction(page, 'Still not backed up');
	await expect(page.getByRole('alert')).toBeVisible({ timeout: 8000 });

	await onFake(page, 'fake.failWrites = false');
	await addTransaction(page, 'Backed up again');
	await expect(page.getByRole('alert')).toBeHidden({ timeout: 8000 });
	expect(await backedUp(page)).toBe(49);
});

test('changes made before restarting are backed up after the restart', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	await onFake(page, 'fake.failWrites = true');
	await addTransaction(page, 'Typed, then the app was gone');
	await onFake(page, 'fake.failWrites = false');
	await page.reload();
	await expect.poll(() => backedUp(page), { timeout: 8000 }).toBe(47);
});

test('deleting the only profile leaves the backup file as it was', async ({ page }) => {
	// (waits on purpose: the backup is written seconds after a change)
	test.slow();
	await importFile(page);
	await chooseBackup(page);
	expect(await backedUp(page)).toBe(46);
	const settings = await openSettings(page, 'Data');
	await settings.getByRole('button', { name: 'Delete…' }).click();
	const confirm = page.getByRole('dialog', { name: /^Delete / });
	await expect(confirm).toContainText('Its backup file stays');
	await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
	await page.keyboard.press('Escape');
	await expectNoProfile(page);
	// not even after a while, on closing, or after a restart
	await page.waitForTimeout(3500);
	await page.reload();
	await expectNoProfile(page);
	await page.waitForTimeout(3500);
	const before = await backups(page);
	expect(Object.values(before)).toEqual([46]);
	// the next change (in a new profile) is backed up as usual, into that profile's file
	await makeProfile(page);
	await addTransaction(page, 'Starting over');
	await expect.poll(async () => Object.values(await backups(page)).sort()).toEqual([1, 46]);
	expect(await backups(page)).toMatchObject(before);
});

test('the backup can be turned off', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	await page.getByRole('button', { name: 'Settings' }).click();
	const settings = page.getByRole('dialog', { name: 'Settings' });
	await settings.getByRole('button', { name: 'Data', exact: true }).click();
	await settings.getByRole('button', { name: 'Turn off' }).click();
	await expect(settings.getByRole('button', { name: 'Choose…' })).toBeVisible();
	await page.keyboard.press('Escape');
	const writes = (await fakeState(page)).writes.length;
	await addTransaction(page, 'Not backed up');
	await page.waitForTimeout(3500);
	expect((await fakeState(page)).writes.length).toBe(writes);
});

test('the settings say where the app keeps its data', async ({ page }) => {
	await openSettings(page, 'Data');
	await expect(page.getByRole('dialog')).toContainText('Data folder (portable)');
	await expect(page.getByRole('dialog')).toContainText('/home/me/CashGuard-data');
});

test('a backup is no export: importing the exported file later keeps the changes made since', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	await addTransaction(page, 'Exported to the phone');
	await onFake(page, 'fake.dialogPath = arg', '/home/user/Sync/phone.json');
	await fileAction(page, 'Export');
	await expect(page.getByRole('status')).toContainText('Exported.');

	await addTransaction(page, 'Only on the desktop');
	await expect.poll(() => backedUp(page), { timeout: 8000 }).toBe(48);
	// the phone's file comes back unchanged
	await fileAction(page, 'Import');
	const dialog = page.getByRole('dialog', { name: 'Import “phone.json”' });
	await expect(dialog).toContainText('Nothing new');
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('48 transactions')).toBeVisible();
});

test('a profile’s backup file goes back into that profile, or brings it back by name once it’s deleted', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	const [file] = Object.keys(await backups(page));
	const name = file!.split('/').at(-1)!;
	let settings = await openSettings(page, 'Data');
	await settings.getByRole('button', { name: 'New profile…' }).click();
	await settings.getByRole('textbox', { name: 'New profile' }).fill('Other');
	await settings.getByRole('button', { name: 'Make' }).click();
	await expect(settings.getByRole('textbox', { name: 'Profile', exact: true })).toHaveValue('Other');
	await page.keyboard.press('Escape');
	await expect(page.getByText('46 transactions')).toBeHidden();

	await onFake(page, 'fake.dialogPath = arg', file);
	await fileAction(page, 'Import');
	let dialog = page.getByRole('dialog', { name: `Import “${name}”` });
	await expect(dialog).toContainText('Merge into “Mine”');
	await expect(dialog).toContainText('Nothing new');
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
	settings = await openSettings(page, 'Data');
	await expect(settings.getByRole('textbox', { name: 'Profile', exact: true })).toHaveValue('Mine');

	await settings.getByRole('button', { name: 'Delete Mine…' }).click();
	const confirm = page.getByRole('dialog', { name: /^Delete / });
	await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(confirm).toBeHidden();
	await expect(settings.getByRole('textbox', { name: 'Profile', exact: true })).toHaveValue('Other');
	await page.keyboard.press('Escape');
	await fileAction(page, 'Import');
	dialog = page.getByRole('dialog', { name: `Import “${name}”` });
	await expect(dialog).toContainText('Into a new profile “Mine”');
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
	settings = await openSettings(page, 'Data');
	await expect(settings.getByRole('textbox', { name: 'Profile', exact: true })).toHaveValue('Mine');
});

test('closing while a change is still being saved backs it up', async ({ page }) => {
	await importFile(page);
	await chooseBackup(page);
	await page.keyboard.press('n');
	await page.keyboard.type('Saved while closing');
	await page.getByRole('dialog').getByLabel('Amount', { exact: true }).fill('1');
	await page.evaluate(() => {
		(document.querySelector('dialog[open] button[type=submit]') as HTMLButtonElement).click();
		(window as unknown as { fake: Fake }).fake.fire('tauri://close-requested');
	});
	await expect.poll(async () => (await fakeState(page)).destroyed).toBe(true);
	expect(await backedUp(page)).toBe(47);
});

test('a name typed without .json still asks before replacing that file', async ({ page }) => {
	await importFile(page);
	await onFake(page, 'fake.disk["/home/user/Sync/phone.json"] = "keep me"; fake.dialogPath = "/home/user/Sync/phone"; fake.replace = false');
	await fileAction(page, 'Export');
	await expect.poll(async () => (await fakeState(page)).asked).toEqual(['phone.json already exists. Replace it?']);
	expect((await fakeState(page)).disk['/home/user/Sync/phone.json']).toBe('keep me');

	await onFake(page, 'fake.replace = true');
	await fileAction(page, 'Export');
	await expect.poll(() => transactionsIn(page, '/home/user/Sync/phone.json')).toBe(46);
});

const UPDATE = { version: '2026.1201.8', display: '2026-12-01 abc1234', notes: null, date: null, page: null };

/** Restarts the app as a release copy of this kind, with UPDATE out */
async function asRelease(page: Page, mode: string) {
	await onFake(page, 'fake.updateMode = arg.mode; fake.update = arg.update', { mode, update: UPDATE });
	await page.reload();
}

test('a portable copy checks only when asked, and Download opens the release page', async ({ page }) => {
	await asRelease(page, 'portable');
	const settings = await openSettings(page, 'App');
	// no update setting: it never updates itself
	await expect(settings.getByRole('radiogroup', { name: 'Updates' })).toHaveCount(0);
	expect((await fakeState(page)).log).toEqual([]);
	await settings.getByRole('button', { name: 'Check for updates' }).click();
	await expect(settings).toContainText('Version 2026-12-01 abc1234 available.');
	await settings.getByRole('button', { name: 'Download' }).click();
	await expect.poll(async () => (await fakeState(page)).log).toEqual(['updater_check', 'updater_open_page']);
});

test('an installed copy: Update writes the backup first, then installs', async ({ page }) => {
	await asRelease(page, 'installed');
	await importFile(page);
	await chooseBackup(page);
	const settings = await openSettings(page, 'App');
	await settings.getByRole('radio', { name: 'Manual' }).check();
	await settings.getByRole('button', { name: 'Close', exact: true }).click();
	// (within the backup's 3 seconds)
	await addTransaction(page, 'Just before the update');
	await page.getByRole('button', { name: 'Update', exact: true }).click();
	await expect.poll(async () => (await fakeState(page)).log.at(-1)).toBe('updater_install');
	const log = (await fakeState(page)).log;
	expect(log.map((l) => BACKUP_FILE.test(l.replace(/^write /, ''))).lastIndexOf(true)).toBeLessThan(log.indexOf('updater_install'));
	expect(await backedUp(page)).toBe(47);
});

const SETTINGS_KEY = 'cashguard-settings-v1';

/** Restarts the installed copy with these stored app settings and this keel-settings.json */
async function restartWith(page: Page, own: { updates: string; backupPath: string | null }, file: string | null, fail = false) {
	await page.evaluate(([key, own]) => localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), ...own })), [SETTINGS_KEY, own] as const);
	await onFake(page, 'fake.keelSettings = arg.file; fake.keelSettingsFail = arg.fail', { file, fail });
	await asRelease(page, 'installed');
}
const ownSettings = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!) as { updates: string; backupPath: string | null }, SETTINGS_KEY);

test('the first start with Keel’s settings file writes it from the stored settings', async ({ page }) => {
	await restartWith(page, { updates: 'ask', backupPath: BACKUP }, null);
	await expect.poll(async () => (await fakeState(page)).keelSettings).toBe(JSON.stringify({ updates: 'ask', backupPath: BACKUP }));
	const settings = await openSettings(page, 'App');
	await expect(settings.getByRole('radiogroup', { name: 'Updates' }).getByRole('radio', { name: 'Manual' })).toBeChecked();
	await switchSettings(settings, 'Data');
	await expect(settings).toContainText(SHOWN_BACKUP);
});

test('Keel’s settings file wins over the stored settings (Keel changed it while the app was closed)', async ({ page }) => {
	await restartWith(page, { updates: 'auto', backupPath: BACKUP }, JSON.stringify({ updates: 'ask', backupPath: null }));
	const settings = await openSettings(page, 'App');
	await expect(settings.getByRole('radiogroup', { name: 'Updates' }).getByRole('radio', { name: 'Manual' })).toBeChecked();
	await switchSettings(settings, 'Data');
	await expect(settings.getByRole('region', { name: 'Data' })).toBeVisible();
	await expect(settings).not.toContainText(SHOWN_BACKUP);
	// the app's own settings follow (the mirror)
	expect(await ownSettings(page)).toMatchObject({ updates: 'ask', backupPath: null });

	// a change here goes into the file, keeping what Keel wrote there
	await onFake(page, 'fake.keelSettings = JSON.stringify({ ...JSON.parse(fake.keelSettings), fromKeel: 1 })');
	await page.reload();
	await (await openSettings(page, 'App')).getByRole('radiogroup', { name: 'Updates' }).getByRole('radio', { name: 'Automatic' }).check();
	await expect.poll(async () => JSON.parse((await fakeState(page)).keelSettings!)).toEqual({ updates: 'auto', backupPath: null, fromKeel: 1 });
	expect(await ownSettings(page)).toMatchObject({ updates: 'auto' });
});

test('without Keel’s settings commands the app keeps its own settings', async ({ page }) => {
	await restartWith(page, { updates: 'ask', backupPath: BACKUP }, null, true);
	const settings = await openSettings(page, 'App');
	await expect(settings.getByRole('radiogroup', { name: 'Updates' }).getByRole('radio', { name: 'Manual' })).toBeChecked();
	await switchSettings(settings, 'Data');
	await expect(settings).toContainText(SHOWN_BACKUP);
});

/** Runs `body` on IndexedDB's keyval store (where the browser and older desktop versions keep the data) */
function inKeyval<T>(page: Page, body: string, arg: unknown = null): Promise<T> {
	return page.evaluate(
		async ({ body, arg }) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('keyval-store');
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const transaction = db.transaction('keyval', 'readwrite');
			const request = (new Function('store', 'arg', body) as (store: IDBObjectStore, arg: unknown) => IDBRequest | undefined)(transaction.objectStore('keyval'), arg);
			await new Promise((resolve) => (transaction.oncomplete = resolve));
			db.close();
			return request?.result as T;
		},
		{ body, arg },
	);
}

test('the data moves from the browser storage into files once, with the sync bases, and stays there', async ({ page }) => {
	await importFile(page);
	await inKeyval(page, `store.put(arg, 'cashguard-base-v1:peer-a');`, { text: FIXTURE, hash: 'h', previous: null });
	await onFake(page, 'fake.fileStore = true');
	await page.reload();
	await expect(page.getByText('46 transactions')).toBeVisible();
	const moved = (await fakeState(page)).store!;
	expect(Object.keys(moved)).toEqual(expect.arrayContaining(['cashguard-workspace-v2', 'cashguard-base-v1:peer-a']));
	expect(await inKeyval<string[]>(page, `return store.getAllKeys();`)).toContain('cashguard-workspace-v2:moved-to-files');

	// a change goes into the files only: the browser storage was left as it was
	await addTransaction(page, 'In the files');
	await expect.poll(async () => Object.values((await fakeState(page)).store!).some((v) => v.includes('In the files'))).toBe(true);
	await onFake(page, 'fake.fileStore = false');
	await page.reload();
	await expect(page.getByText('46 transactions')).toBeVisible();
	await onFake(page, 'fake.fileStore = true');
	await page.reload();
	await expect(page.getByText('47 transactions')).toBeVisible();
});
