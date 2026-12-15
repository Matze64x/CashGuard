/**
 * Everything can be done by touch on a phone (the `iphone` project: mobile WebKit with a touch
 * screen): taps only, no keyboard shortcuts.
 */
import { expect, test, type Page } from '@playwright/test';
import { makeProfile } from 'keel/test/playwright';
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('../fixtures/edge-cases.json', import.meta.url));

test.skip(({ hasTouch }) => !hasTouch, 'a touch screen only');

async function importFixture(page: Page) {
	const chooser = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Settings' }).tap();
	await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Data', exact: true }).tap();
	await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Import', exact: true }).tap();
	await (await chooser).setFiles(FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).tap();
	await expect(page.getByText('46 transactions')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
	await page.clock.setFixedTime(new Date('2026-12-02T12:00:00'));
	await page.goto('/');
	await makeProfile(page);
	await importFixture(page);
});

test('a transaction: tap opens it; edit, copy, delete and undo by touch', async ({ page }) => {
	const rows = page.getByRole('option');
	await rows.first().tap();
	const editor = page.getByRole('dialog', { name: 'Edit transaction' });
	const first = await editor.getByLabel('Description').inputValue();
	expect(first).not.toBe('');

	// copy: a new one like it
	await editor.getByRole('button', { name: 'Copy' }).tap();
	const copy = page.getByRole('dialog', { name: 'New transaction (copy)' });
	await expect(copy.getByLabel('Description')).toHaveValue(first);
	await copy.getByRole('button', { name: 'Save', exact: true }).tap();
	await expect(page.getByText('47 transactions')).toBeVisible();
	// the new one is selected, but not highlighted: there's no keyboard cursor on a touch screen
	await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(1);
	await expect(page.locator('[role="option"].selected')).toHaveCount(0);

	// delete, then undo from the notice
	await rows.first().tap();
	await page.getByRole('dialog', { name: 'Edit transaction' }).getByRole('button', { name: 'Delete' }).tap();
	await expect(page.getByText('46 transactions')).toBeVisible();
	await page.getByRole('status').getByRole('button', { name: 'Undo' }).tap();
	await expect(page.getByText('47 transactions')).toBeVisible();
});

test('linking by touch: from the editor, a tap on a result adds it, Unlink removes it', async ({ page }) => {
	await page.getByRole('option').first().tap();
	await page.getByRole('dialog', { name: 'Edit transaction' }).getByRole('button', { name: 'Link…' }).tap();
	const dialog = page.getByRole('dialog', { name: /^Link “/ });
	await dialog.getByRole('option').first().tap();
	const members = dialog.getByRole('list', { name: 'Linked transactions' }).getByRole('listitem');
	await expect(members).toHaveCount(2);
	await dialog.getByRole('button', { name: 'Done' }).tap();
	await expect(page.getByRole('option').filter({ hasText: 'linked' })).toHaveCount(2);

	await page.getByRole('option').first().tap();
	await page.getByRole('dialog', { name: 'Edit transaction' }).getByRole('button', { name: 'Links…' }).tap();
	await members.first().getByRole('button', { name: /^Unlink/ }).tap();
	await expect(members).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Done' }).tap();
	await expect(page.getByRole('option').filter({ hasText: 'linked' })).toHaveCount(0);
});

test('accounts, categories and recurring transactions open by tap and can be deleted', async ({ page }) => {
	await page.getByRole('button', { name: /^Manage/ }).tap();
	const accounts = page.getByRole('listbox', { name: 'Accounts' });
	const before = await accounts.getByRole('option').count();
	await accounts.getByRole('option').first().tap();
	await page.getByRole('dialog', { name: 'Edit account' }).getByRole('button', { name: 'Delete' }).tap();
	await expect(accounts.getByRole('option')).toHaveCount(before - 1);

	const recurring = page.getByRole('listbox', { name: 'Recurring transactions' });
	const templates = await recurring.getByRole('option').count();
	await recurring.getByRole('option').first().tap();
	await page.getByRole('dialog', { name: 'Edit recurring transaction' }).getByRole('button', { name: 'Delete' }).tap();
	await expect(recurring.getByRole('option')).toHaveCount(templates - 1);

	// a category in use isn't deleted, and says why
	const categories = page.getByRole('listbox', { name: 'Categories' });
	await categories.getByRole('option', { name: /Groceries/ }).tap();
	await page.getByRole('dialog', { name: 'Edit category' }).getByRole('button', { name: 'Delete' }).tap();
	await expect(page.getByRole('status')).toContainText("can't be deleted");
});

test('filtering, the due inbox, settings and devices are reachable by touch', async ({ page }) => {
	// nothing adds history entries (an iOS edge swipe would go back through them)
	const entries = await page.evaluate(() => history.length);
	await page.getByRole('button', { name: /^Filter/ }).tap();
	await expect(page.getByRole('dialog', { name: 'Filter' })).toBeVisible();
	await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).tap();
	await page.getByRole('button', { name: 'Enter them' }).tap();
	await expect(page.getByRole('dialog')).toBeVisible();
	await page.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.getByRole('button', { name: 'Settings' }).tap();
	await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Sync', exact: true }).tap();
	await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('heading', { name: 'Sync' })).toBeVisible();
	await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).tap();
	// a tapped button doesn't stay lit up (phones keep it "hovered" until the next tap elsewhere)
	const accent = await page.evaluate(() => {
		const probe = document.body.appendChild(document.createElement('div'));
		probe.style.border = '1px solid var(--accent)';
		const color = getComputedStyle(probe).borderColor;
		probe.remove();
		return color;
	});
	const settingsButton = page.getByRole('button', { name: 'Settings' });
	await settingsButton.tap();
	await page.keyboard.press('Escape');
	expect(await settingsButton.evaluate((b) => getComputedStyle(b).borderColor)).not.toBe(accent);
	// no double-tap zoom (pinching still zooms)
	expect(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction)).toBe('manipulation');
	// an app, not a page: no text selection outside fields
	const selectable = (selector: string) =>
		page.locator(selector).first().evaluate((el) => {
			const style = getComputedStyle(el) as CSSStyleDeclaration & { webkitUserSelect?: string };
			return style.userSelect || style.webkitUserSelect;
		});
	expect(await selectable(':root')).toBe('none');
	expect(await selectable('input[type="search"]')).not.toBe('none');
	// the sync switch: tapping its text turns it on and off
	await page.locator('header .sync').getByText('Sync off').tap();
	await expect(page.getByRole('switch', { name: 'Sync' })).toBeChecked();
	await page.locator('header .sync').tap();
	await expect(page.getByRole('switch', { name: 'Sync' })).not.toBeChecked();
	await page.getByRole('button', { name: /^Manage/ }).tap();
	await page.getByRole('button', { name: 'Explore' }).tap();
	expect(await page.evaluate(() => history.length)).toBe(entries);
	// keyboard help isn't offered on a touch screen
	await expect(page.getByRole('button', { name: 'Keyboard shortcuts' })).toHaveCount(0);
});
