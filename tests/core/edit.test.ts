import { describe, expect, it } from 'vitest';
import {
	addAccount,
	addCategory,
	addTransaction,
	adjustAccount,
	categoryUsage,
	cents,
	deleteAccount,
	deleteCategory,
	deleteTransaction,
	EditError,
	lastUseOf,
	linkedWith,
	linkTransactions,
	setWeight,
	NO_CATEGORY,
	parseCashGuard,
	serializeCashGuard,
	sortNewestFirst,
	suggestDescriptions,
	toDraft,
	unlinkTransaction,
	updateAccount,
	updateCategory,
	updateTransaction,
	type CashGuardData,
	type CivilDate,
	type Id,
	type TransactionDraft,
	type UtcSeconds,
} from '../../src/core';
import { randomDocument } from './random-data';

const at = (seconds: number) => seconds as UtcSeconds;
const empty: CashGuardData = { categories: [], accounts: [], recurring: [], transactions: [] };
const draft = (fields: Partial<TransactionDraft> = {}): TransactionDraft => ({
	date: '2026-03-01' as CivilDate,
	description: 'Supermarket',
	categoryId: NO_CATEGORY,
	amount: cents(-1250),
	...fields,
});

function isValidFile(data: CashGuardData): boolean {
	return parseCashGuard(serializeCashGuard(data)).ok;
}

