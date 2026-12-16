import { expect, test, type Page } from '@playwright/test';
import { makeProfile } from 'keel/test/playwright';
import { deleteOnlyProfile, exportedName, fileAction, importBanner, openSettings, undoImport, expectNoProfile } from './app';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('../fixtures/edge-cases.json', import.meta.url));
const fixtureText = () => readFileSync(FIXTURE, 'utf8');

/** An exported file without the profile block Keel puts first (Keel takes it off again on import) */
const withoutProfile = (text: string) => text.replace(/^ {4}"profile": \{.*\},\n/m, '');

async function importFile(page: Page, path: string) {
	const chooser = page.waitForEvent('filechooser');
	await fileAction(page, 'Import');
	await (await chooser).setFiles(path);
}

/** Writes a variant of the fixture (any valid JSON is fine for importing) and returns its path. */
function variant(path: string, edit: (doc: { Transactions: { ID: string; Description: string; Edited: string }[] }) => void): string {
	const doc = JSON.parse(fixtureText());
	edit(doc);
	writeFileSync(path, JSON.stringify(doc));
	return path;
}

test('import, persist, export and undo', async ({ page }) => {
	await page.goto('/');
	await makeProfile(page);
	await expect(page.getByText('No transactions yet')).toBeVisible();

	await importFile(page, FIXTURE);
	const dialog = page.getByRole('dialog', { name: 'Import “edge-cases.json”' });
	await expect(dialog).toContainText('Transactions: 46 added');
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();

	// the working copy survives a reload
	await page.reload();
	await expect(page.getByText('46 transactions')).toBeVisible();

	// importing the same file again changes nothing
	await importFile(page, FIXTURE);
	await expect(dialog).toContainText('Nothing new');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();

	// export gives back exactly the imported file
	if (!test.info().project.use.hasTouch) {
		const download = page.waitForEvent('download');
		await fileAction(page, 'Export');
		const file = await download;
		expect(file.suggestedFilename()).toBe('edge-cases.json');
		// (plus the profile block Keel adds, which it takes off again on import)
		const text = readFileSync(await file.path(), 'utf8');
		expect((JSON.parse(text) as { profile: { name: string } }).profile.name).toBe('Mine');
		expect(withoutProfile(text)).toBe(fixtureText());
	}

	// undo (the banner after the import) restores the empty state including the file name, also after a reload
	await expect(importBanner(page)).toBeVisible();
	await undoImport(page);
	await expect(importBanner(page)).toBeHidden();
	await expect(page.getByText('No transactions yet')).toBeVisible();
	await page.reload();
	await expect(page.getByText('No transactions yet')).toBeVisible();
	if (!test.info().project.use.hasTouch) expect(await exportedName(page)).toBe('cashguard.json');
	await expect(importBanner(page)).toBeHidden();
});

test('dismissing the import banner keeps the import, also after a reload', async ({ page }) => {
	await page.goto('/');
	await makeProfile(page);
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
	await importBanner(page).getByRole('button', { name: 'Dismiss' }).click();
	await expect(importBanner(page)).toBeHidden();
	await page.reload();
	await expect(page.getByText('46 transactions')).toBeVisible();
	await expect(importBanner(page)).toBeHidden();
});

test('a second import adds and updates, but never removes', async ({ page }, testInfo) => {
	await page.goto('/');
	await makeProfile(page);
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();

	const changed = variant(testInfo.outputPath('changed.json'), (doc) => {
		doc.Transactions[0]!.Description = 'Renamed on the desktop';
		doc.Transactions[0]!.Edited = '01.01.2030 00:00:00';
		// gone from the file: stays in the app
		doc.Transactions.pop();
		doc.Transactions.push({ ...doc.Transactions[1]!, ID: '987654321', Description: 'Only in the file' });
	});
	await importFile(page, changed);
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('Transactions: 1 added, 1 changed');
	await expect(dialog).toContainText('nothing is removed');
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('47 transactions')).toBeVisible();
	await page.getByRole('searchbox').fill('Renamed on the desktop');
	await expect(page.getByText('1 match of 47')).toBeVisible();
});

test('an empty file changes nothing', async ({ page }, testInfo) => {
	await page.goto('/');
	await makeProfile(page);
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();

	const empty = testInfo.outputPath('empty.json');
	writeFileSync(empty, '');
	await importFile(page, empty);
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('Nothing new');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
});

test('a file with nothing in common is flagged and canceling is suggested', async ({ page }, testInfo) => {
	await page.goto('/');
	await makeProfile(page);
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();

	const other = variant(testInfo.outputPath('other.json'), (doc) => {
		doc.Transactions = [{ ...doc.Transactions[1]!, ID: '987654321' }];
	});
	await importFile(page, other);
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('alert').first()).toContainText('nothing in common with your data');
	await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveClass(/primary/);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
});

