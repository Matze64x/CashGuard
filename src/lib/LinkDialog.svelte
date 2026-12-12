<!--
	A transaction's link: the transactions linked with it, what each counts as (see core/links.ts)
	and their weights, and a search to add more (nearest dates first). Each change is saved at once
	and can be undone (Mod+Z). The search is a combobox: type to narrow it, ↓/↑ choose, Enter adds.
	A result that's in another link says what adding it does (nothing happens unannounced).
-->
<script lang="ts">
	import { counted, daysBetween, formatWeight, linkedWith, linkTransactions, parseWeight, setWeight, sumCents, unlinkTransaction, type Category, type Id, type Transaction } from '../core';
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
	/** The changes still being saved: each waits for the one before (none is dropped) */
	let pending: Promise<unknown> = Promise.resolve();
	let search = $state<HTMLInputElement>();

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

	const name = (t: Transaction) => `“${t.description || formatDate(t.date)}”`;

	/** What adding a transaction that's in another link does (see `linkTransactions`), or '' */
	function note(t: Transaction): string {
		const others = linkedWith(data, t.id).filter((x) => x.id !== t.id);
		if (others.length === 0) return '';
		const names = `${name(others[0]!)}${others.length > 1 ? ` and ${others.length - 1} more` : ''}`;
		return members.length > 0 ? `Moves out of its link with ${names}` : `Linked with ${names}: adding joins them`;
	}

	/** Whether a member shares the link's net (has its sign): only for those a weight matters */
	const net = $derived(sumCents(members.map((t) => t.amount)));
	const sharing = (t: Transaction) => (net < 0 ? t.amount < 0 : net > 0 && t.amount > 0);

	/** Whether the link shares by weight (see core/links.ts): then an empty weight means 1 */
	const weighted = $derived(members.some((t) => sharing(t) && t.weight !== null));
	/** Whether anything is netted: only then do weights matter */
	const mixed = $derived(members.some((t) => t.amount !== 0 && !sharing(t)));

	async function changeWeight(t: Transaction, input: HTMLInputElement) {
		const text = input.value.trim();
		const weight = text === '' ? null : parseWeight(text);
		if (weight === null && text !== '') {
			failure = 'Enter a weight like 0,5 (0 or more, up to 4 decimal places).';
			return;
		}
		await change(`Weight of ${name(t)}`, (d, now) => setWeight(d, t.id, weight, now));
	}

	/**
	 * Saves a change after the ones before it (e.g. a weight saved as its field loses the focus to a
	 * click on Unlink: both happen). A repeated one (a second Enter) changes nothing the second time.
	 */
	function change(label: string, edit: Parameters<Workspace['edit']>[1]): Promise<unknown> {
		pending = pending.then(() => {
			failure = null;
			return attempt((message) => void (failure = message), () => workspace.edit(label, edit));
		});
		return pending;
	}

	async function add(t: Transaction | undefined) {
		if (!t) return;
		// (cleared at once: what's typed while it saves is the next search)
		query = '';
		active = 0;
		await change(`Link “${t.description || 'transaction'}”`, (d, now) => linkTransactions(d, id, t.id, now));
	}

	async function remove(t: Transaction) {
		// (its button goes away with the row: the focus goes on to the search)
		search?.focus();
		await change(`Unlink “${t.description || 'transaction'}”`, (d, now) => unlinkTransaction(d, t.id, now));
	}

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
	<span class="description">
		{t.description || '—'}
		{#if categories.get(t.categoryId)}<span class="category">{categories.get(t.categoryId)?.name}</span>{/if}
	</span>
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
						{#if (mixed && sharing(t)) || t.weight !== null}<input
							class="weight"
							type="text"
							inputmode="decimal"
							autocomplete="off"
							aria-label={`Weight of ${name(t)}`}
							placeholder={weighted ? '1' : 'Weight'}
							value={t.weight === null ? '' : formatWeight(t.weight).replace('.', ',')}
							onchange={(e) => void changeWeight(t, e.currentTarget)}
						/>{/if}
						<button type="button" class="unlink" aria-label={`Unlink “${t.description || formatDate(t.date)}”`} onclick={() => void remove(t)}>Unlink</button>
					</li>
				{/each}
			</ul>
			<p class="together">Together <strong class={amountClass(sumCents(members.map((t) => t.amount)))}>{formatEuro(sumCents(members.map((t) => t.amount)))}</strong></p>
			<p class="hint">
				{!mixed
					? 'All the same sign: nothing is netted, the link shows their total.'
					: weighted
						? 'Shared by weight (an empty one counts as 1).'
						: 'Shared by amount. Give one a weight to share by weight instead, e.g. 0 for a returned item.'}
			</p>
		{:else}
			<p class="hint">Linked transactions count together: what they add up to is shared among the ones on its side, the others count as 0. Same-sign ones simply show their total.</p>
		{/if}

		<label for="link-search">Add a transaction</label>
		<!-- svelte-ignore a11y_autofocus -->
		<input
			id="link-search"
			bind:this={search}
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
				<!-- (the keys are the search field's: ↓/↑ choose, Enter adds) -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id={`link-result-${i}`}
					role="option"
					aria-selected={i === active}
					class="row result"
					class:active={i === active}
					onmousedown={(e) => {
						// keep the focus in the search (a click, not the press: a swipe that starts here scrolls)
						e.preventDefault();
					}}
					onclick={() => void add(t)}
				>
					{@render line(t)}
					{#if note(t)}<span class="note">{note(t)}</span>{/if}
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
		grid-template-columns: 6.5rem minmax(0, 1fr) 7.5rem;
		grid-template-areas: 'date description amount' '. note note';
		gap: 0.1rem 0.75rem;
		align-items: baseline;
		padding: 0.4rem 0.5rem;
		border-radius: 0.4rem;
	}
	.members .row {
		grid-template-columns: 6.5rem minmax(0, 1fr) 7.5rem 7.5rem 4.5rem auto;
		grid-template-areas: 'date description amount counted weight unlink';
		align-items: center;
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
		display: block;
		color: var(--muted);
		font-size: 0.85rem;
		font-weight: normal;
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
	.note {
		grid-area: note;
		color: var(--muted);
		font-size: 0.85rem;
	}
	.weight {
		grid-area: weight;
		width: 100%;
		min-width: 0;
		text-align: right;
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
		margin: 0.5rem 0.5rem 0.25rem;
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
			grid-template-areas: 'description amount' 'date date' 'note note';
		}
		.members .row {
			grid-template-columns: minmax(0, 1fr) auto 5.5rem;
			grid-template-areas: 'description amount weight' 'date counted unlink';
			gap: 0.4rem 0.75rem;
		}
		.unlink {
			width: 100%;
		}
		.counted {
			font-size: 0.8rem;
		}
	}
</style>