describe('transactions', () => {
	it('adds with a fresh id and stamps, keeping the order', () => {
		const first = addTransaction(empty, draft({ date: '2026-01-01' as CivilDate }), at(100));
		const second = addTransaction(first.data, draft(), at(200));
		expect(second.data.transactions.map((t) => t.id)).toEqual([second.id, first.id]);
		expect(second.data.transactions[0]).toMatchObject({ added: 200, edited: 200, amount: -1250, description: 'Supermarket' });
		expect(second.id).not.toBe(first.id);
	});

	it('updates content and edited, but keeps id and added; an unchanged update is a no-op', () => {
		const { data, id } = addTransaction(empty, draft(), at(100));
		const updated = updateTransaction(data, id, draft({ amount: cents(-999) }), at(300));
		expect(updated.transactions[0]).toMatchObject({ id, added: 100, edited: 300, amount: -999 });
		expect(updateTransaction(updated, id, toDraft(updated.transactions[0]!), at(400))).toBe(updated);
	});

	it('links: one link per transaction, stamped; the last one left alone is unlinked', () => {
		let data = empty;
		const ids: Id[] = [];
		for (const amount of [-100, -200, 150, -50]) {
			const added = addTransaction(data, draft({ amount: cents(amount) }), at(100));
			data = added.data;
			ids.push(added.id);
		}
		const [a, b, c, d] = ids as [Id, Id, Id, Id];
		data = linkTransactions(data, a, b, at(200));
		// c isn't linked: it joins a's link
		data = linkTransactions(data, c, a, at(300));
		const link = linkedWith(data, a);
		expect(link.map((t) => t.id).sort()).toEqual([a, b, c].sort());
		expect(new Set(link.map((t) => t.link)).size).toBe(1);
		// stamped when its link changed (a's didn't change the second time)
		expect(data.transactions.find((t) => t.id === c)!.edited).toBe(300);
		expect(data.transactions.find((t) => t.id === a)!.edited).toBe(200);
		// linking again changes nothing
		expect(linkTransactions(data, b, c, at(400))).toBe(data);
		expect(() => linkTransactions(data, a, a, at(400))).toThrow(EditError);

		// d (and a new e) in a link of their own; then c moves from a's link to d's
		const e = addTransaction(data, draft(), at(500));
		data = linkTransactions(e.data, d, e.id, at(510));
		data = linkTransactions(data, d, c, at(520));
		expect(linkedWith(data, d).map((t) => t.id).sort()).toEqual([c, d, e.id].sort());
		expect(linkedWith(data, a).map((t) => t.id).sort()).toEqual([a, b].sort());
		data = unlinkTransaction(data, e.id, at(530));

		// unlinking b leaves a alone: both unlinked
		data = unlinkTransaction(data, b, at(600));
		expect(data.transactions.find((t) => t.id === a)!.link).toBeNull();
		expect(data.transactions.find((t) => t.id === b)!.link).toBeNull();
		// deleting d leaves c alone: unlinked
		data = deleteTransaction(data, d, at(700));
		expect(data.transactions.find((t) => t.id === c)).toMatchObject({ link: null, edited: 700 });
		// one that isn't linked joins the other's link
		data = linkTransactions(data, a, b, at(800));
		data = linkTransactions(data, c, b, at(810));
		expect(linkedWith(data, a).map((t) => t.id).sort()).toEqual([a, b, c].sort());
		expect(isValidFile(data)).toBe(true);
	});

	it('a link a sync left with a single transaction counts as none: linking from it joins the other link', () => {
		let data = empty;
		const ids: Id[] = [];
		for (let i = 0; i < 3; i++) {
			const added = addTransaction(data, draft(), at(100));
			data = added.data;
			ids.push(added.id);
		}
		const [z, w, v] = ids as [Id, Id, Id];
		data = linkTransactions(data, w, v, at(200));
		// z alone in a link of its own (as a merge can leave it)
		data = { ...data, transactions: data.transactions.map((t) => (t.id === z ? { ...t, link: '7' as Id } : t)) };
		expect(linkedWith(data, z)).toEqual([]);
		data = linkTransactions(data, z, w, at(300));
		expect(linkedWith(data, v).map((t) => t.id).sort()).toEqual([z, w, v].sort());
	});

	it('weights: only while linked; changing link drops it; unchanged is a no-op', () => {
		const first = addTransaction(empty, draft(), at(100));
		const second = addTransaction(first.data, draft(), at(100));
		const third = addTransaction(second.data, draft(), at(100));
		expect(() => setWeight(third.data, first.id, 5000, at(150))).toThrow(EditError);
		let data = linkTransactions(third.data, first.id, second.id, at(200));
		data = setWeight(data, first.id, 5000, at(300));
		expect(data.transactions.find((t) => t.id === first.id)).toMatchObject({ weight: 5000, edited: 300 });
		expect(setWeight(data, first.id, 5000, at(400))).toBe(data);
		expect(() => setWeight(data, first.id, -1, at(400))).toThrow(EditError);
		expect(isValidFile(data)).toBe(true);
		// another one joining keeps it
		data = linkTransactions(data, third.id, first.id, at(500));
		expect(data.transactions.find((t) => t.id === first.id)!.weight).toBe(5000);
		data = unlinkTransaction(data, first.id, at(700));
		expect(data.transactions.find((t) => t.id === first.id)).toMatchObject({ link: null, weight: null });
	});

	it('editing a linked transaction keeps its link; a copy is not linked', () => {
		const first = addTransaction(empty, draft(), at(100));
		const second = addTransaction(first.data, draft(), at(100));
		const linked = linkTransactions(second.data, first.id, second.id, at(200));
		const link = linked.transactions[0]!.link;
		const updated = updateTransaction(linked, first.id, draft({ amount: cents(-1) }), at(300));
		expect(updated.transactions.find((t) => t.id === first.id)!.link).toBe(link);
		const copy = addTransaction(updated, toDraft(updated.transactions[0]!), at(400));
		expect(copy.data.transactions.find((t) => t.id === copy.id)!.link).toBeNull();
	});

	it('deletes', () => {
		const { data, id } = addTransaction(empty, draft(), at(100));
		expect(deleteTransaction(data, id, at(200)).transactions).toEqual([]);
	});

	it('refuses unknown categories and transactions', () => {
		expect(() => addTransaction(empty, draft({ categoryId: '42' as Id }), at(1))).toThrow(EditError);
		expect(() => updateTransaction(empty, '42' as Id, draft(), at(1))).toThrow(EditError);
	});

	it('random documents stay valid files through many edits', () => {
		for (let seed = 1; seed <= 50; seed++) {
			let data = randomDocument(seed);
			const { data: withCategory, id: categoryId } = addCategory(data, 'New', '#112233ff');
			data = withCategory;
			for (const t of data.transactions.slice(0, 5)) data = updateTransaction(data, t.id, { ...toDraft(t), description: 'edited', categoryId }, at(2_000_000_000));
			data = addTransaction(data, draft({ categoryId }), at(2_000_000_001)).data;
			const [victim] = data.transactions;
			if (victim) data = deleteTransaction(data, victim.id, at(2_000_000_002));
			expect(isValidFile(data)).toBe(true);
			expect(data.transactions).toEqual(sortNewestFirst(data.transactions));
		}
	});
});