test('a broken file is reported with the location of the problem', async ({ page }, testInfo) => {
	const broken = testInfo.outputPath('broken.json');
	writeFileSync(broken, fixtureText().replace('"Amount": "-9999.99"', '"Amount": "lots"'));
	await page.goto('/');
	await makeProfile(page);
	await importFile(page, broken);
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText("can't be imported");
	await expect(dialog).toContainText('Invalid amount: "lots"');
	await dialog.getByRole('button', { name: 'OK' }).click();
	await expect(page.getByText('No transactions yet')).toBeVisible();
});

test('on touch devices, export uses the share sheet', async ({ page }) => {
	// simulate a phone in any browser: a coarse pointer and a share sheet that records the file
	await page.addInitScript(() => {
		const original = window.matchMedia.bind(window);
		window.matchMedia = (query: string) => (query === '(pointer: coarse)' ? ({ matches: true } as MediaQueryList) : original(query));
		Object.assign(navigator, {
			canShare: () => true,
			share: async ({ files }: { files: File[] }) => {
				const file = files[0]!;
				(window as unknown as { shared: unknown }).shared = { name: file.name, text: await file.text() };
			},
		});
	});
	await page.goto('/');
	await makeProfile(page);
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await fileAction(page, 'Export');
	await expect(page.getByRole('status').filter({ hasText: 'Exported' })).toBeVisible();
	const shared = await page.evaluate(() => (window as unknown as { shared: { name: string; text: string } }).shared);
	expect(shared.name).toBe('edge-cases.json');
	expect(withoutProfile(shared.text)).toBe(fixtureText());
});

test('if saving fails, nothing changes and the error is shown', async ({ page }) => {
	await page.goto('/');
	await makeProfile(page);
	await expect(page.getByText('No transactions yet')).toBeVisible();
	// the disk is full from now on
	await page.evaluate(() => {
		IDBObjectStore.prototype.put = () => {
			throw new DOMException('The disk is full', 'QuotaExceededError');
		};
	});
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByRole('alert').filter({ hasText: 'Something went wrong' })).toContainText('The disk is full');
	await expect(page.getByText('No transactions yet')).toBeVisible();
	await expect(importBanner(page)).toBeHidden();
});

test('deleting the only profile: asks first, deletes it with no undo, also while syncing, then asks for a new one; Clear data only for unreadable data', async ({ page }) => {
	await page.goto('/');
	await makeProfile(page);
	await expect(page.getByText('No transactions yet')).toBeVisible();
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();

	// canceled: nothing happens
	const settings = await openSettings(page, 'Data');
	await expect(settings.getByRole('button', { name: 'Clear data…' })).toHaveCount(0);
	await settings.getByRole('button', { name: 'Delete…' }).click();
	const confirm = page.getByRole('dialog', { name: 'Delete “Mine”?' });
	await expect(confirm).toContainText('Deletes it on this device and on every device it syncs with.');
	await confirm.getByRole('button', { name: 'Cancel' }).click();
	await expect(confirm).toBeHidden();
	await expect(settings).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByText('46 transactions')).toBeVisible();

	// (also while sync is on: it's deleted on every device anyway)
	await page.getByRole('switch', { name: 'Sync' }).evaluate((s: HTMLInputElement) => s.click());
	await deleteOnlyProfile(page);
	await page.keyboard.press('Escape');
	// (data is always in a profile: the app asks for a new one)
	await expectNoProfile(page);
	// no undo, and it stays deleted after a restart
	await page.keyboard.press('Control+z');
	await expectNoProfile(page);
	await page.reload();
	await expectNoProfile(page);
});

/** Exports (by download) and returns the file's path */
async function exportTo(page: Page): Promise<string> {
	const download = page.waitForEvent('download');
	await fileAction(page, 'Export');
	const file = await download;
	const path = test.info().outputPath(file.suggestedFilename());
	await file.saveAs(path);
	return path;
}

const shownProfile = async (page: Page) => {
	const settings = await openSettings(page, 'Data');
	const name = await settings.getByRole('textbox', { name: 'Profile', exact: true }).inputValue();
	await page.keyboard.press('Escape');
	return name;
};

test('a file without a profile block goes into the shown profile, or into a new “Imported” one when there is none', async ({ page }) => {
	await page.goto('/');
	await expectNoProfile(page);
	// (NoProfile offers importing)
	const chooser = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'import a backup' }).click();
	await (await chooser).setFiles(FIXTURE);
	const dialog = page.getByRole('dialog', { name: 'Import “edge-cases.json”' });
	await expect(dialog).toContainText('Into a new profile “Imported”');
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
	expect(await shownProfile(page)).toBe('Imported');

	await importFile(page, variant(test.info().outputPath('more.json'), (doc) => {
		doc.Transactions[0]!.Description = 'Changed';
		doc.Transactions[0]!.Edited = '01.01.2030 00:00:00';
	}));
	const more = page.getByRole('dialog', { name: 'Import “more.json”' });
	await expect(more).toContainText('Transactions: 1 changed');
	await expect(more).not.toContainText('Into');
	await more.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('Changed', { exact: true })).toBeVisible();
});

