import { compareIds, type Id } from './ids';
import { sumCents, type Cents } from './money';
import type { CivilDate, UtcSeconds } from './dates';

export interface Transaction {
	readonly id: Id;
	readonly date: CivilDate;
	readonly categoryId: Id;
	readonly amount: Cents;
	readonly description: string;
	readonly added: UtcSeconds;
	readonly edited: UtcSeconds;
	/**
	 * The link it belongs to (transactions with the same link are netted, see `links.ts`); null:
	 * none. A link with a single transaction is the same as none.
	 */
	readonly link: Id | null;
	/**
	 * How large a share of its link's net it gets, relative to the others on its side, in
	 * ten-thousandths (5000 = 0.5); null: none (see `links.ts`). Only set while it's linked.
	 */
	readonly weight: number | null;
}

/** Weights are stored in ten-thousandths: up to 4 decimal places, exact */
export const WEIGHT_SCALE = 10_000;
/** The largest weight (in ten-thousandths): 1,000,000 */
export const MAX_WEIGHT = 1_000_000 * WEIGHT_SCALE;

/** "0,5" or "0.5" → 5000; null if it's not a weight (negative, more than 4 decimals, too large) */
export function parseWeight(text: string): number | null {
	const match = /^(\d{1,7})(?:[.,](\d{1,4}))?$/.exec(text.trim());
	if (!match) return null;
	const value = Number(match[1]) * WEIGHT_SCALE + Number((match[2] ?? '').padEnd(4, '0'));
	return value <= MAX_WEIGHT ? value : null;
}

/** 5000 → "0.5" (the file's form: a dot, no trailing zeros) */
export function formatWeight(weight: number): string {
	const whole = Math.floor(weight / WEIGHT_SCALE);
	const fraction = String(weight % WEIGHT_SCALE).padStart(4, '0').replace(/0+$/, '');
	return fraction ? `${whole}.${fraction}` : String(whole);
}

export interface Category {
	readonly id: Id;
	readonly name: string;
	/** "#RRGGBBAA", uppercase */
	readonly color: string;
}

export interface Account {
	readonly id: Id;
	readonly name: string;
	readonly amount: Cents;
	readonly edited: UtcSeconds;
}

/**
 * When a recurring transaction comes: every `every` months on the given days of the month (a day
 * the month doesn't have means its last day), or every `every` weeks on the given weekdays (1 =
 * Monday … 7 = Sunday), counted from the week of `start`. `days` is sorted and has no repeats.
 */
export interface Schedule {
	readonly unit: 'month' | 'week';
	readonly every: number;
	readonly days: readonly number[];
}

/** A template for a transaction that comes again and again, e.g. rent or a savings plan */
export interface Recurring {
	readonly id: Id;
	readonly description: string;
	readonly categoryId: Id;
	/** null: asked each time (e.g. a savings plan whose amount depends on the stock price) */
	readonly amount: Cents | null;
	/** The account whose balance confirming an occurrence updates; null: none. May name an account that was deleted since (then: none). */
	readonly accountId: Id | null;
	readonly schedule: Schedule;
	/** The first day an occurrence can fall on */
	readonly start: CivilDate;
	/** The last day an occurrence can fall on; null: no end */
	readonly end: CivilDate | null;
	/** Occurrences up to and including this day are done (entered or skipped); null: none yet */
	readonly handled: CivilDate | null;
	readonly edited: UtcSeconds;
}

export interface CashGuardData {
	/** Without the implicit "no category" (id 0). */
	readonly categories: readonly Category[];
	readonly accounts: readonly Account[];
	readonly recurring: readonly Recurring[];
	/** Sorted newest first, see `compareTransactions`. */
	readonly transactions: readonly Transaction[];
}

/**
 * Chronological order, as `operator<` in the C++ client: by date, then by when the transaction
 * was added, then by id. Ids are unique, so this is a strict total order.
 */
export function compareTransactions(a: Transaction, b: Transaction): number {
	if (a.date !== b.date) return a.date < b.date ? -1 : 1;
	if (a.added !== b.added) return a.added - b.added;
	return compareIds(a.id, b.id);
}

/** Newest first: the order in which the C++ client keeps and saves transactions. */
export function sortNewestFirst(transactions: readonly Transaction[]): Transaction[] {
	return [...transactions].sort((a, b) => compareTransactions(b, a));
}

export function totalAmount(transactions: readonly Transaction[]): Cents {
	return sumCents(transactions.map((t) => t.amount));
}