describe('categories and accounts', () => {
	it('adds, renames and recolors categories; a used one cannot be deleted', () => {
		const { data, id } = addCategory(empty, 'Food', '#ff0000ff');
		const renamed = updateCategory(data, id, { name: 'Groceries', color: '#00ff00ff' });
		expect(renamed.categories).toEqual([{ id, name: 'Groceries', color: '#00FF00FF' }]);
		const used = addTransaction(renamed, draft({ categoryId: id }), at(1)).data;
		expect(categoryUsage(used).get(id)).toEqual({ transactions: 1, recurring: 0 });
		expect(() => deleteCategory(used, id)).toThrow('used by 1 transaction');
		expect(deleteCategory(renamed, id).categories).toEqual([]);
	});

	it('only a changed balance stamps an account', () => {
		const data = addAccount(empty, 'Bank', cents(100), at(1));
		const { id } = data.accounts[0]!;
		expect(id).toMatch(/^[1-9]\d*$/);
		expect(updateAccount(data, id, { name: 'Checking' }, at(2)).accounts[0]).toEqual({ id, name: 'Checking', amount: 100, edited: 1 });
		expect(updateAccount(data, id, { amount: cents(150) }, at(3)).accounts[0]).toEqual({ id, name: 'Bank', amount: 150, edited: 3 });
		expect(deleteAccount(data, id).accounts).toEqual([]);
		// a second one gets another id
		expect(addAccount(data, 'Bank', cents(1), at(2)).accounts[1]!.id).not.toBe(id);
	});

	it('refuses to change an account that is gone, or that a sync changed meanwhile', () => {
		const data = addAccount(empty, 'Bank', cents(100), at(1));
		const seen = data.accounts[0]!;
		const synced = updateAccount(data, seen.id, { amount: cents(5) }, at(2));
		expect(() => updateAccount(synced, seen.id, { amount: cents(1) }, at(3), seen)).toThrow(EditError);
		expect(updateAccount(data, seen.id, { amount: cents(1) }, at(3), seen).accounts[0]!.amount).toBe(1);
		const gone = deleteAccount(data, seen.id);
		expect(() => updateAccount(gone, seen.id, { amount: cents(1) }, at(3))).toThrow(EditError);
		expect(() => deleteAccount(gone, seen.id)).toThrow(EditError);
	});

	it('returns the same data for changes that change nothing (no undo entry)', () => {
		const withAccount = addAccount(empty, 'Bank', cents(100), at(1));
		expect(updateAccount(withAccount, withAccount.accounts[0]!.id, { name: 'Bank', amount: cents(100) }, at(2))).toBe(withAccount);
		const { data, id } = addCategory(empty, 'Food', '#00ff00ff');
		expect(updateCategory(data, id, { name: 'Food', color: '#00FF00FF' })).toBe(data);
		expect(deleteTransaction(data, '42' as Id, at(2))).toBe(data);
	});

	it('adjusts a balance by a payment', () => {
		const data = addAccount(addAccount(empty, 'Bank', cents(100), at(1)), 'Wallet', cents(20), at(1));
		const [bank, wallet] = data.accounts;
		const paid = adjustAccount(data, wallet!.id, cents(-30), at(4));
		expect(paid.accounts).toEqual([bank, { ...wallet, amount: -10, edited: 4 }]);
		expect(() => adjustAccount(data, '42' as Id, cents(-30), at(4))).toThrow(EditError);
	});
});

