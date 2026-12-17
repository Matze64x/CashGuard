<script lang="ts">
	import { AppHeader, errorMessage, NoticeMessage, Notices, notices, ShortcutHelp, shortcuts, UndoImportNotice } from 'keel/ui';
	import { tick } from 'svelte';
	import { clock } from './lib/clock.svelte';
	import DueInbox from './lib/DueInbox.svelte';
	import ManageView from './lib/ManageView.svelte';
	import { DATE_STYLES, dueList, formatDateAs, syncFormat, today, type ChangeSummary, type DateStyle, type RecurringDraft, type UtcSeconds } from './core';
	import ExploreView from './lib/ExploreView.svelte';
	import ImportDialog from './lib/ImportDialog.svelte';
	import { SyncManager, SyncSwitch, type SyncReport } from 'keel/sync';
	import { startSync, syncNames } from './lib/sync';
	import { NoProfile, SettingsDialog } from 'keel/settings';
	import { formatDay } from './lib/display';
	import TransactionsView from './lib/TransactionsView.svelte';
	import { settings } from './lib/settings.svelte';
	import { keelSettings } from './lib/keel-settings';
	import { describeChanges } from './keel-module';
	import { updates } from './lib/updates.svelte';
	import { Workspace, type ImportCandidate } from './lib/workspace.svelte';

	const SECTIONS = [
		{ id: 'transactions', label: 'Transactions', keys: 'g t' },
		{ id: 'explore', label: 'Explore', keys: 'g e' },
		{ id: 'manage', label: 'Manage', keys: 'g m' },
	] as const;
	let section = $state<(typeof SECTIONS)[number]['id']>('transactions');

	const workspace = new Workspace();

	/** What a sync brought in, e.g. "Synced with Desktop. Transactions: 3 added, 1 changed." */
	function reportSync(report: SyncReport<ChangeSummary>) {
		notices.info(`Synced with ${report.peer.name}. ${describeChanges(report.changes)}`);
	}
	const sync = startSync(workspace, reportSync);

	// end-to-end tests drive the sync through this (dev builds only; removed from production builds)
	if (import.meta.env.DEV || import.meta.env.VITE_E2E) Object.assign(window, { __cashguardTest: { workspace, SyncManager, syncFormat, syncNames, notices, sync } });
	let loadError = $state<string | null>(null);
	// Keel's settings (Updates, backup file) first: the workspace and the updates read them at their start
	const keelSettingsLoaded = keelSettings.load();
	$effect(() => {
		const stop = keelSettingsLoaded
			.then(() => workspace.start())
			.then(async (stopWorkspace) => {
				// syncing starts once the data is loaded (the desktop's Rust side failing shows in
				// `sync.problem`; a phone's or browser's start still throws if its storage fails)
				const stopSync = await sync.start().catch((e: unknown) => {
					notices.error(`Syncing can’t start: ${errorMessage(e)}`);
					return () => {};
				});
				return () => {
					stopSync();
					stopWorkspace();
				};
			})
			.catch((e: unknown) => {
				loadError = errorMessage(e);
				return () => {};
			});
		return () => void stop.then((f) => f());
	});

	// the installed web app: its service worker, and new versions (see updates.svelte.ts)
	$effect(() => {
		// ("Update" restarts the desktop app without its close handler: the backup is written first)
		const stop = keelSettingsLoaded.then(() => updates.start(() => workspace.settled().then(() => workspace.flushBackup())));
		return () => void stop.then((f) => f());
	});
	/** "New version available" was closed (until the next start) */
	let updateDismissed = $state(false);

	// raw: a proxy would break the identity check of `candidate.from` in the workspace
	let candidate = $state.raw<ImportCandidate | null>(null);
	function closeDialog() {
		candidate = null;
	}
	// another tab changed the data: a planned import is based on old data, so drop it
	$effect(() => {
		void workspace.revision;
		candidate = null;
	});

	/** `undo`: offer to undo the last edit (e.g. after deleting) */
	/** `undo`: offer to undo the last change (e.g. after deleting) */
	function notify(text: string, undo = false) {
		notices.info(text, undo);
	}

	let settingsOpen = $state(false);

	// recurring transactions that are due, entered in the inbox (d)
	const due = $derived(workspace.ready ? dueList(workspace.data, clock.today) : []);
	const dueCount = $derived(due.reduce((n, d) => n + d.dates.length, 0));
	/** The count to show: with a "+" if some template lists only part of its due ones */
	const dueLabel = $derived(`${dueCount}${due.some((d) => d.more) ? '+' : ''}`);
	let inboxOpen = $state(false);
	async function closeInbox() {
		inboxOpen = false;
		await tick();
		// the button that opened it may be gone (nothing due any more): then the shown list
		if (document.activeElement === document.body || document.activeElement === null)
			document.querySelector<HTMLElement>('main > div:not([hidden]) [role="listbox"]')?.focus({ preventScroll: true });
	}
	let manageView = $state<ManageView>();
	/** "Make recurring" on a transaction: a new template in the Manage tab */
	function makeRecurring(draft: RecurringDraft) {
		section = 'manage';
		manageView?.newRecurring(draft);
	}

	function undo() {
		void run(async () => {
			const label = await workspace.undo();
			return label ? `Undone: ${label}` : 'Nothing to undo.';
		});
	}

	function redo() {
		void run(async () => {
			const label = await workspace.redo();
			return label ? `Redone: ${label}` : 'Nothing to redo.';
		});
	}

	$effect(() => {
		window.addEventListener('keydown', shortcuts.handle);
		return () => window.removeEventListener('keydown', shortcuts.handle);
	});

	$effect(() =>
		shortcuts.add([
			// also in dialogs (outside text fields), so the help can show e.g. the editor's keys
			{ keys: ['?'], description: 'Show the keyboard shortcuts', group: 'General', inDialog: true, when: () => !shortcuts.helpOpen, run: () => (shortcuts.helpOpen = true) },
			{ keys: ['Mod+z'], description: 'Undo the last change', group: 'General', when: () => !busy && workspace.hasProfile, run: undo },
			{ keys: ['Mod+Shift+z', 'Mod+y'], description: 'Redo', group: 'General', when: () => !busy && workspace.hasProfile, run: redo },
			{ keys: ['Mod+,'], description: 'Settings', group: 'General', inFields: true, run: () => (settingsOpen = true) },
			{ keys: ['d'], description: 'Enter the due recurring transactions', group: 'General', when: () => !busy && workspace.hasProfile && dueCount > 0, run: () => (inboxOpen = true) },
			...SECTIONS.map((s) => ({ keys: [s.keys], description: `Go to ${s.label.toLowerCase()}`, group: 'General', run: () => (section = s.id) })),
			{ keys: ['Mod+o'], description: 'Import a file', group: 'File', inFields: true, when: () => !busy && workspace.ready, run: importFile },
			{ keys: ['Mod+s'], description: 'Export the file', group: 'File', inFields: true, when: () => !busy && workspace.hasProfile, run: exportFile },
		]),
	);

	let runs = 0;
	/** The run whose message is shown (0: none of them) */
	let shownBy = 0;
	/** Runs an action and shows a failure instead of losing it in the console. */
	async function run(action: () => Promise<string | null>) {
		const id = ++runs;
		try {
			const text = await action();
			// an action that finishes late (e.g. opening a file still sets up watching it) must not
			// replace or clear the message of one started after it; errors always show
			if (id < shownBy) return;
			if (text) notices.info(text);
			else notices.clearInfo();
			shownBy = text ? id : 0;
		} catch (e) {
			notices.error(`Something went wrong: ${errorMessage(e)}`);
		}
	}

	let fileInput: HTMLInputElement;

	function onFileChosen() {
		const file = fileInput.files?.[0];
		fileInput.value = ''; // so choosing the same file again triggers a change too
		if (file) {
			void run(async () => {
				candidate = await workspace.planImportFile(file.name, await file.text());
				return null;
			});
		}
	}

	/** The browser picks the file with the file input; the desktop app with its own dialog */
	function importFile() {
		if (!workspace.isDesktop) return fileInput.click();
		void run(async () => {
			candidate = await workspace.chooseImport();
			return null;
		});
	}

	function applyImport(name: 'here' | 'file') {
		const chosen = candidate;
		closeDialog();
		if (chosen?.ok) {
			void run(async () => {
				await workspace.applyImport(chosen, { name });
				// (the banner says so and offers Undo import: UndoImportNotice)
				return null;
			});
		}
	}

	function exportFile() {
		// no await before exportFile: browsers only allow sharing/downloading directly after a click
		void run(async () =>
			(await workspace.exportFile()) ? 'Exported.' : null,
		);
	}

	const busy = $derived(!workspace.ready || loadError !== null);
