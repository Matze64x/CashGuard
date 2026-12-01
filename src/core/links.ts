/**
 * Linked transactions: what each transaction counts as in the statistics, when transactions that
 * belong together are linked (a per diem with the trip's restaurant bills, a refund with its order,
 * friends paying back their share of a holiday).
 *
 * A link's transactions add up to its net. The side whose sign differs from the net counts as 0;
 * the other side shares the net in proportion to its amounts, rounded to cents so the shares add
 * up to the net exactly. So +150 linked with −120, −80 and −50 (net −100) count as 0, −48, −32 and
 * −20; with +300 instead (net +50), the bills count as 0 and the per diem as +50. A link whose
 * transactions all have the same sign changes nothing (e.g. one bank booking entered as two
 * transactions in two categories: the link shows the booking's total).
 *
 * The booked amounts stay what the transactions are (account balances use them); only the
 * statistics (totals, charts, sides) use the counted ones. A link with a single transaction is the
 * same as none (one is left over e.g. when a sync conflict decides two links differently).
 */
import { compareIds, type Id } from './ids';
import { cents, sumCents, type Cents } from './money';
import type { Transaction } from './model';

/** The transactions of each link that has at least two, oldest first (by the given order: newest first) */
export function linkGroups(transactions: readonly Transaction[]): Map<Id, Transaction[]> {
	const groups = new Map<Id, Transaction[]>();
	for (let i = transactions.length - 1; i >= 0; i--) {
		const t = transactions[i]!;
		if (t.link === null) continue;
		const group = groups.get(t.link);
		if (group) group.push(t);
		else groups.set(t.link, [t]);
	}
	for (const [link, group] of groups) if (group.length < 2) groups.delete(link);
	return groups;
}

/**
 * What each of a link's transactions counts as (see the header), in the given order. Shares are
 * rounded down (toward 0) and the cents left over go to the largest remainders; ties go to the
 * earlier transaction in the list, so every device gets the same result.
 */
export function countedShares(amounts: readonly Cents[]): Cents[] {
	const net = sumCents(amounts);
	if (net === 0) return amounts.map(() => cents(0));
	const sign = Math.sign(net);
	const side = amounts.map((a) => Math.sign(a) === sign);
	const sideTotal = BigInt(Math.abs(sumCents(amounts.filter((_, i) => side[i]))));
	const size = BigInt(Math.abs(net));
	// exact shares as quotient and remainder of |amount| · |net| / |side total|
	const shares = amounts.map((a, i) => {
		if (!side[i]) return { whole: 0n, rest: 0n };
		const product = BigInt(Math.abs(a)) * size;
		return { whole: product / sideTotal, rest: product % sideTotal };
	});
	let left = size - shares.reduce((sum, s) => sum + s.whole, 0n);
	const order = shares.map((_, i) => i).filter((i) => side[i]).sort((a, b) => (shares[b]!.rest > shares[a]!.rest ? 1 : shares[b]!.rest < shares[a]!.rest ? -1 : a - b));
	for (const i of order) {
		if (left === 0n) break;
		shares[i]!.whole += 1n;
		left -= 1n;
	}
	return shares.map((s) => cents(sign * Number(s.whole)));
}

const countedLists = new WeakMap<readonly Transaction[], readonly Transaction[]>();

/**
 * The transactions as the statistics count them: linked ones with their counted amount (copies
 * with the same id), all others as they are; same order. Made once per list (lists are never
 * changed), so all views share it.
 */
export function counted(transactions: readonly Transaction[]): readonly Transaction[] {
	let list = countedLists.get(transactions);
	if (list) return list;
	const amounts = new Map<Id, Cents>();
	for (const group of linkGroups(transactions).values()) {
		// (in a fixed order, so the rounding doesn't depend on the list's order)
		const ordered = [...group].sort((a, b) => compareIds(a.id, b.id));
		const shares = countedShares(ordered.map((t) => t.amount));
		ordered.forEach((t, i) => amounts.set(t.id, shares[i]!));
	}
	list = amounts.size === 0 ? transactions : transactions.map((t) => {
		const amount = amounts.get(t.id);
		return amount === undefined || amount === t.amount ? t : { ...t, amount };
	});
	countedLists.set(transactions, list);
	return list;
}