describe('changed elsewhere meanwhile', () => {
	it('refuses to overwrite a transaction or category changed since editing started', () => {
		let { data } = addTransaction(empty, draft({ description: 'Bread' }), at(1));
		const seen = data.transactions[0]!;
		expect(updateTransaction(data, seen.id, draft({ description: 'Rolls' }), at(2), seen).transactions[0]!.description).toBe('Rolls');
		const elsewhere = updateTransaction(data, seen.id, draft({ description: 'Cake' }), at(2));
		expect(() => updateTransaction(elsewhere, seen.id, draft({ description: 'Rolls' }), at(3), seen)).toThrow('“Cake” was changed elsewhere meanwhile');
		expect(() => updateTransaction(deleteTransaction(data, seen.id, at(2)), seen.id, draft(), at(3), seen)).toThrow('no longer exists');

		data = addCategory(data, 'Food', '#112233FF').data;
		const category = data.categories[0]!;
		const renamed = updateCategory(data, category.id, { name: 'Groceries' });
		expect(() => updateCategory(renamed, category.id, { color: '#445566FF' }, category)).toThrow(EditError);
		expect(updateCategory(data, category.id, { color: '#445566FF' }, category).categories[0]!.color).toBe('#445566FF');
	});
});

describe('text the file format rejects', () => {
	it('becomes valid: a lone surrogate turns into U+FFFD, NUL is dropped', () => {
		const half = 'Caf\ud83d!\0';
		let { data } = addTransaction(empty, draft({ description: half }), at(1));
		data = addCategory(data, half, '#112233FF').data;
		data = addAccount(data, half, cents(0), at(1));
		data = updateAccount(data, data.accounts[0]!.id, { name: 'ok\ud800' }, at(2));
		data = updateCategory(data, data.categories[0]!.id, { name: '\udfff' });
		expect(isValidFile(data)).toBe(true);
		expect(data.transactions[0]!.description).toBe('Caf\ufffd!');
		expect(data.accounts[0]!.name).toBe('ok\ufffd');
		expect(data.categories[0]!.name).toBe('\ufffd');
		// a whole emoji stays
		expect(addTransaction(empty, draft({ description: '😀' }), at(1)).data.transactions[0]!.description).toBe('😀');
	});
});

describe('suggestions', () => {
	const data = [
		draft({ description: 'Supermarket', amount: cents(-10), date: '2026-01-01' as CivilDate }),
		draft({ description: 'Supermarket', amount: cents(-20), date: '2026-02-01' as CivilDate }),
		draft({ description: 'Super Sushi', date: '2026-01-05' as CivilDate }),
		draft({ description: 'The supermarket at the station', date: '2026-01-06' as CivilDate }),
	].reduce((d, t, i) => addTransaction(d, t, at(i)).data, empty);

	it('suggests matching descriptions, prefix matches and frequent ones first', () => {
		expect(suggestDescriptions(data, 'super')).toEqual(['Supermarket', 'Super Sushi', 'The supermarket at the station']);
		expect(suggestDescriptions(data, 'station')).toEqual(['The supermarket at the station']);
		// the exact text itself isn't suggested
		expect(suggestDescriptions(data, 'Supermarket')).toEqual(['The supermarket at the station']);
	});

	it('prefills from the latest use of a description', () => {
		expect(lastUseOf(data, 'Supermarket')).toEqual({ categoryId: NO_CATEGORY, amount: -20 });
		expect(lastUseOf(data, 'Unknown')).toBeNull();
	});
});
