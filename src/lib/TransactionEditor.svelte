<!--
	Create or edit a transaction. Fully keyboard operable:
	Tab through the fields, Enter or Mod+Enter saves, Mod+Shift+Enter saves and starts the next one,
	Esc cancels. A new transaction can also update an account's balance by its amount (the account
	choice is remembered per device). An existing one can be made recurring (a template like it,
	from the next month on) and linked with others (it says what it counts as then).
-->
<script lang="ts">
	import {
		addCents,
		addDays,
		lastUseOf,
		MAX_YEAR,
		MIN_YEAR,
		NO_CATEGORY,
		type Account,
		type CashGuardData,
		type Cents,
		type CivilDate,
		type Id,
		type RecurringDraft,
		type TransactionDraft,
	} from '../core';
	import { clock } from './clock.svelte';
	import { formatEuro } from './display';
	import { findAccount, settings } from './settings.svelte';
	import { displayKeys, Modal, shortcuts } from 'keel/ui';
	import AmountInput from './ui/AmountInput.svelte';
	import DateInput from './ui/DateInput.svelte';
	import CategoryPicker from './ui/CategoryPicker.svelte';
	import DescriptionInput from './ui/DescriptionInput.svelte';

	let {
		data,
		initial,
		title,
		isNew,
		onsave,
		onclose,
		onmakerecurring,
		ondelete,
		oncopy,
		onlink,
		linked = null,
		failure = null,
	}: {
		data: CashGuardData;
		initial: TransactionDraft;
		title: string;
		/** A new transaction: may be prefilled from others, and can update an account balance */
		isNew: boolean;
		/**
		 * `another`: the user wants to enter the next transaction right away. `account`: the account
		 * whose balance should change by the transaction's amount.
		 */
		onsave: (draft: TransactionDraft, another: boolean, account: Account | null) => void;
		onclose: () => void;
		/** Offered for an existing transaction: a recurring transaction like it (`edited`: the transaction as in the form, to save first) */
		onmakerecurring?: (template: RecurringDraft, edited: TransactionDraft) => void;
		/** Offered for an existing transaction: deletes it (as stored, not as in the form) */
		ondelete?: () => void;
		/** Offered for an existing transaction: a new one like it */
		oncopy?: () => void;
		/** Offered for an existing transaction: its links (`edited`: the transaction as in the form, to save first) */
		onlink?: (edited: TransactionDraft) => void;
		/** For a linked transaction: how many others it's linked with, and what it counts as */
		linked?: { others: number; counted: Cents } | null;
		/** Why saving failed, shown in the form */
		failure?: string | null;
	} = $props();

	/**
	 * A template like this transaction: monthly on its day, starting the day after it (so it isn't
	 * due again), or today if that's later (an old transaction mustn't make every month since due)
	 */
	function makeRecurring() {
		error = null;
		const edited = draft();
		if (!onmakerecurring || !date || !edited) return;
		let start = date;
		try {
			start = addDays(date, 1);
		} catch {
			// the very last supported day: then it starts there
		}
		if (start < clock.today) start = clock.today;
		const template: RecurringDraft = {
			description: description.trim(),
			categoryId,
			amount,
			accountId: null,
			schedule: { unit: 'month', every: 1, days: [Number(date.slice(8))] },
			start,
			end: null,
		};
		onmakerecurring(template, edited);
	}

	// the form keeps its own copy; `initial` only seeds it
	// svelte-ignore state_referenced_locally
	const start = initial;
	let date = $state<CivilDate | null>(start.date);
	let description = $state(start.description);
	let categoryId = $state<Id>(start.categoryId);
	// an empty new transaction starts without an amount, so it has to be entered
	// svelte-ignore state_referenced_locally
	const blank = isNew && start.description === '' && start.amount === 0;
	let amount = $state<Cents | null>(blank ? null : start.amount);
	let error = $state<string | null>(null);

	const categories = $derived([...data.categories].sort((a, b) => a.name.localeCompare(b.name)));

	// the remembered account, if it still exists ('': don't update a balance)
	// svelte-ignore state_referenced_locally
	let accountId = $state<Id | ''>((isNew && findAccount(data.accounts, settings.balanceAccount)?.id) || '');
	const account = $derived(data.accounts.find((a) => a.id === accountId));

	/** Fill in category and amount of a new transaction from the last time this description was used. */
	function prefill(picked: string) {
		if (!isNew) return;
		const last = lastUseOf(data, picked);
		if (!last) return;
		if (categoryId === NO_CATEGORY) categoryId = last.categoryId;
		if (amount === null) amount = last.amount;
	}

	function link() {
		error = null;
		const edited = draft();
		if (edited) onlink?.(edited);
	}

	function save(another: boolean) {
		error = null;
		const result = draft();
		if (!result) return;
		if (isNew) settings.balanceAccount = account?.id ?? null;
		onsave(result, another, account ?? null);
	}

	/** The form's transaction, or null after showing what's missing */
	function draft(): TransactionDraft | null {
		const fail = (message: string) => ((error = message), null);
		const day = date;
		if (!day) return fail(`Enter a valid date between ${MIN_YEAR} and ${MAX_YEAR}.`);
		if (amount === null) return fail('Enter an amount.');
		return { date: day, description: description.trim(), categoryId, amount };
	}

	$effect(() =>
		shortcuts.add([
			{ keys: ['Mod+Enter'], description: 'Save', group: 'Transaction editor', inFields: true, inDialog: true, run: () => save(false) },
			{ keys: ['Mod+Shift+Enter'], description: 'Save and add another', group: 'Transaction editor', inFields: true, inDialog: true, run: () => save(true) },
		]),
	);
