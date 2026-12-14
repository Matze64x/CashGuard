/**
 * The diagnostics log (keel/log): "Copy log" in Settings puts the header and the logged events on
 * the clipboard, and they are kept across a restart, under the key and in the shape Keel's golden
 * test pins (`cashguard-log-v1`: on users' devices, never change it).
 */
import { expect, test } from '@playwright/test';
import { makeProfile } from 'keel/test/playwright';
import { openSettings, waitForApp } from './app';

test('"Copy log" copies the header and what happened, also from before a restart', async ({ page }, testInfo) => {
	await page.goto('/');
	await makeProfile(page);
	await waitForApp(page);
	// (keel/sync logs turning sync on)
	await page.getByRole('switch', { name: 'Sync' }).click();
	await expect(page.getByRole('switch', { name: 'Sync' })).toBeChecked();
	// (the log is saved 2 s after a line)
	await page.waitForTimeout(2500);
	const stored = await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('keyval-store');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const request = db.transaction('keyval').objectStore('keyval').get('cashguard-log-v1');
		const result = await new Promise((resolve) => (request.onsuccess = () => resolve(request.result)));
		db.close();
		return result as { entries: Record<string, unknown>[] } | undefined;
	});
	expect(stored?.entries).toContainEqual({ time: expect.any(Number), level: 'info', area: 'sync', message: expect.stringMatching(/^Sync turned on/) });
	await page.reload();
	await waitForApp(page);

	const settings = await openSettings(page, 'App');
	await settings.getByRole('button', { name: 'Copy log' }).click();
	// (a notice, shown over the open dialog)
	await expect(page.getByRole('status').filter({ hasText: 'Log copied. Paste it into a message.' })).toBeVisible();
	// (WebKit doesn't let a page read the clipboard)
	if (testInfo.project.name === 'iphone') return;
	const text = await page.evaluate(() => navigator.clipboard.readText());
	expect(text).toMatch(/^CashGuard log, copied \d{4}-\d\d-\d\d /);
	expect(text).toMatch(/\n\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} info  sync  Sync turned on/);
});

test('Settings → App shows the third-party notices', async ({ page }) => {
	await page.goto('/');
	const settings = await openSettings(page, 'App');
	await settings.getByRole('button', { name: 'Open-source licenses' }).click();
	const dialog = page.getByRole('dialog', { name: /licenses/i });
	await expect(dialog).toContainText('Third-party software in CashGuard');
	await expect(dialog).toContainText('Mozilla Public License');
});
