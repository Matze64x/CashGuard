import { describe, expect, it } from 'vitest';
import { cents, counted, countedShares, formatWeight, linkGroups, parseWeight, sumCents, type CivilDate, type Id, type Transaction, type UtcSeconds } from '../../src/core';
import { randomDocument } from './random-data';

const shares = (...amounts: number[]) => countedShares(amounts.map(cents));

const tx = (id: string, amount: number, link: string | null = null): Transaction => ({
	id: id as Id,
	date: '2026-01-01' as CivilDate,
	categoryId: '0' as Id,
	amount: cents(amount),
	description: id,
	added: 0 as UtcSeconds,
	edited: 0 as UtcSeconds,
	link: link as Id | null,
	weight: null,
});

describe('what linked transactions count as', () => {
	it('a per diem smaller than the bills: it counts 0, the bills share the rest by their amounts', () => {
		expect(shares(15000, -12000, -8000, -5000)).toEqual([0, -4800, -3200, -2000]);
	});

	it('a per diem larger than the bills: the bills count 0, it counts the rest', () => {
		expect(shares(30000, -12000, -8000, -5000)).toEqual([5000, 0, 0, 0]);
	});

	it('friends paying back: the payments count 0, the costs share the rest', () => {
		expect(shares(-100000, -30000, 32500, 32500)).toEqual([-50000, -15000, 0, 0]);
	});

	it('several on the winning side share it; the same sign everywhere changes nothing', () => {
		expect(shares(6000, 4000, -5000)).toEqual([3000, 2000, 0]);
		expect(shares(-5000, -3000)).toEqual([-5000, -3000]);
		expect(shares(-5000)).toEqual([-5000]);
	});

	it('a net of 0 makes all 0; zero amounts count 0', () => {
		expect(shares(5000, -5000, 0)).toEqual([0, 0, 0]);
		expect(shares(0, -100, 50)).toEqual([0, -50, 0]);
	});

	it('rounds to cents so the shares add up to the net exactly; leftover cents go to the largest remainders', () => {
		// net -100 over three equal bills: 33.33 each, one cent left over, to the first
		expect(shares(-100, -100, -100, 200)).toEqual([-34, -33, -33, 0]);
		for (const amounts of [[-1, -1, -1, 2], [-333, -667, 1], [-7, -11, -13, 30], [99999, -1, -2, -3]]) {
			const result = shares(...amounts);
			expect(sumCents(result)).toBe(sumCents(amounts.map(cents)));
		}
	});

	it('a side adding up beyond the safe range neither overflows nor throws', () => {
		const max = Number.MAX_SAFE_INTEGER;
		// net -1, shared by amount: the large one takes it
		expect(shares(max, -max, -1)).toEqual([0, -1, 0]);
		// a net beyond what cents can hold: counted as booked
		expect(shares(max, max)).toEqual([max, max]);
	});

	it('stays exact with large amounts (beyond what doubles multiply exactly)', () => {
		const big = 4_000_000_000_000;
		const result = shares(-big, -big - 1, big);
		expect(sumCents(result)).toBe(-big - 1);
		expect(result[2]).toBe(0);
	});
});

describe('weights', () => {
	const weighted = (amounts: number[], weights: (number | null)[]) => countedShares(amounts.map(cents), weights);

	it('a returned present with weight 0: the shirt from the same order takes the whole net', () => {
		// present -50, shirt -30, refund +50
		expect(weighted([-5000, -3000, 5000], [0, null, null])).toEqual([0, -3000, 0]);
	});

	it('share by weight once one has a weight (none = 1); fractions are exact', () => {
		expect(weighted([-1000, -1000, -1000, 2000], [5000, null, null, null])).toEqual([-200, -400, -400, 0]);
		expect(weighted([-6000, -1000, 3500], [20000, 10000, null])).toEqual([-2333, -1167, 0]);
	});

	it('weights change nothing in a link whose transactions all have the same sign', () => {
		expect(weighted([-100, -50], [10000, 0])).toEqual([-100, -50]);
		expect(weighted([-100, 0, -50], [0, null, 10000])).toEqual([-100, 0, -50]);
	});

	it('weights on the side that counts 0 change nothing; all 0 on the sharing side: by amount', () => {
		expect(weighted([15000, -12000, -8000], [0, null, null])).toEqual([0, -3000, -2000]);
		expect(weighted([-3000, -1000, 2000], [0, 0, null])).toEqual([-1500, -500, 0]);
	});

	it('parses and formats weights exactly, with a comma or a dot', () => {
		expect(parseWeight('0,5')).toBe(5000);
		expect(parseWeight(' 2.25 ')).toBe(22500);
		expect(parseWeight('0.0001')).toBe(1);
		expect(parseWeight('1000000')).toBe(1_000_000_0000);
		for (const bad of ['-1', '0.00001', '1000000.0001', '', 'x', '1e3']) expect(parseWeight(bad)).toBeNull();
		expect([5000, 22500, 1, 0, 10000].map(formatWeight)).toEqual(['0.5', '2.25', '0.0001', '0', '1']);
	});
});

describe('counted', () => {
	it('replaces linked transactions by copies with their share, keeps the rest as they are', () => {
		const plain = tx('1', -700);
		const list = [tx('2', 15000, '9'), tx('3', -12000, '9'), plain, tx('4', -8000, '9'), tx('5', -5000, '9')];
		const result = counted(list);
		expect(result.map((t) => [t.id, t.amount])).toEqual([['2', 0], ['3', -4800], ['1', -700], ['4', -3200], ['5', -2000]]);
		expect(result[2]).toBe(plain);
		// once per list
		expect(counted(list)).toBe(result);
		// the total stays the same
		expect(sumCents(result.map((t) => t.amount))).toBe(sumCents(list.map((t) => t.amount)));
	});

	it('a link with a single transaction is none; without links the list itself is returned', () => {
		const list = [tx('1', -700, '9'), tx('2', 300)];
		expect(counted(list)).toBe(list);
		expect(linkGroups(list).size).toBe(0);
	});

	it('the result does not depend on the order of the list', () => {
		const list = [tx('11', -100, '9'), tx('2', -100, '9'), tx('3', -100, '9'), tx('4', 200, '9')];
		const amounts = (l: Transaction[]) => Object.fromEntries(counted(l).map((t) => [t.id, t.amount]));
		expect(amounts([...list].reverse())).toEqual(amounts(list));
	});

	it('random documents: every link keeps its total', () => {
		for (let seed = 1; seed <= 200; seed++) {
			const { transactions } = randomDocument(seed);
			const result = new Map(counted(transactions).map((t) => [t.id, t.amount]));
			for (const group of linkGroups(transactions).values()) {
				expect(sumCents(group.map((t) => result.get(t.id)!))).toBe(sumCents(group.map((t) => t.amount)));
			}
		}
	});
});
