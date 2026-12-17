/**
 * Updates of the installed web app, against published builds (with their service worker): the
 * update server (update-server.mjs) serves the "next" build once it's published, as GitHub Pages
 * would. One server per project; the tests here run one after the other (they switch it).
 */
import { expect, test, type Page } from '@playwright/test';
import { e2eUrls, makeProfile } from 'keel/test/playwright';
import { openSettings, waitForApp } from './app';

// (serial: they switch the server; slow: they wait for downloads and installs on purpose)
test.describe.configure({ mode: 'serial', timeout: 90_000 });

let server = '';
let PUBLISHED = '';
test.beforeEach(async ({ request }, testInfo) => {
	// (this project's update server, from Keel's config)
	const urls = e2eUrls(testInfo);
	server = urls.updateServer;
	PUBLISHED = server + urls.base;
	await request.get(`${server}/publish/first`);
});

/** Opens the app as on every start after the first: served by its service worker */
async function openPublished(page: Page) {
	await page.goto(PUBLISHED);
	await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
	// (on the very first visit the page isn't controlled yet, and a new version would take over at once)
	await page.reload();
	await makeProfile(page);
	await waitForApp(page);
	expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
	// (the app checks for a new version when it starts: let that be done before one is published)
	const settings = await openSettings(page, 'App');
	await settings.getByRole('button', { name: 'Check for updates' }).click();
	await expect(settings).toContainText('Up to date.');
	await page.keyboard.press('Escape');
}

/** From now on the server offers the next version */
const publishNext = async (page: Page) => void (await page.request.get(`${server}/publish/next`));

/** The version the app runs, as the settings show it */
async function runningVersion(page: Page): Promise<string> {
	const settings = await openSettings(page, 'App');
	const text = (await settings.getByText(/^Version /).textContent()) ?? '';
	await page.keyboard.press('Escape');
	return text.endsWith(' next') ? 'next' : 'first';
}

const updateNotice = (page: Page) => page.getByRole('status').filter({ hasText: 'New version available.' });

/** Whether the page marked before the update is still there (while it reloads: yes, ask again) */
const stillOld = (page: Page) => page.evaluate(() => 'beforeUpdate' in window).catch(() => true);

test('the settings show the version and check for updates', async ({ page }) => {
	await openPublished(page);
	const settings = await openSettings(page, 'App');
	await expect(settings.getByText(/^Version /)).toHaveText(/^Version \d{4}-\d{2}-\d{2} [0-9a-f]+$/);
	await settings.getByRole('button', { name: 'Check for updates' }).click();
	await expect(settings).toContainText('Up to date.');
});

test('“Manual”: a new version waits until Update, then takes over', async ({ context }) => {
	let page = await context.newPage();
	await openPublished(page);
	const settings = await openSettings(page, 'App');
	await settings.getByText('Manual').click();
	await publishNext(page);
	// (the app may notice the new version by itself first: the button then says Update)
	await settings
		.getByRole('button', { name: 'Check for updates' })
		.click({ timeout: 5000 })
		.catch(() => undefined);
	await expect(settings).toContainText('New version available.');
	await page.keyboard.press('Escape');
	await expect(updateNotice(page)).toBeVisible();

	// the browser looks for it too, several times (a restart would then use it), but the service
	// worker refuses it each time
	const held = await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.ready;
		for (let i = 0; i < 3; i++) {
			await registration.update().catch(() => undefined);
			await new Promise((r) => setTimeout(r, 500));
		}
		return registration.waiting === null && registration.installing === null;
	});
	expect(held).toBe(true);
	// closed and started again: still the version it had
	await page.close();
	page = await context.newPage();
	await page.goto(PUBLISHED);
	await waitForApp(page);
	expect(await runningVersion(page)).toBe('first');

	// Update: installs it, and the app reloads with it (with its settings)
	await page.evaluate(() => Object.assign(window, { beforeUpdate: true }));
	await updateNotice(page).getByRole('button', { name: 'Update' }).click();
	await expect.poll(() => stillOld(page), { timeout: 30_000 }).toBe(false);
	await waitForApp(page);
	expect(await runningVersion(page)).toBe('next');
	await expect(updateNotice(page)).toHaveCount(0);
	await expect((await openSettings(page, 'App')).getByLabel('Manual')).toBeChecked();
});

