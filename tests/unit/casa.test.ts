// Smart Engage is bank-wide (Nimit, 2026-12-02): savings accounts and debit cards are product types next to credit
// cards. Stage 1: the catalogue, scope by product type, the demo savings data, its signals, and the knowledge.
// Tests that need the bank's data skip where it isn't on disk (CI).
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { cardLogos, catalogueByLine, holdersSql, lineOf, logosFor, scopeText } from '../../server/logos';
import { idsByLine, lineOfId, linesOfScope } from '../../server/productLines';
import { resolveSignalSql, signalsFor } from '../../server/signals';
import { resolveTenant } from '../../server/tenants';
import { runWarehouseQuery, warehouseAvailable, warehousePath } from '../../server/warehouse';
import { seedKnowledgeBase } from '../../server/knowledge';

const YES = resolveTenant('TEN-YES')!;
const HAS = warehouseAvailable('yesbank') && (() => {
  try {
    runWarehouseQuery('yesbank', 'SELECT 1 FROM accounts LIMIT 1');
    return true;
  } catch {
    return false;
  }
})();

describe('the catalogue: three product types', () => {
  it('each bank has credit cards, savings accounts and debit cards; a debit card names its account', () => {
    const groups = catalogueByLine(logosFor(YES));
    expect(groups.map((g) => g.label)).toEqual(['Credit cards', 'Savings accounts', 'Debit cards']);
    const sav = groups.find((g) => g.line === 'savings')!.items;
    expect(sav.map((s) => s.tier)).toEqual(expect.arrayContaining(['salary', 'premium']));
    for (const s of sav) expect(logosFor(YES).some((d) => d.logo_id === s.debit_card && lineOf(d) === 'debit_card')).toBe(true);
    expect(cardLogos(YES).every((l) => lineOf(l) === 'credit_card')).toBe(true);
  });

  it('a scope may name any product; its types follow from its ids', () => {
    expect(lineOfId('yes_ace')).toBe('credit_card');
    expect(lineOfId('yes_sa_pro_max')).toBe('savings');
    expect(lineOfId('yes_dc_signature')).toBe('debit_card');
    expect(idsByLine(['yes_ace', 'yes_sa_value'])).toMatchObject({ credit_card: ['yes_ace'], savings: ['yes_sa_value'], debit_card: [] });
    expect(linesOfScope({ logos: ['yes_sa_value', 'yes_dc_rupay'] })).toEqual(['savings', 'debit_card']);
    expect(scopeText({ all: true }, logosFor(YES))).toBe('All products');
  });

  it('holders: cardholders, account holders or debit cardholders, by the type of each id; old card scopes unchanged', () => {
    expect(holdersSql({ logos: ['yes_ace'] })).toBe("SELECT DISTINCT customer_id FROM cards WHERE logo_id IN ('yes_ace')");
    expect(holdersSql({ logos: ['yes_sa_pro_max'] })).toMatch(/FROM accounts WHERE product_id IN \('yes_sa_pro_max'\)/);
    expect(holdersSql({ logos: ['yes_ace', 'yes_dc_rupay'] })).toMatch(/FROM cards[\s\S]*UNION[\s\S]*FROM debit_cards/);
    expect(holdersSql({ all: true })).toBe('SELECT DISTINCT customer_id FROM cards');
  });
});

describe('the demo savings data', () => {
  it.skipIf(!HAS)('looks like a bank: inoperative means 2+ years without a customer transaction, salary on salary accounts, mandates and deposits on accounts', () => {
    const db = new DatabaseSync(warehousePath('yesbank'), { readOnly: true });
    const one = (sql: string) => Number(Object.values(db.prepare(sql).get() as Record<string, number>)[0]);
    const asOf = String(Object.values(db.prepare('SELECT MAX(transaction_date) AS d FROM transactions').get() as Record<string, string>)[0]);
    expect(one("SELECT COUNT(*) FROM accounts WHERE status = 'inoperative' AND julianday('" + asOf + "') - julianday(last_customer_txn_date) < 730")).toBe(0);
    expect(one("SELECT COUNT(*) FROM account_txns t JOIN accounts a USING (account_id) WHERE a.status = 'inoperative'")).toBe(0);
    expect(one("SELECT COUNT(*) FROM account_txns WHERE channel = 'SALARY' AND account_id NOT IN (SELECT account_id FROM accounts WHERE is_salary = 1)")).toBe(0);
    expect(one('SELECT COUNT(*) FROM mandates WHERE account_id NOT IN (SELECT account_id FROM accounts)')).toBe(0);
    expect(one('SELECT COUNT(*) FROM debit_cards WHERE account_id NOT IN (SELECT account_id FROM accounts)')).toBe(0);
    expect(one("SELECT COUNT(*) FROM account_txns WHERE channel IN ('POS', 'ECOM') AND debit_card_id NOT IN (SELECT debit_card_id FROM debit_cards WHERE activated = 1)")).toBe(0);
    expect(one('SELECT COUNT(*) FROM balances_monthly WHERE amb < 0 OR min_balance > eom_balance * 2')).toBe(0);
    const share = one('SELECT 1.0 * COUNT(*) / (SELECT COUNT(*) FROM customers) FROM accounts');
    expect(share).toBeGreaterThan(0.8);
    expect(share).toBeLessThan(0.9);
    db.close();
  });

  it.skipIf(!HAS)('every savings and debit signal runs, within the scope, in time', () => {
    const sigs = signalsFor(YES).filter((s) => s.line === 'savings' || s.line === 'debit_card');
    expect(sigs.length).toBeGreaterThanOrEqual(19);
    for (const s of sigs) {
      const r = runWarehouseQuery('yesbank', `SELECT COUNT(*) AS n FROM (${resolveSignalSql(s.sql!, { logos: ['yes_sa_pro_max', 'yes_dc_signature'] })})`);
      expect(Number(r.rows[0].n), s.key).toBeGreaterThan(0);
    }
  }, 120_000);

  it.skipIf(!HAS)('signals follow the scope: a savings item is offered savings and customer signals, not card spend', () => {
    const keys = signalsFor(YES, ['savings']).map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['amb_3m', 'inoperative', 'tenure_months', 'read_last_message']));
    expect(keys).not.toContain('spend_90d');
    expect(keys).not.toContain('debit_spend_90d');
    expect(signalsFor(YES).map((s) => s.key)).toEqual(expect.arrayContaining(['spend_90d', 'amb_3m', 'debit_spend_90d']));
  });
});

describe('knowledge', () => {
  it('the designer knows the savings and debit rules: inoperative accounts, average balance, autopay, low balances', () => {
    const kb = seedKnowledgeBase();
    const text = kb.entries.filter((e) => e.category === 'Savings accounts' || e.category === 'Debit cards').map((e) => e.value).join(' ');
    expect(text).toMatch(/no transaction made by the customer for 2 years becomes inoperative/);
    expect(text).toMatch(/must not charge for not keeping the minimum balance/);
    expect(text).toMatch(/average monthly balance \(AMB\)/);
    expect(text).toMatch(/revoked because the balance was too low/);
    expect(text).toMatch(/Never nudge anyone with a low balance to move money out/);
  });
});