test('an export brings its profile back after it was deleted, by name', async ({ page }) => {
	test.skip(!!test.info().project.use.hasTouch, 'export shares on touch devices');
	await page.goto('/');
	await makeProfile(page, 'Household');
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
	const exported = await exportTo(page);
	const doc = JSON.parse(readFileSync(exported, 'utf8')) as { profile: { name: string } };
	expect(doc.profile.name).toBe('Household');

	await deleteOnlyProfile(page);
	await page.keyboard.press('Escape');
	await expectNoProfile(page);
	// (Mod+O works without a profile too)
	const chooser = page.waitForEvent('filechooser');
	await page.keyboard.press('ControlOrMeta+o');
	await (await chooser).setFiles(exported);
	const dialog = page.getByRole('dialog', { name: 'Import “edge-cases.json”' });
	await expect(dialog).toContainText('Into a new profile “Household”');
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
	expect(await shownProfile(page)).toBe('Household');
});

test('importing an export of a profile renamed since lets you keep either name', async ({ page }) => {
	test.skip(!!test.info().project.use.hasTouch, 'export shares on touch devices');
	await page.goto('/');
	await makeProfile(page, 'Household');
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
	const exported = await exportTo(page);
	const settings = await openSettings(page, 'Data');
	await settings.getByRole('textbox', { name: 'Profile', exact: true }).fill('Home');
	await settings.getByRole('button', { name: 'Rename' }).click();
	await page.keyboard.press('Escape');
	expect(await shownProfile(page)).toBe('Home');

	// keeping the name here (the default) changes nothing
	await importFile(page, exported);
	const dialog = page.getByRole('dialog', { name: 'Import “edge-cases.json”' });
	await expect(dialog).toContainText('Merge into “Home”');
	await expect(dialog).toContainText('Nothing new');
	const names = dialog.getByRole('radiogroup', { name: 'Profile name' });
	await expect(names.getByRole('radio', { name: 'Home' })).toBeChecked();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();
	// the file's name
	await importFile(page, exported);
	await names.getByRole('radio', { name: 'Household' }).check();
	await dialog.getByRole('button', { name: 'Import' }).click();
	await expect(dialog).toBeHidden();
	await expect.poll(() => shownProfile(page)).toBe('Household');
});

/** Stores a working copy directly, as if an earlier (or later) version of the app had saved it */
async function storeWorking(page: Page, working: string) {
	await page.evaluate(async (working) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('keyval-store');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const transaction = db.transaction('keyval', 'readwrite');
		transaction.objectStore('keyval').put({ current: { working, fileName: null }, beforeImport: null, revision: 5 }, 'cashguard-workspace-v2');
		await new Promise((resolve) => (transaction.oncomplete = resolve));
	}, working);
}

test("data from a newer version: update the app, clearing isn't offered", async ({ page }) => {
	await page.goto('/');
	await expectNoProfile(page);
	await storeWorking(page, fixtureText().replace('"cgt_0.7.0"', '"cgt_9.0.0"'));
	await page.reload();
	await expect(page.getByRole('alert')).toContainText('newer version of CashGuard');
	await expect(page.getByRole('alert')).not.toContainText('clear it');
	const settings = await openSettings(page, 'Data');
	await expect(settings.getByRole('button', { name: 'Clear data…' })).toHaveCount(0);
});

test('stored data the app can no longer read (the format before links) can be cleared to start over', async ({ page }) => {
	await page.goto('/');
	await expectNoProfile(page);
	await storeWorking(page, fixtureText().replace('"cgt_0.7.0"', '"cgt_0.6.0"'));
	await page.reload();
	await expect(page.getByRole('alert')).toContainText("Your data can't be loaded");
	await expect(page.getByRole('alert')).toContainText('To start over, clear it in Settings.');

	const settings = await openSettings(page, 'Data');
	await expect(settings.getByRole('button', { name: 'Import' })).toBeDisabled();
	await settings.getByRole('button', { name: 'Clear data…' }).click();
	// (the app restarts on the cleared data: wait for that, so the checks don't have to cover it)
	const reloaded = page.waitForEvent('load');
	await page.getByRole('dialog', { name: 'Clear data?' }).getByRole('button', { name: 'Clear data' }).click();
	await reloaded;
	// (no profile left: data is always in one, so the app asks for a new one)
	await expectNoProfile(page);
	await expect(page.getByRole('alert')).toHaveCount(0);
	// and it works again
	await makeProfile(page);
	await importFile(page, FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
});
