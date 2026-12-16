<script lang="ts">
	import type { ChangeCounts, ConflictReason, ImportWarning, MergeResult, Transaction } from '../core';
	import { formatDate, formatEuro, plural } from './display';
	import { Modal } from 'keel/ui';
	import type { ImportCandidate } from './workspace.svelte';

	let { candidate, onapply, onclose }: { candidate: ImportCandidate; onapply: (name: 'here' | 'file') => void; onclose: () => void } = $props();

	/** The profile's name after the import: the one here or the file's (only when they differ) */
	let keepName = $state<'here' | 'file'>('here');

	const REASONS: Record<ConflictReason, string> = {
		'changed-on-both-sides': 'changed on both sides; the later change is kept',
		'deleted-and-changed': 'deleted on one side, changed on the other; it is kept',
		'deleted-category-in-use': 'deleted but still used; it is kept',
		'left-alone-in-link': 'is no longer linked with anything: the other side changed its link',
	};

	const WARNINGS: Record<ImportWarning, string> = {
		'unrelated-file': 'This file has nothing in common with your data. Is it the right one?',
	};

	function describe(counts: ChangeCounts, what: string): string | null {
		const parts = [
			counts.added && `${counts.added} added`,
			counts.changed && `${counts.changed} changed`,
			counts.deleted && `${counts.deleted} removed`,
		].filter(Boolean);
		return parts.length ? `${what}: ${parts.join(', ')}` : null;
	}

	function describeTransaction(t: Transaction): string {
		return t.description ? `“${t.description}”` : `of ${formatDate(t.date)} (${formatEuro(t.amount)})`;
	}

	function conflictLines(conflicts: MergeResult['conflicts']) {
		return [
			...conflicts.transactions.map((c) => `Transaction ${describeTransaction(c.kept)} ${REASONS[c.reason]}`),
			...conflicts.categories.map((c) => `Category “${c.kept.name}” ${REASONS[c.reason]}`),
			...conflicts.accounts.map((c) => `Account “${c.kept.name}” ${REASONS[c.reason]}`),
			...conflicts.recurring.map((c) => `Recurring transaction “${c.kept.description}” ${REASONS[c.reason]}`),
		];
	}

	const changes = $derived.by(() => {
		if (!candidate.ok) return [];
		const c = candidate.plan.changes;
		return [describe(c.transactions, 'Transactions'), describe(c.categories, 'Categories'), describe(c.accounts, 'Accounts'), describe(c.recurring, 'Recurring transactions')].filter(
			(x) => x !== null,
		);
	});
	const conflicts = $derived(candidate.ok ? conflictLines(candidate.plan.merge.conflicts) : []);
	const warnings = $derived(candidate.ok ? candidate.plan.warnings.map((w) => WARNINGS[w]) : []);
</script>

<Modal title={`Import “${candidate.fileName}”`} {onclose}>
	{#if !candidate.ok}
		<p class="error">The file can't be imported:</p>
		<ul class="issues">
			{#each candidate.errors.slice(0, 20) as issue, i (i)}
				<li><code>{issue.path || 'file'}</code> {issue.message}</li>
			{/each}
			{#if candidate.errors.length > 20}<li>… and {candidate.errors.length - 20} more</li>{/if}
		</ul>
		<div class="buttons">
			<!-- svelte-ignore a11y_autofocus -->
			<button onclick={onclose} autofocus>OK</button>
		</div>
	{:else}
		{#if candidate.profile}
			{@const into = candidate.profile}
			<p class="target">{into.pid === null ? 'Into a new profile' : 'Merge into'} “{into.name}”</p>
			{#if into.nameInFile}
				<div class="names" role="radiogroup" aria-label="Profile name">
					<span>Profile name</span>
					<label><input type="radio" name="keep-name" value="here" bind:group={keepName} /> {into.name}</label>
					<label><input type="radio" name="keep-name" value="file" bind:group={keepName} /> {into.nameInFile}</label>
				</div>
			{/if}
		{/if}
		{#each warnings as warning (warning)}
			<p class="warning" role="alert">{warning}</p>
		{/each}
		{#if changes.length === 0}
			<p>Nothing new in this file.</p>
		{:else}
			<p>Importing (nothing is removed):</p>
			<ul>
				{#each changes as line (line)}<li>{line}</li>{/each}
			</ul>
		{/if}
		{#if conflicts.length > 0}
			<p>{plural(conflicts.length, 'conflict')}, resolved automatically:</p>
			<ul class="issues">
				{#each conflicts as line, i (i)}<li>{line}</li>{/each}
			</ul>
		{/if}
		{#if candidate.warnings.length > 0}
			<details>
				<summary>{plural(candidate.warnings.length, 'note')} about the file</summary>
				<ul class="issues">
					{#each candidate.warnings as issue, i (i)}<li><code>{issue.path}</code> {issue.message}</li>{/each}
				</ul>
			</details>
		{/if}
		<p class="hint">You can undo the import afterwards.</p>
		<div class="buttons">
			<!-- with warnings, canceling is the suggested action (and has the focus) -->
			<!-- svelte-ignore a11y_autofocus -->
			<button class:primary={warnings.length > 0} onclick={onclose} autofocus>Cancel</button>
			<button class:primary={warnings.length === 0} class:danger={warnings.length > 0} onclick={() => onapply(keepName)}>Import</button>
		</div>
	{/if}
</Modal>

<style>
	.issues {
		max-height: 40vh;
		overflow: auto;
		font-size: 0.9rem;
	}
	.target {
		font-weight: 600;
	}
	.names {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		margin-bottom: 1rem;
	}
	.names span {
		color: var(--muted);
	}
	.names label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.names input {
		flex: none;
		margin: 0;
	}
	.error {
		color: var(--negative);
	}
	.warning {
		padding: 0.5rem 0.75rem;
		border-radius: 0.5rem;
		border: 1px solid var(--warning);
		color: var(--warning);
	}
	.hint {
		font-size: 0.85rem;
		color: var(--muted);
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 0.5rem;
	}
	.danger {
		color: var(--negative);
	}
</style>
