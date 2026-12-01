import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	addTransaction,
	cents,
	deleteTransaction,
	FORMAT_VERSION,
	linkTransactions,
	NO_CATEGORY,
	parseCashGuard,
	serializeCashGuard,
	updateTransaction,
	type CashGuardData,
	type CivilDate,
	type ParseResult,
	type UtcSeconds,
} from '../../src/core';
import { randomDocument } from './random-data';

const FIXTURES = fileURLToPath(new URL('../fixtures', import.meta.url));
const EXAMPLE = fileURLToPath(new URL('../../data/examples/example.json', import.meta.url));

function parsed(content: string): CashGuardData {
	const result = parseCashGuard(content);
	if (!result.ok) throw new Error(JSON.stringify(result.errors, null, 2));
	return result.data;
}

function errorsOf(result: ParseResult): string[] {
	return result.ok ? [] : result.errors.map((e) => `${e.path}: ${e.message}`);
}

/** Minimal valid document with the given extra fields for one transaction. */
function doc(transaction: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): string {
	return JSON.stringify({
		Version: FORMAT_VERSION,
		Categories: [{ ID: '7', Name: 'Food', Color: '#FF0000FF' }],
		Accounts: [{ ID: '3', Name: 'Bank', Amount: '+1.00', Edited: '01.01.2026 10:00:00' }],
		Recurring: [],
		Transactions: [
			{
				ID: '1',
				Date: '01.01.2026',
				Category: '7',
				Amount: '-1.00',
				Description: 'x',
				Added: '01.01.2026 10:00:00',
				Edited: '01.01.2026 10:00:00',
				Link: '',
				Weight: '',
				...transaction,
			},
		],
		...extra,
	});
}

describe('round trip (byte-identical, as the former C++ client wrote them)', () => {
	it.each(readdirSync(FIXTURES).filter((name) => name.endsWith('.json')))('fixture %s', (name) => {
		const content = readFileSync(`${FIXTURES}/${name}`, 'utf8');
		expect(serializeCashGuard(parsed(content))).toBe(content);
	});

	it.skipIf(!existsSync(EXAMPLE))('data/examples/example.json', () => {
		const content = readFileSync(EXAMPLE, 'utf8');
		const data = parsed(content);
		expect(data.transactions.length).toBeGreaterThan(1000);
		expect(serializeCashGuard(data)).toBe(content);
	});

	it('random documents: serialize -> parse -> serialize is stable and lossless', () => {
		for (let seed = 1; seed <= 300; seed++) {
			const data = randomDocument(seed);
			const text = serializeCashGuard(data);
			const again = parsed(text);
			expect(again).toEqual(data);
			expect(serializeCashGuard(again)).toBe(text);
		}
	});

	it('escapes strings exactly like rapidjson', () => {
		const data = parsed(doc());
		const description = '\u0001\u001f"\\\n\t\r\b\f/\u007f€🍕\u2028';
		const text = serializeCashGuard({ ...data, transactions: [{ ...data.transactions[0]!, description }] });
		expect(text).toContain('"Description": "\\u0001\\u001F\\"\\\\\\n\\t\\r\\b\\f/\u007f€🍕\u2028"');
	});

	it('does not write category 0', () => {
		const data = parsed(doc());
		const text = serializeCashGuard({ ...data, categories: [...data.categories, { id: NO_CATEGORY, name: 'none', color: '#000000FF' }] });
		expect(text).toBe(serializeCashGuard(data));
	});

	it('empty file is an empty database', () => {
		expect(parsed('')).toEqual({ categories: [], accounts: [], recurring: [], transactions: [] });
	});

	it('sorts transactions newest first; reads and writes links', () => {
		const t = (id: string, date: string, link: string) => ({ ID: id, Date: date, Category: '0', Amount: '-1.00', Description: id, Added: '01.01.2020 00:00:00', Edited: '01.01.2020 00:00:00', Link: link, Weight: '' });
		const content = JSON.stringify({ Version: FORMAT_VERSION, Categories: [], Accounts: [], Recurring: [], Transactions: [t('5', '01.01.2020', ''), t('6', '01.01.2021', '77'), t('7', '02.01.2020', '77')] });
		const data = parsed(content);
		expect(data.transactions.map((x) => [x.id, x.link])).toEqual([['6', '77'], ['7', '77'], ['5', null]]);
		expect(serializeCashGuard(data)).toContain('"Link": ""');
		expect(parsed(serializeCashGuard(data))).toEqual(data);
	});
});

