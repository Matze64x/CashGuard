<!--
	A transaction's link: the transactions linked with it, what each counts as (see core/links.ts),
	and a search to add more (nearest dates first). Each change is saved at once and can be undone
	(Mod+Z). The search is a combobox: type to narrow it, ↓/↑ choose, Enter adds.
-->
<script lang="ts">
	import { counted, linkedWith, linkTransactions, sumCents, unlinkTransaction, daysBetween, type Category, type Id, type Transaction } from '../core';
	import { attempt, Modal } from 'keel/ui';
	import { formatDate, formatEuro } from './display';
	import type { Workspace } from './workspace.svelte';

	let { workspace, id, onclose }: { workspace: Workspace; id: Id; onclose: () => void } = $props();

	const RESULTS = 8;

	const data = $derived(workspace.data);
	const self = $derived(data.transactions.find((t) => t.id === id));
	const members = $derived(linkedWith(data, id));
	const countedAmounts = $derived(new Map(counted(data.transactions).map((t) => [t.id, t.amount])));
	const categories = $derived(new Map<Id, Category>(data.categories.map((c) => [c.id, c])));

	let query = $state('');
	let active = $state(0);
	let failure = $state<string | null>(null);
	let busy = false;

	/** Searchable text of a transaction: what the list shows of it */
	const text = (t: Transaction) => `${t.description}\n${categories.get(t.categoryId)?.name ?? ''}\n${formatDate(t.date)}\n${formatEuro(t.amount)}`.toLocaleLowerCase();

	const results = $derived.by(() => {
		if (!self) return [];
		const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
		const inLink = new Set(members.map((t) => t.id));
		return data.transactions
			.filter((t) => t.id !== id && !inLink.has(t.id) && (words.length === 0 || words.every((w) => text(t).includes(w))))
			.map((t) => ({ t, distance: Math.abs(daysBetween(self.date, t.date)) }))
			.sort((a, b) => a.distance - b.distance)
			.slice(0, RESULTS)
			.map((r) => r.t);
	});

	/** What adding a transaction that's in another link does (see `linkTransactions`), or '' */
	const note = (t: Transaction) => (t.link === null || linkedWith(data, t.id).length === 0 ? '' : members.length > 0 ? 'leaves its link' : 'joins with its link');

	async function change(label: string, edit: Parameters<Workspace['edit']>[1]) {
		if (busy) return;
		busy = true;
		failure = null;
		await attempt((message) => void (failure = message), () => workspace.edit(label, edit));
		busy = false;
	}

	async function add(t: Transaction | undefined) {
		if (!t) return;
		await change(`Link “${t.description || 'transaction'}”`, (d, now) => linkTransactions(d, id, t.id, now));
		query = '';
		active = 0;
	}

	const remove = (t: Transaction) => change(`Unlink “${t.description || 'transaction'}”`, (d, now) => unlinkTransaction(d, t.id, now));

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown' && results.length > 0) {
			event.preventDefault();
			active = (active + 1) % results.length;
		} else if (event.key === 'ArrowUp' && results.length > 0) {
			event.preventDefault();
			active = active <= 0 ? results.length - 1 : active - 1;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			void add(results[active]);
		}
	}

	const amountClass = (amount: number) => (amount > 0 ? 'income' : amount < 0 ? 'expense' : '');
</script>

