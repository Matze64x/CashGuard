/**
 * Linked transactions: what each transaction counts as in the statistics, when transactions that
 * belong together are linked (a per diem with the trip's restaurant bills, a refund with its order,
 * friends paying back their share of a holiday).
 *
 * A link's transactions add up to its net. The side whose sign differs from the net counts as 0;
 * the other side shares the net in proportion to its amounts, rounded to cents so the shares add
 * up to the net exactly. Weights change the proportions: as soon as one transaction on the sharing
 * side has a weight, that side shares by weight (one without counts as 1), e.g. a returned present
 * with weight 0 next to a shirt from the same order: the shirt takes the whole net. If all weights
 * there are 0, it shares by amount again (the net must go somewhere). Weights only matter where
 * something is netted: in a link whose transactions all have the same sign they change nothing. So +150 linked with −120, −80 and −50 (net −100) count as 0, −48, −32 and
 * −20; with +300 instead (net +50), the bills count as 0 and the per diem as +50. A link whose
 * transactions all have the same sign changes nothing (e.g. one bank booking entered as two
 * transactions in two categories: the link shows the booking's total).
 *
 * The booked amounts stay what the transactions are (account balances use them); only the
 * statistics (totals, charts, sides) use the counted ones. A link with a single transaction is the
 * same as none (one is left over e.g. when a sync conflict decides two links differently).
 */
import { compareIds, type Id } from './ids';
import { cents, type Cents } from './money';
import { WEIGHT_SCALE, type Transaction } from './model';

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
 * What each of a link's transactions counts as (see the header), in the given order; `weights` in
 * ten-thousandths (null: none). Shares are rounded down (toward 0) and the cents left over go to
 * the largest remainders; ties go to the earlier transaction in the list, so every device gets the
 * same result. Exact for any amounts (BigInt), so even absurd ones can't overflow.
 */
export function countedShares(amounts: readonly Cents[], weights: readonly (number | null)[] = []): Cents[] {
	const big = amounts.map((a) => BigInt(a));
	const netBig = big.reduce((sum, a) => sum + a, 0n);
	if (netBig === 0n) return amounts.map(() => cents(0));
	// (a net beyond what cents can hold: counted as booked, rather than breaking every view)
	if (netBig > BigInt(Number.MAX_SAFE_INTEGER) || netBig < -BigInt(Number.MAX_SAFE_INTEGER)) return [...amounts];
	const negative = netBig < 0n;
	const side = big.map((a) => (negative ? a < 0n : a > 0n));
	// (nothing on the other side: all the same sign, so nothing to net, also with weights)
	if (big.every((a, i) => side[i] || a === 0n)) return [...amounts];
	const magnitude = (a: bigint) => (a < 0n ? -a : a);
	// the proportions: weights if the side has any (none = 1), else the amounts
	const weighted = side.some((s, i) => s && (weights[i] ?? null) !== null);
	let parts = big.map((a, i) => (!side[i] ? 0n : weighted ? BigInt(weights[i] ?? WEIGHT_SCALE) : magnitude(a)));
	if (weighted && parts.every((p) => p === 0n)) parts = big.map((a, i) => (side[i] ? magnitude(a) : 0n));
	const total = parts.reduce((sum, p) => sum + p, 0n);
	const size = magnitude(netBig);
	// exact shares as quotient and remainder of part · |net| / total
	const shares = parts.map((p) => ({ whole: (p * size) / total, rest: (p * size) % total }));
	let left = size - shares.reduce((sum, s) => sum + s.whole, 0n);
	const order = shares
		.map((_, i) => i)
		.filter((i) => parts[i]! > 0n)
		.sort((a, b) => (shares[b]!.rest > shares[a]!.rest ? 1 : shares[b]!.rest < shares[a]!.rest ? -1 : a - b));
	for (const i of order) {
		if (left === 0n) break;
		shares[i]!.whole += 1n;
		left -= 1n;
	}
	// (each share is at most |net|: safe)
	return shares.map((s) => cents((negative ? -1 : 1) * Number(s.whole)));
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
		const shares = countedShares(
			ordered.map((t) => t.amount),
			ordered.map((t) => t.weight),
		);
		ordered.forEach((t, i) => amounts.set(t.id, shares[i]!));
	}
	list = amounts.size === 0 ? transactions : transactions.map((t) => {
		const amount = amounts.get(t.id);
		return amount === undefined || amount === t.amount ? t : { ...t, amount };
	});
	countedLists.set(transactions, list);
	return list;
}
