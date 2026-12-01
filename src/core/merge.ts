/**
 * Three-way merge of two versions of the data that were edited independently (e.g. on the phone
 * and on the desktop), relative to the last version both had in common.
 *
 * Records are matched by id: transactions, categories, accounts and recurring transactions. A
 * transaction's link is one of its fields. For every record:
 * - same on both sides             -> keep it
 * - changed on one side only       -> take that change (including adding or deleting it)
 * - changed differently on both    -> the later `Edited` timestamp wins; reported as a conflict.
 *                                     An account's name and its balance (amount with `Edited`)
 *                                     merge separately: a rename on one side and a new balance on
 *                                     the other are both kept, without a conflict. Likewise a
 *                                     recurring transaction's template and how far it's handled
 *                                     (its `Edited` time is the template's); how far it's handled
 *                                     merges on its own: a change on one side is kept (also an
 *                                     undo), two different advances take the later, and it never
 *                                     goes back because of a conflict
 * - a recurring transaction deleted on one side, whose template is unchanged on the other (only
 *   occurrences were handled there)    -> deleted, without a conflict
 * - deleted on one side, changed   -> keep the changed version; reported as a conflict
 *   on the other
 * Categories have no timestamp, and timestamps can tie: then a fixed order of the two versions'
 * contents decides. So the merged data doesn't depend on which device merges (only the order of
 * categories and accounts does: ours first).
 *
 * A transaction's link (with its weight) merges separately from its other fields, like an
 * account's balance: a link changed on one side and the description on the other are both kept,
 * without a conflict; also when the rest conflicts, a link changed on one side only is kept. Two
 * different links take the later version. A link left with a single transaction counts as none.
 *
 * Afterwards:
 * - a transaction that is alone in its link only because of the merge (the side its link came from
 *   had others in it; the other side unlinked or deleted them, e.g. while this side added it) is
 *   reported: its link counts as none now
 * - a category that was deleted but is still used by a merged transaction or recurring transaction
 *   is restored, and reported
 *
 * Without a common base nothing counts as deleted: both versions are combined.
 *
 * Inputs must be valid on their own (as produced by `parseCashGuard` or the app): unique ids.
 */
import { canonicalString, deepEqual } from './equal';
import { NO_CATEGORY, type Id } from './ids';
import { sortNewestFirst, type Account, type CashGuardData, type Category, type Recurring, type Transaction } from './model';

export type ConflictReason = 'changed-on-both-sides' | 'deleted-and-changed' | 'deleted-category-in-use' | 'left-alone-in-link';

export interface Conflict<T> {
	readonly reason: ConflictReason;
	/** The record's id */
	readonly key: string;
	/** The versions of the record; `undefined` where it doesn't exist (not yet, or deleted) */
	readonly base: T | undefined;
	readonly ours: T | undefined;
	readonly theirs: T | undefined;
	/** The version in the result */
	readonly kept: T;
}

export interface MergeResult {
	readonly data: CashGuardData;
	readonly conflicts: {
		readonly transactions: readonly Conflict<Transaction>[];
		readonly categories: readonly Conflict<Category>[];
		readonly accounts: readonly Conflict<Account>[];
		readonly recurring: readonly Conflict<Recurring>[];
	};
}

interface RecordKind<T> {
	/** One unique key per record, in the same order */
	keys(records: readonly T[]): string[];
	/** Positive if `a` was edited later than `b`, negative if earlier, 0 if unknown or equal. */
	compareEdited(a: T, b: T): number;
	/**
	 * Both sides' changes to a record combined, if they touch different parts of it; else null.
	 * Without a base (`undefined`), only versions that differ in parts that merge on their own.
	 */
	combine?: (base: T | undefined, ours: T, theirs: T) => T | null;
	/** Adjusts the winner of two conflicting versions (e.g. keeps what must never go back) */
	settle?: (kept: T, ours: T, theirs: T, base: T | undefined) => T;
	/** Whether a deletion on one side simply wins over this change on the other (no conflict) */
	yieldsToDeletion?: (base: T, changed: T) => boolean;
}

/** The winner of two different versions: the later edit, else a fixed order of their contents. */
function newer<T>(kind: RecordKind<T>, a: T, b: T): T {
	const byTime = kind.compareEdited(a, b);
	if (byTime !== 0) return byTime > 0 ? a : b;
	return canonicalString(a) > canonicalString(b) ? a : b;
}