{#snippet line(t: Transaction)}
	<span class="date">{formatDate(t.date)}</span>
	<span class="description">{t.description || '—'}</span>
	<span class="category">{categories.get(t.categoryId)?.name ?? ''}</span>
	<span class="amount {amountClass(t.amount)}">{formatEuro(t.amount)}</span>
{/snippet}

<Modal title={`Link “${self?.description || 'transaction'}”`} {onclose} wide>
	{#if !self}
		<p>This transaction no longer exists.</p>
	{:else}
		{#if members.length > 0}
			<ul class="members" aria-label="Linked transactions">
				{#each members as t (t.id)}
					{@const share = countedAmounts.get(t.id) ?? t.amount}
					<li class="row" class:self={t.id === id}>
						{@render line(t)}
						<span class="counted">{share === t.amount ? '' : `counts ${formatEuro(share)}`}</span>
						<button type="button" class="unlink" aria-label={`Unlink “${t.description || formatDate(t.date)}”`} onclick={() => void remove(t)}>Unlink</button>
					</li>
				{/each}
			</ul>
			<p class="together">Together <strong class={amountClass(sumCents(members.map((t) => t.amount)))}>{formatEuro(sumCents(members.map((t) => t.amount)))}</strong></p>
		{:else}
			<p class="hint">Linked transactions count together: what they add up to is shared among the ones on its side, the others count as 0. Same-sign ones simply show their total.</p>
		{/if}

		<label for="link-search">Add a transaction</label>
		<!-- svelte-ignore a11y_autofocus -->
		<input
			id="link-search"
			type="search"
			autocomplete="off"
			placeholder="Search description, category, date, amount"
			role="combobox"
			aria-autocomplete="list"
			aria-expanded={results.length > 0}
			aria-controls="link-results"
			aria-activedescendant={results.length > 0 ? `link-result-${active}` : undefined}
			autofocus
			bind:value={query}
			oninput={() => (active = 0)}
			{onkeydown}
		/>
		<ul id="link-results" role="listbox" aria-label="Transactions to link">
			{#each results as t, i (t.id)}
				<li
					id={`link-result-${i}`}
					role="option"
					aria-selected={i === active}
					class="row result"
					class:active={i === active}
					onpointerdown={(e) => {
						// keep the focus in the search
						e.preventDefault();
						void add(t);
					}}
				>
					{@render line(t)}
					<span class="counted">{note(t)}</span>
				</li>
			{:else}
				<li class="none">Nothing matches.</li>
			{/each}
		</ul>

		{#if failure}<p class="error" role="alert">{failure}</p>{/if}
	{/if}
	<div class="buttons"><button type="button" class="primary" onclick={onclose}>Done</button></div>
</Modal>

<style>
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.row {
		display: grid;
		grid-template-columns: 6.5rem minmax(0, 1fr) minmax(0, 9rem) 7.5rem 7.5rem;
		grid-template-areas: 'date description category amount counted';
		gap: 0.25rem 0.75rem;
		align-items: baseline;
		padding: 0.4rem 0.5rem;
		border-radius: 0.4rem;
	}
	.members .row {
		grid-template-columns: 6.5rem minmax(0, 1fr) minmax(0, 9rem) 7.5rem 7.5rem auto;
		grid-template-areas: 'date description category amount counted unlink';
	}
	.self .description {
		font-weight: 600;
	}
	.date {
		grid-area: date;
		color: var(--muted);
		font-size: 0.9rem;
	}
	.description {
		grid-area: description;
		overflow-wrap: anywhere;
	}
	.category {
		grid-area: category;
		color: var(--muted);
		font-size: 0.9rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.amount,
	.counted {
		text-align: right;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.amount {
		grid-area: amount;
	}
	.counted {
		grid-area: counted;
		color: var(--muted);
		font-size: 0.85rem;
	}
	.unlink {
		grid-area: unlink;
	}
	.income {
		color: var(--positive);
	}
	.expense {
		color: var(--negative);
	}
	.together {
		text-align: right;
		margin: 0.5rem 0.5rem 1.25rem;
		font-variant-numeric: tabular-nums;
	}
	.hint {
		color: var(--muted);
		margin: 0 0 1rem;
	}
	label {
		display: block;
		color: var(--muted);
		margin-bottom: 0.25rem;
	}
	input {
		width: 100%;
	}
	#link-results {
		margin-top: 0.5rem;
		min-height: 10rem;
	}
	.result {
		cursor: pointer;
	}
	.result.active {
		background: var(--accent-soft);
	}
	@media (hover: hover) {
		.result:hover {
			background: var(--accent-soft);
		}
	}
	.none {
		color: var(--muted);
		padding: 0.4rem 0.5rem;
	}
	.error {
		color: var(--negative);
	}
	.buttons {
		display: flex;
		justify-content: flex-end;
		margin-top: 1rem;
	}
	@media (max-width: 40rem) {
		.row {
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas: 'description amount' 'date counted' 'category category';
		}
		.members .row {
			grid-template-columns: minmax(0, 1fr) auto auto;
			grid-template-areas: 'description amount unlink' 'date counted unlink' 'category category unlink';
		}
		.unlink {
			align-self: center;
		}
		.counted {
			font-size: 0.8rem;
		}
	}
</style>