</script>

<!-- iOS grays out files for a strict filter on some versions, so text files are allowed too -->
<input type="file" accept=".json,application/json,text/plain" hidden bind:this={fileInput} onchange={onFileChosen} />

<AppHeader
	title="CashGuard"
	tabs={SECTIONS.map((s) => ({ id: s.id, label: s.label, keys: s.keys, badge: s.id === 'manage' && dueCount > 0 ? dueLabel : undefined, badgeLabel: 'due' }))}
	current={section}
	ontab={(id) => (section = id as typeof section)}
	onhelp={() => (shortcuts.helpOpen = true)}
	onsettings={() => (settingsOpen = true)}
	settingsKeys="Mod+,"
>
	{#snippet tools()}<SyncSwitch {sync} />{/snippet}
</AppHeader>

<main class:wide={section === 'explore'}>

	{#if loadError}
		<p class="notice error" role="alert">Your data can't be loaded: {loadError}{workspace.unreadable ? ' To start over, clear it in Settings.' : ''}</p>
	{:else if workspace.ready && !workspace.hasProfile}
		<!-- (data is always in a profile: a new install or one whose last profile was deleted makes one, or syncs) -->
		<NoProfile {workspace} onimport={importFile} />
	{:else if workspace.ready}
		<!-- each view stays mounted (keeps its selection and search); only the shown one is active -->
		<div hidden={section !== 'transactions'}>
			<TransactionsView
				{workspace}
				active={section === 'transactions'}
				{notify}
				onshowaccounts={() => (section = 'manage')}
				{dueCount}
				{dueLabel}
				onreviewdue={() => (inboxOpen = true)}
				onmakerecurring={makeRecurring}
			/>
		</div>
		<div hidden={section !== 'explore'}>
			<ExploreView {workspace} active={section === 'explore'} onshowtransactions={() => (section = 'transactions')} />
		</div>
		<div hidden={section !== 'manage'}>
			<ManageView bind:this={manageView} {workspace} active={section === 'manage'} {notify} onreviewdue={() => (inboxOpen = true)} />
		</div>
	{/if}
</main>

<Notices undo={{ available: !!workspace.undoLabel, run: undo, keys: 'Mod+z' }}>
	<UndoImportNotice {workspace} />
	{#if workspace.backupError}
		<NoticeMessage error ondismiss={() => (workspace.backupError = null)}>The backup file couldn't be written: {workspace.backupError} It's tried again with the next change.</NoticeMessage>
	{/if}
	<!-- (not while Settings is open: it has its own Update button, and the notice would show in it) -->
	{#if updates.available && !updates.manual && keelSettings.updates === 'ask' && !updateDismissed && !settingsOpen}
		<!-- (with why the last Update failed: else it would only turn back into "Update") -->
		<NoticeMessage error={!!updates.failure} ondismiss={() => (updateDismissed = true)}>
			New version available.{#if updates.failure}
				{updates.failure}{/if}
			{#snippet actions()}
				<button class="link" disabled={updates.busy} onclick={() => void updates.apply()}>{updates.updating ? 'Updating…' : 'Update'}</button>
			{/snippet}
		</NoticeMessage>
	{/if}
</Notices>

{#if shortcuts.helpOpen}
	<ShortcutHelp onclose={() => (shortcuts.helpOpen = false)} />
{/if}

{#if inboxOpen}
	<DueInbox {workspace} {notify} onclose={() => void closeInbox()} />
{/if}

{#if settingsOpen}
	<SettingsDialog
		bind:theme={() => settings.theme, (v) => (settings.theme = v)}
		{workspace}
		{sync}
		{updates}
		formatDate={(ms) => formatDay(Math.floor(ms / 1000) as UtcSeconds)}
		{busy}
		loadFailed={workspace.unreadable}
		clears="all transactions, categories, accounts and recurring transactions"
		onimport={() => {
			settingsOpen = false;
			importFile();
		}}
		onexport={() => {
			settingsOpen = false;
			exportFile();
		}}
		onclear={() => {
			// (only for data that can't be read, which nothing was started on: start again, on the cleared data)
			settingsOpen = false;
			void run(async () => {
				await workspace.clear();
				location.reload();
				return null;
			});
		}}
		onclose={() => (settingsOpen = false)}
	>
		{#snippet appearance()}
			{@const sample = today()}
			<label for="date-style">Date format</label>
			<select id="date-style" value={settings.dateStyle} onchange={(e) => (settings.dateStyle = e.currentTarget.value as DateStyle)}>
				{#each DATE_STYLES as style (style)}
					<option value={style}>{style} ({formatDateAs(sample, style)})</option>
				{/each}
			</select>
		{/snippet}
	</SettingsDialog>
{/if}

{#if candidate}
	<ImportDialog {candidate} onapply={applyImport} onclose={closeDialog} />
{/if}

<style>
	/* lists read best narrow; Explore's charts and side-by-side panels use a laptop's width */
	main {
		max-width: 60rem;
		margin: 0 auto;
		padding: 0 env(safe-area-inset-right) calc(5rem + env(safe-area-inset-bottom)) env(safe-area-inset-left);
	}
	main.wide {
		max-width: 120rem;
	}
	.notice {
		margin: 0.75rem 0.75rem 0;
		padding: 0.5rem 0.75rem;
		border-radius: 0.5rem;
		background: var(--accent-soft);
	}
	.notice.error {
		background: none;
		border: 1px solid var(--negative);
		color: var(--negative);
	}
</style>