test('manual: Update tapped while the server still has the old service worker (just published): it keeps trying', async ({ page }) => {
	await openPublished(page);
	const settings = await openSettings(page, 'App');
	await settings.getByText('Manual').click();
	// version.json is new at once, sw.js only 4 s later (after Update is tapped, at most 2 s from
	// now: else the test passes without the retrying)
	await page.request.get(`${server}/publish/next/lag/4000`);
	// (the app may notice the new version by itself first: the button then says Update)
	await settings
		.getByRole('button', { name: 'Check for updates' })
		.click({ timeout: 2000 })
		.catch(() => undefined);
	await expect(settings).toContainText('New version available.');
	await page.evaluate(() => Object.assign(window, { beforeUpdate: true }));
	await settings.getByRole('button', { name: 'Update' }).click();
	await expect(settings.getByRole('button', { name: 'Updating…' })).toBeVisible();
	await expect.poll(() => stillOld(page), { timeout: 30_000 }).toBe(false);
	await waitForApp(page);
	expect(await runningVersion(page)).toBe('next');
});

test('manual: Update never stays stuck when the download hangs: it says so and can be tapped again', async ({ page }) => {
	test.setTimeout(150_000);
	await openPublished(page);
	const settings = await openSettings(page, 'App');
	await settings.getByText('Manual').click();
	// the new service worker's download never answers (seen on phones: only a restart helped)
	await page.request.get(`${server}/publish/next/stall`);
	// (the app may notice the new version by itself first: the button then says Update)
	await settings
		.getByRole('button', { name: 'Check for updates' })
		.click({ timeout: 2000 })
		.catch(() => undefined);
	await expect(settings).toContainText('New version available.');
	await settings.getByRole('button', { name: 'Update' }).click();
	await expect(settings.getByRole('button', { name: 'Updating…' })).toBeVisible();
	// not "Updating…" for good: after the download's time limit it says why, and Update works again
	await expect(settings.getByText(/Can’t update/)).toBeVisible({ timeout: 90_000 });
	await expect(settings.getByRole('button', { name: 'Update' })).toBeEnabled();
	// the notice outside Settings says it too
	await page.keyboard.press('Escape');
	// (an error: an alert, no longer a status)
	const failed = page.getByRole('alert').filter({ hasText: 'New version available.' });
	await expect(failed).toContainText(/Can’t update/);
	await expect(failed.getByRole('button', { name: 'Update' })).toBeEnabled();
});

test('automatic: a new version installs in the background and takes over when the app is hidden', async ({ page }) => {
	await openPublished(page);
	await publishNext(page);
	const settings = await openSettings(page, 'App');
	await settings.getByRole('button', { name: 'Check for updates' }).click();
	await page.keyboard.press('Escape');
	// downloaded and waiting, while the app is in use; no notice
	await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting !== null), { timeout: 30_000 }).toBe(true);
	await expect(updateNotice(page)).toHaveCount(0);
	expect(await runningVersion(page)).toBe('first');

	const hide = () =>
		page.evaluate(() => {
			Object.assign(window, { beforeUpdate: true });
			Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
			document.dispatchEvent(new Event('visibilitychange'));
		});
	// not while something is being edited: a dialog is open
	await page.keyboard.press('n');
	await expect(page.getByRole('dialog', { name: 'New transaction' })).toBeVisible();
	await hide();
	await page.waitForTimeout(1500);
	expect(await page.evaluate(() => 'beforeUpdate' in window)).toBe(true);
	await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }));
	await page.keyboard.press('Escape');

	// the app goes to the background: it switches
	await hide();
	await expect.poll(() => stillOld(page), { timeout: 30_000 }).toBe(false);
	await waitForApp(page);
	expect(await runningVersion(page)).toBe('next');
});
