/**
 * The data as it is stored on the users' devices (IndexedDB, idb-keyval's store, which all apps on
 * one origin share). The keys and shapes here are written out literally on purpose: they must never
 * change, so a typo in the app's keys (Keel's `keel/workspace` uses them) has to fail here.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hashText } from './keel-sync';
import { exportedName, openSettings, undoImport } from './app';

const FIXTURE = readFileSync(fileURLToPath(new URL('../fixtures/edge-cases.json', import.meta.url)), 'utf8');
const BASE = { text: FIXTURE, hash: hashText(FIXTURE), previous: null };
/** Another app's base on the same origin: CashGuard must leave it alone */
const OTHER_APP_BASE = { text: '{}', hash: 'x' };

/** Runs `body` on idb-keyval's store in the page, in one transaction, and returns its result */
function inStore<T>(page: Page, body: string, arg: unknown = null): Promise<T> {
	return page.evaluate(
		async ({ body, arg }) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('keyval-store');
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const transaction = db.transaction('keyval', 'readwrite');
			const store = transaction.objectStore('keyval');
			const request = (new Function('store', 'arg', body) as (store: IDBObjectStore, arg: unknown) => IDBRequest | undefined)(store, arg);
			await new Promise((resolve) => (transaction.oncomplete = resolve));
			db.close();
			return request?.result as T;
		},
		{ body, arg },
	);
}

async function seed(page: Page) {
	await page.goto('/');
	await expect(page.getByText('No transactions yet')).toBeVisible();
	await inStore(
		page,
		`store.put(arg.workspace, 'cashguard-workspace-v2');
		 store.put(arg.base, 'cashguard-base-v1:peer-a');
		 store.put(arg.other, 'discipline-base-v1:peer-a');`,
		{
			// (the state after importing "mine.json" into no data: an empty file is valid, empty data)
			workspace: { current: { working: FIXTURE, fileName: 'mine.json' }, beforeImport: { working: '', fileName: null }, revision: 7 },
			base: BASE,
			other: OTHER_APP_BASE,
		},
	);
	await page.reload();
	await expect(page.getByText('46 transactions')).toBeVisible();
}

/** The base the app has for a peer, read through the workspace as sync reads it */
const baseOf = (page: Page, peer: string) =>
	page.evaluate(
		(peer) =>
			(
				window as unknown as {
					__cashguardTest: { workspace: { transact<T>(peer: string, change: (w: unknown, b: { hash: string; data: { transactions: unknown[] } } | null) => { working: unknown; base: unknown; value: T }): Promise<T> } };
				}
			).__cashguardTest.workspace.transact(peer, (working, base) => ({ working, base, value: base && { hash: base.hash, transactions: base.data.transactions.length } })),
		peer,
	);

test('stored data loads: the working copy, its file name, undo import, the revision and a device’s base', async ({ page }) => {
	await seed(page);
	expect(await baseOf(page, 'peer-a')).toEqual({ hash: BASE.hash, transactions: 46 });
	if (!test.info().project.use.hasTouch) expect(await exportedName(page)).toBe('mine.json');

	// undoing the import saves on top of the stored revision
	await undoImport(page);
	await expect(page.getByText('No transactions yet')).toBeVisible();
	const stored = await inStore<{ current: { working: string; fileName: string | null }; beforeImport: unknown; revision: number }>(page, `return store.get('cashguard-workspace-v2');`);
	expect(stored).toMatchObject({ current: { fileName: null }, beforeImport: null, revision: 8 });
	expect(JSON.parse(stored.current.working)).toMatchObject({ Transactions: [] });
});

test('clearing deletes CashGuard’s data and bases, and nothing of other apps', async ({ page }) => {
	await seed(page);
	const settings = await openSettings(page, 'Data');
	await settings.getByRole('button', { name: 'Clear data…' }).click();
	await page.getByRole('dialog', { name: 'Clear data?' }).getByRole('button', { name: 'Clear data' }).click();
	await expect(page.getByText('No transactions yet')).toBeVisible();
	const keys = await inStore<string[]>(page, `return store.getAllKeys();`);
	expect(keys.filter((k) => k.startsWith('cashguard-base-v1'))).toEqual([]);
	expect(keys).toContain('discipline-base-v1:peer-a');
	expect(await inStore(page, `return store.get('discipline-base-v1:peer-a');`)).toEqual(OTHER_APP_BASE);
	expect(await inStore<{ revision: number }>(page, `return store.get('cashguard-workspace-v2');`)).toMatchObject({ revision: 8, beforeImport: null });
});

test('a phone’s stored sync loads: its device, its pairings and when each device last synced', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByText('No transactions yet')).toBeVisible();
	const pcId = '00000000000000aa';
	await inStore(page, `store.put(arg, 'cashguard-sync-v1');`, {
		device: { id: '0123456789abcdef', name: 'Seeded phone' },
		pairings: [{ pcId, name: 'Living room PC', token: 'secret', pairedAt: Date.UTC(2026, 9, 1), ip: '192.168.1.20', port: 50123, ufrag: 'ufrag', pass: 'pass', fingerprint: 'ab'.repeat(32) }],
	});
	await page.evaluate((pcId) => localStorage.setItem('cashguard-last-synced-v1', JSON.stringify({ [pcId]: Date.UTC(2026, 10, 2, 12) })), pcId);
	await page.reload();
	const settings = await openSettings(page, 'Sync');
	await expect(settings.getByRole('listitem').filter({ hasText: 'Living room PC' })).toContainText('synced on 02.11.2026');
	await expect(settings.getByLabel('Name', { exact: true })).toHaveValue('Seeded phone');
	// (stored before a pairing kept several addresses: its one address is the first)
	await settings.getByRole('listitem').filter({ hasText: 'Living room PC' }).getByRole('button', { name: 'Details' }).click();
	await expect(settings.getByRole('group', { name: 'Details of Living room PC' }).getByLabel('Address 1')).toHaveValue('192.168.1.20');
});
