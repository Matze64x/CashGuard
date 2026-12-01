/**
 * Changes to the data, as pure functions (old data in, new data out). They keep the invariants the
 * file format and the merge rely on:
 * - new records get fresh random ids, unique across transactions and categories (accounts',
 *   recurring transactions' and links' ids are unique among their own kind)
 * - `added` is set once, `edited` on every change (also of its link); transactions stay sorted
 *   newest first
 * - a link has at least two transactions: one left alone is unlinked
 * - a category in use (also by a recurring transaction) can't be deleted
 * - a recurring transaction's occurrences are handled in order; `edited` stamps only its template
 * `now` is passed in, so callers (and tests) control the timestamps.
 */
import { isCivilDate, type CivilDate, type UtcSeconds } from './dates';
import { deepEqual } from './equal';
import { newId, NO_CATEGORY, type Id } from './ids';
import { addCents, type Cents } from './money';
import { MAX_WEIGHT, sortNewestFirst, type Account, type CashGuardData, type Category, type Recurring, type Transaction } from './model';
import { isValidSchedule, nextOccurrence } from './recurring';

/** What the user edits of a transaction; ids, timestamps and its link are managed here. */
export interface TransactionDraft {
	readonly date: CivilDate;
	readonly description: string;
	readonly categoryId: Id;
	readonly amount: Cents;
}

export class EditError extends Error {}

function usedIds(data: CashGuardData): Set<string> {
	const ids = new Set<string>(data.categories.map((c) => c.id));
	for (const t of data.transactions) ids.add(t.id);
	return ids;
}

function checkCategory(data: CashGuardData, categoryId: Id): void {
	if (categoryId !== NO_CATEGORY && !data.categories.some((c) => c.id === categoryId)) throw new EditError(`Unknown category ${categoryId}`);
}

/**
 * Text as the file format accepts it: a lone surrogate (half an emoji, e.g. from cut-off pasted
 * text) becomes U+FFFD and NUL is dropped. Otherwise the edit would be saved but the stored data
 * couldn't be read back.
 */
export function cleanText(text: string): string {
	return text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd').replaceAll('\0', '');
}

function build(data: CashGuardData, draft: TransactionDraft, base: Pick<Transaction, 'id' | 'added' | 'link' | 'weight'>, now: UtcSeconds): Transaction {
	checkCategory(data, draft.categoryId);
	return {
		id: base.id,
		date: draft.date,
		categoryId: draft.categoryId,
		amount: draft.amount,
		description: cleanText(draft.description),
		added: base.added,
		edited: now,
		link: base.link,
		weight: base.weight,
	};
}

export function addTransaction(data: CashGuardData, draft: TransactionDraft, now: UtcSeconds): { data: CashGuardData; id: Id } {
	const id = newId(usedIds(data));
	const transaction = build(data, draft, { id, added: now, link: null, weight: null }, now);
	return { data: { ...data, transactions: sortNewestFirst([...data.transactions, transaction]) }, id };
}

/** Replaces a transaction's content. Returns the data unchanged if nothing actually changed. */
/**
 * Says that the record the user edited isn't as it was when they started, e.g. another window
 * changed it meanwhile: saving would silently undo that change.
 */
function checkExpected<T>(current: T, expected: T | undefined, name: string): void {
	if (expected !== undefined && !deepEqual(current, expected)) throw new EditError(`${name} was changed elsewhere meanwhile. Reopen it to see the change.`);
}

/** `expected`: the transaction as it was when the user started editing; if it changed since, this throws instead of overwriting that. */
export function updateTransaction(data: CashGuardData, id: Id, draft: TransactionDraft, now: UtcSeconds, expected?: Transaction): CashGuardData {
	const old = data.transactions.find((t) => t.id === id);
	if (!old) throw new EditError('This transaction no longer exists.');
	checkExpected(old, expected, `“${old.description || 'The transaction'}”`);
	const updated = build(data, draft, old, now);
	if (deepEqual({ ...updated, edited: old.edited }, old)) return data;
	return { ...data, transactions: sortNewestFirst(data.transactions.map((t) => (t.id === id ? updated : t))) };
}

