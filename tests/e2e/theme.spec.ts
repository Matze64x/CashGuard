import { expect, test, type Page } from '@playwright/test';
import { makeProfile } from 'keel/test/playwright';
import { openSettings, waitForApp } from './app';

const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset['theme']);
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
const BLACK = 'rgb(0, 0, 0)';
const LIGHT = 'rgb(244, 247, 249)';

test.describe('in the system’s dark mode', () => {
	test.use({ colorScheme: 'dark' });

	test('Automatic (the default) uses the dark colors', async ({ page }) => {
		await page.goto('/');
		await makeProfile(page);
		await waitForApp(page);
		expect(await theme(page)).toBe('dark');
		expect(await background(page)).toBe(BLACK);
		await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute('content', /^#000(000)?$/);
		const settings = await openSettings(page, 'Appearance');
		await expect(settings.getByRole('radio', { name: 'Automatic' })).toBeChecked();
	});

	test('Light overrides the system, also after a reload; Automatic follows it again', async ({ page }) => {
		await page.goto('/');
		await makeProfile(page);
		await waitForApp(page);
		let settings = await openSettings(page, 'Appearance');
		await settings.getByRole('radiogroup', { name: 'Theme' }).getByText('Light').click();
		await expect.poll(() => theme(page)).toBe('light');
		expect(await background(page)).toBe(LIGHT);
		await page.reload();
		await waitForApp(page);
		expect(await theme(page)).toBe('light');
		expect(await background(page)).toBe(LIGHT);
		settings = await openSettings(page, 'Appearance');
		await expect(settings.getByRole('radio', { name: 'Light' })).toBeChecked();
		await settings.getByRole('radiogroup', { name: 'Theme' }).getByText('Automatic').click();
		await expect.poll(() => theme(page)).toBe('dark');
	});
});

test('Dark overrides the system’s light mode', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto('/');
	await makeProfile(page);
	await waitForApp(page);
	expect(await theme(page)).toBe('light');
	const settings = await openSettings(page, 'Appearance');
	await settings.getByRole('radiogroup', { name: 'Theme' }).getByText('Dark').click();
	await expect.poll(() => theme(page)).toBe('dark');
	expect(await background(page)).toBe(BLACK);
	// (switching the system then changes nothing)
	await page.emulateMedia({ colorScheme: 'light' });
	expect(await theme(page)).toBe('dark');
});