function mergeRecords<T>(kind: RecordKind<T>, base: readonly T[], ours: readonly T[], theirs: readonly T[]): { merged: T[]; conflicts: Conflict<T>[] } {
	// if one side didn't change anything, the other side is the result, exactly (including order)
	if (deepEqual(base, theirs)) return { merged: [...ours], conflicts: [] };
	if (deepEqual(base, ours)) return { merged: [...theirs], conflicts: [] };

	const [baseMap, oursMap, theirsMap] = [base, ours, theirs].map((records) => byKey(kind.keys, records)) as [Map<string, T>, Map<string, T>, Map<string, T>];
	// ours' order first, then records only theirs has, so the result is deterministic
	const keys = new Set([...oursMap.keys(), ...theirsMap.keys()]);
	const merged: T[] = [];
	const conflicts: Conflict<T>[] = [];
	for (const key of keys) {
		const [b, o, t] = [baseMap.get(key), oursMap.get(key), theirsMap.get(key)];
		let kept: T | undefined;
		let reason: ConflictReason | undefined;
		if (deepEqual(o, t) || deepEqual(b, t)) kept = o;
		else if (deepEqual(b, o)) kept = t;
		else if (o === undefined || t === undefined) {
			const changed = (o ?? t)!;
			if (!(b !== undefined && kind.yieldsToDeletion?.(b, changed))) [kept, reason] = [changed, 'deleted-and-changed'];
		} else {
			kept = kind.combine?.(b, o, t) ?? undefined;
			if (kept === undefined) {
				const winner = newer(kind, o, t);
				[kept, reason] = [kind.settle?.(winner, o, t, b) ?? winner, 'changed-on-both-sides'];
			}
		}
		if (kept !== undefined) merged.push(kept);
		if (reason) conflicts.push({ reason, key, base: b, ours: o, theirs: t, kept: kept! });
	}
	return { merged, conflicts };
}

/** How records of each kind are matched between versions: one unique key per record, in order. */
export const RECORD_KEYS = {
	transactions: (ts: readonly Transaction[]): string[] => ts.map((t) => t.id),
	categories: (cs: readonly Category[]): string[] => cs.map((c) => c.id),
	accounts: (as: readonly Account[]): string[] => as.map((a) => a.id),
	recurring: (rs: readonly Recurring[]): string[] => rs.map((r) => r.id),
};

/** Records by key, see `RECORD_KEYS` */
export function byKey<T>(keys: (records: readonly T[]) => string[], records: readonly T[]): Map<string, T> {
	const k = keys(records);
	return new Map(records.map((r, i) => [k[i]!, r]));
}

const TRANSACTIONS: RecordKind<Transaction> = {
	keys: RECORD_KEYS.transactions,
	compareEdited: (a, b) => a.edited - b.edited,
	combine: combineTransactions,
	// (a part only one side changed is kept, also when the other part conflicts)
	settle: (kept, ours, theirs, base) => {
		if (!base) return kept;
		const link = pick(linkPart(base), linkPart(ours), linkPart(theirs));
		const rest = pick(content(base), content(ours), content(theirs));
		return { ...kept, ...(rest && rest.value), ...(link && link.value) };
	},
};
const CATEGORIES: RecordKind<Category> = { keys: RECORD_KEYS.categories, compareEdited: () => 0 };
/** Which of two versions to take of a part of a record: the changed one, if only one side changed it */
function pick<V>(base: V, ours: V, theirs: V): { value: V } | null {
	return deepEqual(ours, base) ? { value: theirs } : deepEqual(theirs, base) || deepEqual(ours, theirs) ? { value: ours } : null;
}

/** A transaction's link and weight, which merge separately from the rest */
const linkPart = (t: Transaction) => ({ link: t.link, weight: t.weight });
/** A transaction without its link, weight and edit time */
const content = ({ link: _l, weight: _w, edited: _e, ...rest }: Transaction) => rest;

/** A transaction's link and the rest of it change independently; the edit time is the later one */
function combineTransactions(base: Transaction | undefined, ours: Transaction, theirs: Transaction): Transaction | null {
	if (!base) return null;
	const link = pick(linkPart(base), linkPart(ours), linkPart(theirs));
	const rest = pick(content(base), content(ours), content(theirs));
	return link && rest ? { ...rest.value, ...link.value, edited: Math.max(ours.edited, theirs.edited) as Transaction['edited'] } : null;
}

/** An account's name, and its balance with the time it was updated, change independently */
function combineAccounts(base: Account | undefined, ours: Account, theirs: Account): Account | null {
	if (!base) return null;
	const balance = (a: Account) => ({ amount: a.amount, edited: a.edited });
	const name = pick(base.name, ours.name, theirs.name);
	const amount = pick(balance(base), balance(ours), balance(theirs));
	return name && amount ? { ...ours, name: name.value, ...amount.value } : null;
}
/** A recurring transaction's template: all but how far it's handled (its `edited` is the template's) */
const template = ({ handled: _, ...rest }: Recurring) => rest;

/**
 * How far a recurring transaction is handled, merged: a change on one side only is kept (an undo
 * too), two different changes take the later (null: nothing handled yet)
 */
function mergeHandled(base: Recurring | undefined, ours: Recurring, theirs: Recurring): Recurring['handled'] {
	const one = base && pick(base.handled, ours.handled, theirs.handled);
	if (one) return one.value;
	return ours.handled === null || (theirs.handled !== null && theirs.handled > ours.handled) ? theirs.handled : ours.handled;
}