/** Deletes a transaction; a transaction its link leaves alone is unlinked */
export function deleteTransaction(data: CashGuardData, id: Id, now: UtcSeconds): CashGuardData {
	const old = data.transactions.find((t) => t.id === id);
	if (!old) return data;
	return withoutLoneLinks({ ...data, transactions: data.transactions.filter((t) => t !== old) }, [old.link], now);
}

/** The draft that reproduces a transaction, as a starting point for editing. */
export function toDraft(t: Transaction): TransactionDraft {
	return { date: t.date, description: t.description, categoryId: t.categoryId, amount: t.amount };
}

// ------------------------------------------------------------------------------------- links

/**
 * Sets transactions' links (by id; unchanged ones stay as they are) and stamps them edited. A
 * weight belongs to its link: one that changes link loses it.
 */
function relink(data: CashGuardData, links: ReadonlyMap<Id, Id | null>, now: UtcSeconds): CashGuardData {
	let changed = false;
	const transactions = data.transactions.map((t) => {
		const link = links.get(t.id);
		if (link === undefined || link === t.link) return t;
		changed = true;
		return { ...t, link, weight: null, edited: now };
	});
	return changed ? { ...data, transactions } : data;
}

/** Unlinks the transactions that are alone in one of `links` */
function withoutLoneLinks(data: CashGuardData, links: readonly (Id | null)[], now: UtcSeconds): CashGuardData {
	const alone = new Map<Id, Id | null>();
	for (const link of new Set(links)) {
		if (link === null) continue;
		const members = data.transactions.filter((t) => t.link === link);
		if (members.length === 1) alone.set(members[0]!.id, null);
	}
	return relink(data, alone, now);
}

function transactionWith(data: CashGuardData, id: Id): Transaction {
	const t = data.transactions.find((x) => x.id === id);
	if (!t) throw new EditError('This transaction no longer exists.');
	return t;
}

/**
 * Links `other` with `id` (and everything already linked with it). A transaction is in one link
 * at most: if `id` isn't linked yet, it joins `other`'s link; if both are in different links,
 * `other` moves to `id`'s (and the last transaction left in its old link is unlinked).
 */
export function linkTransactions(data: CashGuardData, id: Id, other: Id, now: UtcSeconds): CashGuardData {
	const t = transactionWith(data, id);
	const o = transactionWith(data, other);
	if (t === o) throw new EditError('A transaction can’t be linked with itself.');
	// (a link with a single transaction counts as none, e.g. one a sync left behind)
	const shared = (x: Transaction) => (x.link !== null && data.transactions.some((y) => y !== x && y.link === x.link) ? x.link : null);
	const [tLink, oLink] = [shared(t), shared(o)];
	if (tLink !== null && tLink === oLink) return data;
	const link = tLink ?? oLink ?? newId(new Set(data.transactions.flatMap((x) => (x.link === null ? [] : [x.link]))));
	const linked = relink(data, new Map([[t.id, link], [o.id, link]]), now);
	return withoutLoneLinks(linked, [o.link], now);
}

/**
 * Sets a linked transaction's weight (in ten-thousandths, see `links.ts`; null: none). Returns the
 * data unchanged if it's the same.
 */
export function setWeight(data: CashGuardData, id: Id, weight: number | null, now: UtcSeconds): CashGuardData {
	const t = transactionWith(data, id);
	if (t.link === null) throw new EditError('Only a linked transaction has a weight.');
	if (weight !== null && !(Number.isSafeInteger(weight) && weight >= 0 && weight <= MAX_WEIGHT)) throw new EditError('Invalid weight');
	if (weight === t.weight) return data;
	return { ...data, transactions: data.transactions.map((x) => (x === t ? { ...t, weight, edited: now } : x)) };
}