describe('validation', () => {
	it('accepts the minimal document', () => {
		expect(errorsOf(parseCashGuard(doc()))).toEqual([]);
	});

	it('reports problems with their location instead of throwing', () => {
		expect(errorsOf(parseCashGuard('{'))[0]).toMatch(/^: Not valid JSON/);
		expect(errorsOf(parseCashGuard('[]'))).toEqual([': The file must contain a JSON object']);
		expect(errorsOf(parseCashGuard(doc({}, { Version: 'cgt_0.3.0' })))).toEqual(['Version: Unsupported version "cgt_0.3.0", expected "cgt_0.7.0"']);
		expect(errorsOf(parseCashGuard(doc({}, { Version: 'cgt_0.10.0' })))).toEqual([
			'Version: The file was written by a newer version of CashGuard (format "cgt_0.10.0"). Update the app (restart it) to open it.',
		]);
		// half of a UTF-16 pair can only come from an escape; a whole pair is fine
		expect(errorsOf(parseCashGuard(doc({ Description: '\ud800' })))).toEqual(['Transactions[0].Description: Must not contain an invalid character (a lone surrogate escape)']);
		expect(errorsOf(parseCashGuard(doc({ Description: 'x\udc00' })))).toHaveLength(1);
		expect(errorsOf(parseCashGuard(doc({ Description: '💶' })))).toEqual([]);
		expect(errorsOf(parseCashGuard(doc({ Amount: 'lots' })))).toEqual(['Transactions[0].Amount: Invalid amount: "lots"']);
		expect(errorsOf(parseCashGuard(doc({ Amount: 12 })))).toEqual(['Transactions[0].Amount: Must be a string']);
		expect(errorsOf(parseCashGuard(doc({ Date: '31.02.2026' })))).toEqual(['Transactions[0].Date: Invalid date (expected DD.MM.YYYY, years 1000–9999): "31.02.2026"']);
		expect(errorsOf(parseCashGuard(doc({ Category: '8' })))).toEqual(['Transactions[0].Category: Unknown category id 8']);
		expect(errorsOf(parseCashGuard(doc({ Description: undefined })))).toEqual(['Transactions[0].Description: Missing']);
		expect(errorsOf(parseCashGuard(doc({}, { Accounts: undefined })))).toEqual(['Accounts: Missing']);
		expect(errorsOf(parseCashGuard(doc({}, { Version: undefined })))).toEqual(['Version: Missing']);
		expect(errorsOf(parseCashGuard(doc({}, { Version: 4 })))).toEqual(['Version: Must be a string']);
		expect(errorsOf(parseCashGuard(doc({}, { Accounts: ['x'] })))).toEqual(['Accounts[0]: Must be an object']);
		expect(errorsOf(parseCashGuard(doc({ Link: 'x' })))).toEqual(['Transactions[0].Link: Invalid link id (or empty: none): "x"']);
		expect(errorsOf(parseCashGuard(doc({ Link: undefined })))).toEqual(['Transactions[0].Link: Missing']);
		for (const weight of ['-1', '0,5', '0.12345', '1000000.0001', '.5', 'x'])
			expect(errorsOf(parseCashGuard(doc({ Link: '7', Weight: weight })))).toEqual([`Transactions[0].Weight: Invalid weight (e.g. 0.5, or empty: none): "${weight}"`]);
		expect(parsed(doc({ Link: '7', Weight: '0.5' })).transactions[0]!.weight).toBe(5000);
		// only as written: no extra zeros (so files round-trip byte for byte), no weight without a link, no link 0
		for (const weight of ['00.5', '0.50', '1.0', '01'])
			expect(errorsOf(parseCashGuard(doc({ Link: '7', Weight: weight })))).toEqual([`Transactions[0].Weight: Invalid weight (e.g. 0.5, or empty: none): "${weight}"`]);
		expect(errorsOf(parseCashGuard(doc({ Weight: '0.5' })))).toEqual(['Transactions[0].Weight: Must be empty for a transaction without a link']);
		expect(errorsOf(parseCashGuard(doc({ Link: '0' })))).toEqual(['Transactions[0].Link: Invalid link id (or empty: none): "0"']);
		expect(errorsOf(parseCashGuard(doc({ Description: 'a\u0000b' })))).toEqual(['Transactions[0].Description: Must not contain a NUL character']);
		expect(errorsOf(parseCashGuard(' '))[0]).toMatch(/^: Not valid JSON/);
	});

	it('normalizes colors to uppercase', () => {
		const data = parsed(doc({}, { Categories: [{ ID: '7', Name: 'Food', Color: '#ff00aaff' }] }));
		expect(data.categories[0]!.color).toBe('#FF00AAFF');
	});

	it('reports duplicate ids', () => {
		const categories = [{ ID: '7', Name: 'a', Color: '#000000FF' }, { ID: '7', Name: 'b', Color: '#000000FF' }];
		expect(errorsOf(parseCashGuard(doc({}, { Categories: categories })))).toEqual(['Categories[1].ID: Duplicate category id 7']);
		const account = { ID: '3', Name: 'Bank', Amount: '+1.00', Edited: '01.01.2026 10:00:00' };
		expect(errorsOf(parseCashGuard(doc({}, { Accounts: [account, { ...account, Name: 'Cash' }] })))).toEqual(['Accounts[1].ID: Duplicate account id 3']);
		expect(errorsOf(parseCashGuard(doc({}, { Accounts: [{ ...account, ID: undefined }] })))).toEqual(['Accounts[0].ID: Missing']);
	});

	it('reads no versions from before the app was in use, nor the one with split transactions', () => {
		for (const version of ['cgt_0.4.0', 'cgt_0.5.0', 'cgt_0.6.0'])
			expect(errorsOf(parseCashGuard(doc({}, { Version: version })))).toEqual([`Version: Unsupported version "${version}", expected "cgt_0.7.0"`]);
		expect(errorsOf(parseCashGuard(doc({}, { Recurring: undefined })))).toEqual(['Recurring: Missing']);
	});

	it('reads and checks recurring transactions', () => {
		const template = {
			ID: '9', Description: 'Savings plan', Category: '7', Amount: '', Account: '', Every: '1', Unit: 'month', Days: '1,8,15,22',
			Start: '01.12.2026', End: '', Handled: '', Edited: '01.01.2026 10:00:00',
		};
		const one = (changes: Record<string, unknown>) => doc({}, { Recurring: [{ ...template, ...changes }] });
		expect(parsed(one({})).recurring).toEqual([
			{
				id: '9', description: 'Savings plan', categoryId: '7', amount: null, accountId: null, schedule: { unit: 'month', every: 1, days: [1, 8, 15, 22] },
				start: '2026-12-01', end: null, handled: null, edited: Date.UTC(2026, 0, 1, 10) / 1000,
			},
		]);
		expect(parsed(one({ Amount: '-50.00', Account: '3', Unit: 'week', Days: '1,7', Every: '2', End: '31.12.2027', Handled: '07.12.2026' })).recurring[0]).toMatchObject({
			amount: -5000, accountId: '3', schedule: { unit: 'week', every: 2, days: [1, 7] }, end: '2027-12-31', handled: '2026-12-07',
		});
		expect(errorsOf(parseCashGuard(one({ Days: '8,1' })))).toEqual(['Recurring[0].Days: Invalid days (expected e.g. "1,15", 1–31, ascending): "8,1"']);
		expect(errorsOf(parseCashGuard(one({ Days: '1,1' })))).toHaveLength(1);
		expect(errorsOf(parseCashGuard(one({ Days: '32' })))).toHaveLength(1);
		expect(errorsOf(parseCashGuard(one({ Unit: 'week', Days: '8' })))).toEqual(['Recurring[0].Days: Invalid weekdays (expected e.g. "1,5", 1 = Monday … 7 = Sunday, ascending): "8"']);
		expect(errorsOf(parseCashGuard(one({ Unit: 'day' })))).toEqual(['Recurring[0].Unit: Invalid unit (expected month or week): "day"']);
		expect(errorsOf(parseCashGuard(one({ Every: '0' })))).toHaveLength(1);
		expect(errorsOf(parseCashGuard(one({ Every: '1000' })))).toHaveLength(1);
		expect(errorsOf(parseCashGuard(one({ End: '30.11.2026' })))).toEqual(['Recurring[0].End: Must not be before the start']);
		expect(errorsOf(parseCashGuard(one({ Amount: 'x' })))).toEqual(['Recurring[0].Amount: Invalid amount (or empty: asked each time): "x"']);
		expect(errorsOf(parseCashGuard(one({ Start: '' })))).toHaveLength(1);
		expect(errorsOf(parseCashGuard(one({ Handled: undefined })))).toEqual(['Recurring[0].Handled: Missing']);
		expect(errorsOf(parseCashGuard(doc({}, { Recurring: [template, template] })))).toEqual(['Recurring[1].ID: Duplicate recurring transaction id 9']);
		// a category deleted meanwhile (e.g. in the C++ client, which doesn't know templates): no category
		const orphan = parseCashGuard(one({ Category: '8' }));
		expect(orphan.ok && orphan.data.recurring[0]!.categoryId).toBe(NO_CATEGORY);
		expect(orphan.warnings).toEqual([{ path: 'Recurring[0].Category', message: 'Unknown category id 8; it will use no category' }]);
	});

	it('rejects the reserved category id 0', () => {
		expect(errorsOf(parseCashGuard(doc({}, { Categories: [{ ID: '0', Name: 'x', Color: '#000000FF' }] })))).toContain('Categories[0].ID: Category id 0 is reserved for "no category"');
	});

	it('warns about unknown keys (they are dropped on save)', () => {
		const result = parseCashGuard(doc({ Note: 'hi' }, { Budgets: [] }));
		expect(result.ok).toBe(true);
		expect(result.warnings.map((w) => w.path)).toEqual(['Budgets', 'Transactions[0].Note']);
	});
});

