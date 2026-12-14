/**
 * Syncing two devices with the app's real storage: two browser contexts (each its own IndexedDB,
 * like two devices) whose sync managers are connected through the test runner instead of the
 * network. Uses the dev-only `__cashguardTest` hook (see `App.svelte`).
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { makeProfile } from 'keel/test/playwright';
import { deleteOnlyProfile, fileAction, openSettings, expectNoProfile } from './app';
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('../fixtures/edge-cases.json', import.meta.url));

interface Device {
	page: Page;
	id: string;
	kind: 'pc' | 'phone';
}

async function openDevice(context: BrowserContext, id: string, kind: 'pc' | 'phone'): Promise<Device> {
	const page = await context.newPage();
	await page.goto('/');
	await expectNoProfile(page);
	return { page, id, kind };
}

/** Bridges already set up (they survive reloads) */
const bridged = new WeakSet<Page>();

/** Connects two devices' sync managers; messages go through the test runner (in order). */
async function connect(a: Device, b: Device) {
	const links: [Device, Device][] = [
		[a, b],
		[b, a],
	];
	for (const [from, to] of links) {
		if (bridged.has(from.page)) continue;
		bridged.add(from.page);
		await from.page.exposeBinding(`__sendTo_${to.id}`, async (_source, text: string) => {
			await to.page.evaluate(([peer, text]) => (window as never as { __receive: Record<string, (t: string) => void> }).__receive[peer]!(text), [from.id, text] as const);
		});
	}
	// a mailbox per connection first: messages arriving before the session is attached wait there
	for (const [self, peer] of links) {
		await self.page.evaluate((peer) => {
			const w = window as never as { __receive?: Record<string, (t: string) => void>; __inbox?: Record<string, string[]> };
			const inbox: string[] = ((w.__inbox ??= {})[peer] = []);
			(w.__receive ??= {})[peer] = (text) => void inbox.push(text);
		}, peer.id);
	}
	for (const [self, peer] of links) {
		await self.page.evaluate(
			({ self, peer }) => {
				const w = window as never as {
					__cashguardTest: {
						workspace: unknown;
						syncFormat: unknown;
						syncNames: unknown;
						SyncManager: new (...args: unknown[]) => { attach(c: unknown, phone: boolean): { receive(t: string): void; closed(): void } };
						notices: { info(t: string): void };
					};
					__receive?: Record<string, (t: string) => void>;
					__inbox?: Record<string, string[]>;
					__managers?: unknown[];
				} & Record<string, (t: string) => Promise<void>>;
				const { workspace, syncFormat, syncNames, SyncManager, notices } = w.__cashguardTest;
				const manager = new SyncManager(
					{ workspace, format: syncFormat, names: syncNames, report: (r: { peer: { name: string } }) => notices.info(`Synced with ${r.peer.name}.`) },
					() => ({ id: self.id, name: self.id, kind: self.kind }),
				);
				// messages are passed on one after the other, in order
				let chain = Promise.resolve();
				const connection = {
					peerId: peer.id,
					send: (text: string) => void (chain = chain.then(() => w[`__sendTo_${peer.id}`]!(text))),
					close: () => undefined,
				};
				(w.__managers ??= []).push(manager);
				const handlers = manager.attach(connection, peer.kind === 'phone');
				(w.__receive ??= {})[peer.id] = handlers.receive;
				for (const text of w.__inbox![peer.id]!.splice(0)) handlers.receive(text);
			},
			{ self: { id: self.id, kind: self.kind }, peer: { id: peer.id, kind: peer.kind } },
		);
	}
}

async function importFixture(page: Page) {
	const chooser = page.waitForEvent('filechooser');
	await fileAction(page, 'Import');
	await (await chooser).setFiles(FIXTURE);
	await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
	await expect(page.getByText('46 transactions')).toBeVisible();
}

async function addTransaction(page: Page, description: string) {
	await page.keyboard.press('n');
	await page.keyboard.type(description);
	await page.getByRole('dialog').getByLabel('Amount', { exact: true }).fill('1');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('dialog')).toBeHidden();
}

const row = (page: Page, text: string) => page.getByRole('option').filter({ hasText: text });

interface Dataset {
	id: string;
	name: string;
	renamedAt: number;
}

/** The device's data set (keel/workspace's `dataset`) */
const datasetOf = (page: Page) => page.evaluate(() => (window as never as { __cashguardTest: { workspace: { dataset: Dataset | null } } }).__cashguardTest.workspace.dataset);

/** What the device's latest sync manager says about a peer whose data set isn't related, or null */
const unrelated = (page: Page, peer: string) =>
	page.evaluate((peer) => (window as never as { __managers: { unrelated: Record<string, { theirs: Dataset; mine: Dataset }> }[] }).__managers.at(-1)!.unrelated[peer] ?? null, peer);