/** Takes a transaction out of its link; the last one left is unlinked too */
export function unlinkTransaction(data: CashGuardData, id: Id, now: UtcSeconds): CashGuardData {
	const t = transactionWith(data, id);
	if (t.link === null) return data;
	return withoutLoneLinks(relink(data, new Map([[id, null]]), now), [t.link], now);
}

/** The transactions linked with `id`, including itself, newest first (empty if it's not linked) */
export function linkedWith(data: CashGuardData, id: Id): Transaction[] {
	const link = data.transactions.find((t) => t.id === id)?.link;
	if (link === null || link === undefined) return [];
	const members = data.transactions.filter((t) => t.link === link);
	return members.length < 2 ? [] : members;
}

// ------------------------------------------------------------------------------------- categories

export function addCategory(data: CashGuardData, name: string, color: string): { data: CashGuardData; id: Id } {
	const id = newId(usedIds(data));
	return { data: { ...data, categories: [...data.categories, { id, name: cleanText(name), color: color.toUpperCase() }] }, id };
}

/** Returns the data unchanged if nothing actually changed. */
/** `expected`: the category as it was when the user started editing (see `updateTransaction`). */
export function updateCategory(data: CashGuardData, id: Id, changes: Partial<Pick<Category, 'name' | 'color'>>, expected?: Category): CashGuardData {
	const old = data.categories.find((c) => c.id === id);
	if (!old) throw new EditError('This category no longer exists.');
	checkExpected(old, expected, `The category “${old.name}”`);
	const color = changes.color?.toUpperCase();
	const updated = { ...old, ...changes, ...(color && { color }), ...(changes.name !== undefined && { name: cleanText(changes.name) }) };
	if (deepEqual(updated, old)) return data;
	return { ...data, categories: data.categories.map((c) => (c === old ? updated : c)) };
}

export interface CategoryUse {
	readonly transactions: number;
	readonly recurring: number;
}

/** How many transactions and recurring transactions use each category (only used ones are listed). */
export function categoryUsage(data: CashGuardData): Map<Id, CategoryUse> {
	const usage = new Map<Id, CategoryUse>();
	const count = (id: Id, kind: keyof CategoryUse) => {
		const use = usage.get(id) ?? { transactions: 0, recurring: 0 };
		usage.set(id, { ...use, [kind]: use[kind] + 1 });
	};
	for (const t of data.transactions) count(t.categoryId, 'transactions');
	for (const r of data.recurring) count(r.categoryId, 'recurring');
	return usage;
}