describe('formatting after edits (each transaction’s text is kept per object)', () => {
	it('gives the same text as formatting fresh data, after random edits', () => {
		const parsed = parseCashGuard(readFileSync(`${FIXTURES}/edge-cases.json`, 'utf8'));
		if (!parsed.ok) throw new Error('fixture');
		let data: CashGuardData = parsed.data;
		serializeCashGuard(data);
		let seed = 7;
		const random = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
		const date = () => `20${10 + random(16)}-${String(1 + random(12)).padStart(2, '0')}-${String(1 + random(28)).padStart(2, '0')}` as CivilDate;
		for (let i = 0; i < 200; i++) {
			const now = (1_900_000_000 + i) as UtcSeconds;
			const pick = data.transactions[random(data.transactions.length)]!;
			const draft = { date: date(), description: `edit ${i}`, categoryId: NO_CATEGORY, amount: cents(random(10_000) - 5_000) };
			switch (random(4)) {
				case 0:
					data = addTransaction(data, draft, now).data;
					break;
				case 1:
					data = deleteTransaction(data, pick.id, now);
					break;
				case 2:
					data = updateTransaction(data, pick.id, draft, now);
					break;
				default: {
					const other = data.transactions[random(data.transactions.length)]!;
					if (other.id !== pick.id) data = linkTransactions(data, pick.id, other.id, now);
				}
			}
			if (i % 20 === 0 || i === 199) expect(serializeCashGuard(data)).toBe(serializeCashGuard(structuredClone(data)));
		}
	});

	it('sorts transactions that aren’t in order', () => {
		const parsed = parseCashGuard(readFileSync(`${FIXTURES}/edge-cases.json`, 'utf8'));
		if (!parsed.ok) throw new Error('fixture');
		const shuffled = { ...parsed.data, transactions: [...parsed.data.transactions].reverse() };
		expect(serializeCashGuard(shuffled)).toBe(serializeCashGuard(parsed.data));
	});
});