/** The template and how far it's handled change independently */
function combineRecurring(base: Recurring | undefined, ours: Recurring, theirs: Recurring): Recurring | null {
	const chosen = base ? pick(template(base), template(ours), template(theirs)) : deepEqual(template(ours), template(theirs)) ? { value: template(ours) } : null;
	return chosen && { ...chosen.value, handled: mergeHandled(base, ours, theirs) };
}

const RECURRING: RecordKind<Recurring> = {
	keys: RECORD_KEYS.recurring,
	compareEdited: (a, b) => a.edited - b.edited,
	combine: combineRecurring,
	settle: (kept, ours, theirs, base) => ({ ...kept, handled: mergeHandled(base, ours, theirs) }),
	// handling occurrences of a template the other side deleted doesn't keep it
	yieldsToDeletion: (base, changed) => deepEqual(template(base), template(changed)),
};

const ACCOUNTS: RecordKind<Account> = { keys: RECORD_KEYS.accounts, compareEdited: (a, b) => a.edited - b.edited, combine: combineAccounts };

/** Reports transactions a side had in a link with others that are alone in their link now */
function reportLoneLinks(merged: readonly Transaction[], conflicts: Conflict<Transaction>[], versions: { base: CashGuardData; ours: CashGuardData; theirs: CashGuardData }): void {
	const count = (transactions: readonly Transaction[]) => {
		const counts = new Map<Id, number>();
		for (const t of transactions) if (t.link !== null) counts.set(t.link, (counts.get(t.link) ?? 0) + 1);
		return counts;
	};
	const inMerged = count(merged);
	const sides = [versions.ours, versions.theirs].map((d) => ({ byId: new Map(d.transactions.map((t) => [t.id, t])), counts: count(d.transactions) }));
	const reported = new Set(conflicts.map((c) => c.key));
	for (const t of merged) {
		if (t.link === null || inMerged.get(t.link)! > 1 || reported.has(t.id)) continue;
		// (only what the merge did: a side that already had it alone there did it by itself)
		const origins = sides.map(({ byId, counts }) => ({ before: byId.get(t.id), counts })).filter(({ before }) => before?.link === t.link);
		const wasLinked = origins.length > 0 && origins.every(({ counts }) => counts.get(t.link!)! > 1);
		if (!wasLinked) continue;
		const find = (d: CashGuardData) => d.transactions.find((x) => x.id === t.id);
		conflicts.push({ reason: 'left-alone-in-link', key: t.id, base: find(versions.base), ours: find(versions.ours), theirs: find(versions.theirs), kept: t });
	}
}

function usedCategoryIds(transactions: readonly Transaction[], recurring: readonly Recurring[]): Set<Id> {
	return new Set([...transactions.map((t) => t.categoryId), ...recurring.map((r) => r.categoryId)]);
}

/**
 * Merges `ours` and `theirs`, which both derive from `base` (pass `null` if there is no common
 * version yet).
 */
export function merge(base: CashGuardData | null, ours: CashGuardData, theirs: CashGuardData): MergeResult {
	const b = base ?? { categories: [], accounts: [], recurring: [], transactions: [] };
	const transactions = mergeRecords(TRANSACTIONS, b.transactions, ours.transactions, theirs.transactions);
	const categories = mergeRecords(CATEGORIES, b.categories, ours.categories, theirs.categories);
	const accounts = mergeRecords(ACCOUNTS, b.accounts, ours.accounts, theirs.accounts);
	const recurring = mergeRecords(RECURRING, b.recurring, ours.recurring, theirs.recurring);
	const mergedTransactions = transactions.merged;
	reportLoneLinks(mergedTransactions, transactions.conflicts, { base: b, ours, theirs });

	// restore deleted categories that merged transactions or recurring transactions still use
	const present = new Set<Id>([NO_CATEGORY, ...categories.merged.map((c) => c.id)]);
	for (const id of usedCategoryIds(mergedTransactions, recurring.merged)) {
		if (present.has(id)) continue;
		const find = (data: CashGuardData) => data.categories.find((c) => c.id === id);
		// every merged record comes from ours or theirs, which had the category
		const kept = find(ours) ?? find(theirs);
		if (!kept) throw new Error(`Category ${id} is used but exists in neither version; the input is inconsistent`);
		categories.merged.push(kept);
		categories.conflicts.push({ reason: 'deleted-category-in-use', key: id, base: find(b), ours: find(ours), theirs: find(theirs), kept });
		present.add(id);
	}

	return {
		data: { categories: categories.merged, accounts: accounts.merged, recurring: recurring.merged, transactions: sortNewestFirst(mergedTransactions) },
		conflicts: { transactions: transactions.conflicts, categories: categories.conflicts, accounts: accounts.conflicts, recurring: recurring.conflicts },
	};
}