/** "3 transactions and 1 recurring transaction" */
export function describeUse({ transactions, recurring }: CategoryUse): string {
	const n = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`;
	return [transactions > 0 && n(transactions, 'transaction'), recurring > 0 && n(recurring, 'recurring transaction')].filter(Boolean).join(' and ');
}

export function deleteCategory(data: CashGuardData, id: Id): CashGuardData {
	const use = categoryUsage(data).get(id);
	if (use) throw new EditError(`The category is used by ${describeUse(use)}`);
	return { ...data, categories: data.categories.filter((c) => c.id !== id) };
}

// ------------------------------------------------------------------------------------- accounts

function accountWith(data: CashGuardData, id: Id): { account: Account; index: number } {
	const index = data.accounts.findIndex((a) => a.id === id);
	if (index < 0) throw new EditError('This account no longer exists.');
	return { account: data.accounts[index]!, index };
}

export function addAccount(data: CashGuardData, name: string, amount: Cents, now: UtcSeconds): CashGuardData {
	const id = newId(new Set(data.accounts.map((a) => a.id)));
	return { ...data, accounts: [...data.accounts, { id, name: cleanText(name), amount, edited: now }] };
}

/**
 * `edited` records when the balance was last updated, so only a changed amount stamps it. Returns
 * the data unchanged if nothing actually changed. `expected`: the account as the user saw it when
 * entering the changes; if a sync changed it meanwhile, this throws instead of overwriting that.
 */
export function updateAccount(data: CashGuardData, id: Id, changes: Partial<Pick<Account, 'name' | 'amount'>>, now: UtcSeconds, expected?: Account): CashGuardData {
	const { account: old, index } = accountWith(data, id);
	if (expected && !deepEqual(old, expected)) throw new EditError(`“${expected.name}” was changed meanwhile. Try again.`);
	const amountChanged = changes.amount !== undefined && changes.amount !== old.amount;
	const updated: Account = { ...old, ...changes, ...(changes.name !== undefined && { name: cleanText(changes.name) }), edited: amountChanged ? now : old.edited };
	if (deepEqual(updated, old)) return data;
	return { ...data, accounts: data.accounts.map((a, i) => (i === index ? updated : a)) };
}

/** Changes an account's balance by `by`, e.g. by a payment just entered. */
export function adjustAccount(data: CashGuardData, id: Id, by: Cents, now: UtcSeconds): CashGuardData {
	const { account } = accountWith(data, id);
	return updateAccount(data, id, { amount: addCents(account.amount, by) }, now);
}

export function deleteAccount(data: CashGuardData, id: Id): CashGuardData {
	accountWith(data, id);
	return { ...data, accounts: data.accounts.filter((a) => a.id !== id) };
}

// ------------------------------------------------------------------------------------- recurring

/** What the user edits of a recurring transaction's template */
export type RecurringDraft = Pick<Recurring, 'description' | 'categoryId' | 'amount' | 'accountId' | 'schedule' | 'start' | 'end'>;

function recurringWith(data: CashGuardData, id: Id): Recurring {
	const r = data.recurring.find((x) => x.id === id);
	if (!r) throw new EditError('This recurring transaction no longer exists.');
	return r;
}

/**
 * Just the template's fields of `draft` (which may be a whole `Recurring`, whose id and `handled`
 * must not leak into another record), copied, after checking them like the file format does
 */
function templateOf(data: CashGuardData, draft: RecurringDraft): RecurringDraft {
	const { description, categoryId, amount, accountId, schedule, start, end } = draft;
	checkCategory(data, categoryId);
	if (!isValidSchedule(schedule)) throw new EditError('Invalid schedule');
	if (!isCivilDate(start) || (end !== null && !isCivilDate(end))) throw new EditError('Invalid date');
	if (end !== null && end < start) throw new EditError('The end is before the start');
	return { description: cleanText(description), categoryId, amount, accountId, schedule: { unit: schedule.unit, every: schedule.every, days: [...schedule.days] }, start, end };
}

export function addRecurring(data: CashGuardData, draft: RecurringDraft, now: UtcSeconds): { data: CashGuardData; id: Id } {
	const fields = templateOf(data, draft);
	const id = newId(new Set(data.recurring.map((r) => r.id)));
	return { data: { ...data, recurring: [...data.recurring, { id, ...fields, handled: null, edited: now }] }, id };
}

/**
 * Changes the template; how far it's handled stays (so changing the days can make a period due
 * again, e.g. rent moved from the 1st to the 15th after paying on the 1st: then skip it). Returns
 * the data unchanged if nothing changed.
 */
/**
 * `expected`: the template as it was when the user started editing (see `updateTransaction`);
 * occurrences entered or skipped meanwhile don't count, they're kept.
 */
export function updateRecurring(data: CashGuardData, id: Id, draft: RecurringDraft, now: UtcSeconds, expected?: Recurring): CashGuardData {
	const old = recurringWith(data, id);
	if (expected) checkExpected({ ...old, handled: null }, { ...expected, handled: null }, `“${old.description || 'The recurring transaction'}”`);
	const fields = templateOf(data, draft);
	if (deepEqual(templateOf(data, old), fields)) return data;
	const updated: Recurring = { ...old, ...fields, edited: now };
	return { ...data, recurring: data.recurring.map((r) => (r === old ? updated : r)) };
}

export function deleteRecurring(data: CashGuardData, id: Id): CashGuardData {
	recurringWith(data, id);
	return { ...data, recurring: data.recurring.filter((r) => r.id !== id) };
}

/**
 * Marks `occurrence` handled; it must be the next one (they're handled in order), whether it's due
 * yet or not (paying ahead is fine). Leaves `edited` alone.
 */
function handle(data: CashGuardData, id: Id, occurrence: CivilDate): CashGuardData {
	const r = recurringWith(data, id);
	const next = nextOccurrence(r);
	if (next !== occurrence) {
		const name = `“${r.description}”`;
		// e.g. a second Enter, or another device handled it and the sync arrived meanwhile
		if (r.handled !== null && occurrence <= r.handled) throw new EditError(`This occurrence of ${name} is already entered or skipped.`);
		if (next === null) throw new EditError(`${name} has no more occurrences.`);
		throw new EditError(occurrence < next ? `This is no longer an occurrence of ${name}; its schedule changed.` : `Handle the earlier occurrences of ${name} first.`);
	}
	return { ...data, recurring: data.recurring.map((x) => (x === r ? { ...r, handled: occurrence } : x)) };
}

/**
 * Enters an occurrence as a transaction (`draft`: its date may differ from the occurrence's, e.g.
 * a payment a day late) and marks it handled; `accountId`: the account whose balance changes by
 * it, or null. It must exist: a template's account that was deleted meanwhile means none, which the
 * caller resolves. One change, so one undo takes it all back.
 */
export function confirmOccurrence(
	data: CashGuardData,
	id: Id,
	occurrence: CivilDate,
	draft: TransactionDraft,
	accountId: Id | null,
	now: UtcSeconds,
): { data: CashGuardData; transactionId: Id } {
	const handled = handle(data, id, occurrence);
	const added = addTransaction(handled, draft, now);
	return { data: accountId === null ? added.data : adjustAccount(added.data, accountId, draft.amount, now), transactionId: added.id };
}

/** Skips an occurrence (it didn't happen); it must be the next one. */
export function skipOccurrence(data: CashGuardData, id: Id, occurrence: CivilDate): CashGuardData {
	return handle(data, id, occurrence);
}

// ------------------------------------------------------------------------------------- suggestions

/** Descriptions used before that contain `text` (case-insensitive), most used first. */
/** Each distinct description with its lowercase form and how often it's used, once per data object */
const descriptionIndex = new WeakMap<CashGuardData, readonly { description: string; lower: string; count: number }[]>();
function descriptionsOf(data: CashGuardData) {
	let index = descriptionIndex.get(data);
	if (index === undefined) {
		const counts = new Map<string, number>();
		for (const t of data.transactions) if (t.description) counts.set(t.description, (counts.get(t.description) ?? 0) + 1);
		index = [...counts].map(([description, count]) => ({ description, lower: description.toLocaleLowerCase(), count }));
		descriptionIndex.set(data, index);
	}
	return index;
}

export function suggestDescriptions(data: CashGuardData, text: string, limit = 8): string[] {
	const needle = text.trim().toLocaleLowerCase();
	const startsWith = (lower: string) => (lower.startsWith(needle) ? 0 : 1);
	return descriptionsOf(data)
		.filter((d) => d.description !== text && d.lower.includes(needle))
		.sort((a, b) => startsWith(a.lower) - startsWith(b.lower) || b.count - a.count || a.description.localeCompare(b.description))
		.slice(0, limit)
		.map((d) => d.description);
}

/** Category and amount of the latest transaction with exactly this description, to prefill a new one. */
export function lastUseOf(data: CashGuardData, description: string): { categoryId: Id; amount: Cents } | null {
	// transactions are sorted newest first
	for (const t of data.transactions) if (t.description === description) return { categoryId: t.categoryId, amount: t.amount };
	return null;
}