/** The profiles listed in Settings → Data (none while there's only one), then Settings closed */
async function profileNames(page: Page): Promise<string[]> {
	const settings = await openSettings(page, 'Data');
	// (one evaluate on the list: Playwright's evaluateAll/allTextContents over several elements in
	// the Settings dialog crashes Firefox's page)
	const list = settings.getByRole('list', { name: 'Profiles' });
	const names = (await list.count()) === 0 ? [] : await list.evaluate((ul) => [...ul.querySelectorAll('.name')].map((n) => n.textContent ?? ''));
	await page.keyboard.press('Escape');
	return names.sort();
}

/** Removes the data set from the stored workspace, as a version before data sets stored it */
async function storeWithoutDataset(page: Page) {
	await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('keyval-store');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const transaction = db.transaction('keyval', 'readwrite');
		const store = transaction.objectStore('keyval');
		const request = store.get('cashguard-workspace-v2');
		request.onsuccess = () => {
			const { dataset: _, ...value } = request.result as { dataset?: unknown };
			store.put(value, 'cashguard-workspace-v2');
		};
		await new Promise((resolve) => (transaction.oncomplete = resolve));
		db.close();
	});
	await page.reload();
}

test('two devices with data that never synced keep both: each gets the other’s as a profile of its own', async ({ browser }) => {
	const pcContext = await browser.newContext();
	const phoneContext = await browser.newContext();
	const pc = await openDevice(pcContext, 'pc-1', 'pc');
	const phone = await openDevice(phoneContext, 'phone-1', 'phone');
	await makeProfile(pc.page, 'pc-1');
	await importFixture(pc.page);
	await makeProfile(phone.page, 'phone-1');
	await addTransaction(phone.page, 'Bought on the phone');
	await connect(pc, phone);

	// nothing is merged: each shows its own, and lists the other's data as a second profile
	await expect.poll(() => profileNames(pc.page)).toEqual(['pc-1', 'phone-1']);
	await expect.poll(() => profileNames(phone.page)).toEqual(['pc-1', 'phone-1']);
	await expect(pc.page.getByText('46 transactions')).toBeVisible();
	await expect(phone.page.getByText('1 transaction', { exact: true })).toBeVisible();
	// the phone shows the PC's data
	const settings = await openSettings(phone.page, 'Data');
	await settings.getByRole('list', { name: 'Profiles' }).getByRole('button', { name: 'Show pc-1' }).click();
	await phone.page.keyboard.press('Escape');
	await expect(phone.page.getByText('46 transactions')).toBeVisible();

	await pcContext.close();
	await phoneContext.close();
});

test('a new device takes the PC’s data, then they sync additions, edits and deletions both ways, and keep their base across restarts', async ({ browser }) => {
	const pcContext = await browser.newContext();
	const phoneContext = await browser.newContext();
	const pc = await openDevice(pcContext, 'pc-1', 'pc');
	const phone = await openDevice(phoneContext, 'phone-1', 'phone');

	// (the phone has no profile: it gets the PC's)
	await makeProfile(pc.page);
	await importFixture(pc.page);
	await connect(pc, phone);
	await expect(phone.page.getByText('46 transactions')).toBeVisible();
	await expect(phone.page.getByRole('status')).toContainText('Synced with pc-1');
	expect((await datasetOf(phone.page))!.id).toBe((await datasetOf(pc.page))!.id);

	// an addition on the phone reaches the PC
	await addTransaction(phone.page, 'Bought on the phone');
	await expect(pc.page.getByText('47 transactions')).toBeVisible();

	// an edit on the phone reaches the PC
	await phone.page.getByRole('searchbox').fill('Bought on the phone');
	await phone.page.getByRole('listbox', { name: 'Transactions' }).focus();
	await phone.page.keyboard.press('j');
	await phone.page.keyboard.press('Enter');
	await phone.page.getByRole('dialog').getByLabel('Description').fill('Renamed on the phone');
	await phone.page.keyboard.press('Control+Enter');
	await pc.page.getByRole('searchbox').fill('Renamed on the phone');
	await expect(row(pc.page, 'Renamed on the phone')).toBeVisible();

	// a deletion on the PC reaches the phone
	await pc.page.getByRole('searchbox').fill('');
	await pc.page.getByRole('listbox', { name: 'Transactions' }).focus();
	await pc.page.keyboard.press('j');
	await pc.page.keyboard.press('Delete');
	await expect(pc.page.getByText('46 transactions')).toBeVisible();
	await phone.page.getByRole('searchbox').fill('');
	await expect(phone.page.getByText('46 transactions')).toBeVisible();

	// after a restart (offline meanwhile), a deletion on the phone still carries over: the base was stored
	await phone.page.reload();
	await pc.page.reload();
	await expect(phone.page.getByText('46 transactions')).toBeVisible();
	await phone.page.getByRole('listbox', { name: 'Transactions' }).focus();
	await phone.page.keyboard.press('j');
	await phone.page.keyboard.press('Delete');
	await expect(phone.page.getByText('45 transactions')).toBeVisible();
	await addTransaction(pc.page, 'Added on the PC while apart');
	await connect(pc, phone);
	await expect(pc.page.getByText('46 transactions')).toBeVisible();
	await expect(phone.page.getByText('46 transactions')).toBeVisible();
	await phone.page.getByRole('searchbox').fill('Added on the PC while apart');
	await expect(phone.page.getByText('1 match of 46')).toBeVisible();

	await pcContext.close();
	await phoneContext.close();
});