</script>

<Modal closeButton {title} {onclose}>
	<form
		novalidate
		onsubmit={(e) => {
			e.preventDefault();
			save(false);
		}}
	>
		<div class="fields">
			<label for="tx-description">Description</label>
			<DescriptionInput id="tx-description" bind:value={description} {data} autofocus onpick={prefill} />

			<label for="tx-date">Date</label>
			<DateInput id="tx-date" bind:value={date} />

			<label for="tx-category">Category</label>
			<CategoryPicker id="tx-category" bind:value={categoryId} {categories} />

			<label for="tx-amount">Amount</label>
			<AmountInput id="tx-amount" bind:value={amount} />

			{#if isNew && data.accounts.length > 0}
				<label for="tx-account">Account</label>
				<div class="account">
					<select id="tx-account" bind:value={accountId}>
						<option value="">Don't update a balance</option>
						{#each data.accounts as a (a.id)}<option value={a.id}>{a.name || '(unnamed)'}</option>{/each}
					</select>
					{#if account}
						<span class="balance" aria-live="polite">
							{formatEuro(account.amount)} → {amount === null ? '…' : formatEuro(addCents(account.amount, amount))}
						</span>
					{/if}
				</div>
			{/if}
		</div>

		{#if linked}
			<p class="linked">Linked with {linked.others === 1 ? 'one other transaction' : `${linked.others} other transactions`}: counts as {formatEuro(linked.counted)}.</p>
		{/if}

		{#if error ?? failure}<p class="error" role="alert">{error ?? failure}</p>{/if}

		<div class="buttons">
			{#if ondelete || oncopy || onmakerecurring || onlink}
				<div class="item-actions">
					{#if ondelete}<button type="button" class="danger" onclick={ondelete}>Delete</button>{/if}
					{#if oncopy}<button type="button" onclick={oncopy}>Copy</button>{/if}
					{#if onmakerecurring}<button type="button" onclick={makeRecurring}>Make recurring…</button>{/if}
					{#if onlink}<button type="button" onclick={link} title="l">{linked ? 'Links…' : 'Link…'}</button>{/if}
				</div>
			{/if}
			<div class="main-actions">
				<button type="button" onclick={onclose}>Cancel</button>
				<!-- (not on phones: three buttons don't fit in one row there, and Save + New does the same) -->
				<button type="button" class="add-another" onclick={() => save(true)} title={displayKeys('Mod+Shift+Enter')}>Save and add another</button>
				<button type="submit" class="primary" title={`Enter or ${displayKeys('Mod+Enter')}`}>Save</button>
			</div>
		</div>
	</form>
</Modal>

<style>
	@media (max-width: 40rem) {
		.add-another {
			display: none;
		}
	}
	.fields {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.75rem 1rem;
		align-items: center;
	}
	label {
		color: var(--muted);
	}
	.account {
		display: grid;
		gap: 0.25rem;
	}
	.balance {
		color: var(--muted);
		font-size: 0.85rem;
		font-variant-numeric: tabular-nums;
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.buttons {
		justify-content: flex-end;
		margin-top: 1.25rem;
		/* a form taller than the screen scrolls, the buttons stay in reach */
		position: sticky;
		bottom: -1.25rem;
		padding: 0.75rem 0 1.25rem;
		margin-bottom: -1.25rem;
		background: var(--surface);
	}
	.linked {
		margin: 1rem 0 0;
		color: var(--muted);
	}
	.error {
		color: var(--negative);
	}
	@media (max-width: 40rem) {
		.fields {
			grid-template-columns: 1fr;
			gap: 0.25rem;
		}
		label {
			margin-top: 0.5rem;
		}
	}
</style>