test('deleting the only profile on one device deletes it everywhere: after the next sync neither has a profile', async ({ browser }) => {
	const pcContext = await browser.newContext();
	const phoneContext = await browser.newContext();
	const pc = await openDevice(pcContext, 'pc-1', 'pc');
	const phone = await openDevice(phoneContext, 'phone-1', 'phone');
	await makeProfile(pc.page);
	await importFixture(pc.page);
	await connect(pc, phone);
	await expect(phone.page.getByText('46 transactions')).toBeVisible();

	// apart (restarted), the phone deletes its only profile
	await phone.page.reload();
	await pc.page.reload();
	await expect(phone.page.getByText('46 transactions')).toBeVisible();
	await deleteOnlyProfile(phone.page);
	await phone.page.keyboard.press('Escape');
	await expectNoProfile(phone.page);

	// connected again: the PC deletes it too (its only one: then it has none either), nothing comes back
	await connect(pc, phone);
	await expectNoProfile(pc.page);
	await expectNoProfile(phone.page);

	await pcContext.close();
	await phoneContext.close();
});

test('devices that synced before data sets existed get one at their next sync, and keep syncing without asking', async ({ browser }) => {
	const pcContext = await browser.newContext();
	const phoneContext = await browser.newContext();
	const pc = await openDevice(pcContext, 'pc-1', 'pc');
	const phone = await openDevice(phoneContext, 'phone-1', 'phone');
	await makeProfile(pc.page);
	await importFixture(pc.page);
	await connect(pc, phone);
	await expect(phone.page.getByText('46 transactions')).toBeVisible();

	// both updated from a version without data sets: their stored workspaces have none, but each
	// has a base for the other
	await storeWithoutDataset(pc.page);
	await storeWithoutDataset(phone.page);
	await expect(pc.page.getByText('46 transactions')).toBeVisible();
	await expect(phone.page.getByText('46 transactions')).toBeVisible();
	expect(await datasetOf(pc.page)).toBe(null);
	expect(await datasetOf(phone.page)).toBe(null);

	// both changed apart, then sync: no question, and one data set on both
	await addTransaction(pc.page, 'Added on the PC');
	await addTransaction(phone.page, 'Added on the phone');
	await connect(pc, phone);
	await expect(pc.page.getByText('48 transactions')).toBeVisible();
	await expect(phone.page.getByText('48 transactions')).toBeVisible();
	expect(await unrelated(pc.page, 'phone-1')).toBe(null);
	expect(await unrelated(phone.page, 'pc-1')).toBe(null);
	await expect.poll(async () => (await datasetOf(phone.page))?.id).toBe((await datasetOf(pc.page))?.id);
	expect(await datasetOf(pc.page)).not.toBe(null);

	await pcContext.close();
	await phoneContext.close();
});

test('a data set renamed in Settings keeps its name and passes it on at the next sync', async ({ browser }) => {
	const pcContext = await browser.newContext();
	const phoneContext = await browser.newContext();
	const pc = await openDevice(pcContext, 'pc-1', 'pc');
	const phone = await openDevice(phoneContext, 'phone-1', 'phone');
	await makeProfile(pc.page);
	await importFixture(pc.page);

	const settings = await openSettings(pc.page, 'Data');
	await settings.getByRole('textbox', { name: 'Profile', exact: true }).fill('Household');
	await settings.getByRole('button', { name: 'Rename' }).click();
	await expect.poll(async () => (await datasetOf(pc.page))?.name).toBe('Household');
	await pc.page.keyboard.press('Escape');
	await pc.page.reload();
	await expect((await openSettings(pc.page, 'Data')).getByRole('textbox', { name: 'Profile', exact: true })).toHaveValue('Household');
	await pc.page.keyboard.press('Escape');

	await connect(pc, phone);
	await expect(phone.page.getByText('46 transactions')).toBeVisible();
	await expect.poll(async () => (await datasetOf(phone.page))?.name).toBe('Household');

	await pcContext.close();
	await phoneContext.close();
});
