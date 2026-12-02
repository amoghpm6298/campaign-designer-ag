// Adds savings accounts and debit cards (the liability side) to a bank's demo data warehouse.
//
//   node scripts/add-casa.mjs <bank> <warehouse.db>      e.g. yesbank data/warehouse/yesbank.db
//
// The bank exports hold credit cards only. This gives the SAME customers the liability side, so a bank-wide
// platform has something real-looking to size, analyse and measure (Nimit, 2026-12-02: realistic demo data):
//   accounts           one savings account for ~85% of customers, on a variant that fits them (server/logos.json,
//                      line "savings"): salary, digital for the young, premium for the affluent; ~7% inoperative
//                      (no customer-initiated activity for 2+ years, RBI's rule); some with KYC falling due
//   balances_monthly   13 months of average, month-end and lowest balance: growing, flat or draining (money moving
//                      to term deposits), idle large balances on premium accounts
//   account_txns       the last 92 days: salary credits (with a salary-day spike), UPI, ATM, bill pay, autopay
//                      debits, transfers, and debit card purchases (POS / online) with a spend category
//   debit_cards        one per account on its variant's linked debit card; ~70% activated, fewer for new accounts
//   mandates           UPI AutoPay / NACH / standing instructions: ~38% of active accounts; ~10% revoked lately for
//                      low balance (the moment to nudge)
//   term_deposits      FDs (~22%, some maturing within 30 days) and RDs (~9%)
//   account_products   the savings and debit variants themselves
// Seeded by the bank's name: the same input always gives the same data. Safe to re-run (tables are rebuilt).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [bank, dbPath] = process.argv.slice(2);
if (!bank || !dbPath) {
  console.error('usage: node scripts/add-casa.mjs <bank> <warehouse.db>');
  process.exit(1);
}
const all = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../server/logos.json'), 'utf8'))[bank] ?? [];
const savings = all.filter((l) => l.line === 'savings');
const debits = all.filter((l) => l.line === 'debit_card');
if (!savings.length) throw new Error(`No savings variants for "${bank}" in server/logos.json`);
const byTier = (t) => savings.find((s) => s.tier === t);

// --- a small seeded random ------------------------------------------------------
let seed = [...`casa:${bank}`].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 2166136261);
const rand = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a, b) => a + rand() * (b - a);
const int = (a, b) => Math.floor(between(a, b + 1));
/** A positive amount around `mid`, with a long right tail (money is lognormal). */
const lognormal = (mid, spread = 0.8) => {
  const u = Math.max(1e-9, rand());
  const v = rand();
  return mid * Math.exp(spread * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v));
};
const pickW = (pairs) => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [x, w] of pairs) if ((r -= w) <= 0) return x;
  return pairs[pairs.length - 1][0];
};
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const D = (iso) => Date.parse(`${iso}T00:00:00Z`);
const addDays = (iso, n) => day(D(iso) + n * 86400000);
const r100 = (n) => Math.round(n / 100) * 100;

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
const asOf = db.prepare('SELECT MAX(transaction_date) AS d FROM transactions').get().d;
const customers = db.prepare('SELECT customer_id, age, credit_limit, account_open_date, is_active FROM customers ORDER BY customer_id').all();
const limits = customers.map((c) => Number(c.credit_limit) || 0).sort((a, b) => a - b);
const p85 = limits[Math.floor(limits.length * 0.85)];

db.exec(`
  DROP TABLE IF EXISTS account_products; DROP TABLE IF EXISTS accounts; DROP TABLE IF EXISTS balances_monthly;
  DROP TABLE IF EXISTS account_txns; DROP TABLE IF EXISTS debit_cards; DROP TABLE IF EXISTS mandates; DROP TABLE IF EXISTS term_deposits;
  CREATE TABLE account_products (product_id TEXT PRIMARY KEY, line TEXT, name TEXT, tier TEXT, network TEXT, min_balance INTEGER, interest_rate REAL, annual_fee INTEGER, linked_product TEXT, rewards_rule TEXT, key_benefits TEXT);
  CREATE TABLE accounts (account_id TEXT PRIMARY KEY, customer_id TEXT, product_id TEXT, open_date TEXT, status TEXT, is_salary INTEGER, salary_amount INTEGER, last_salary_date TEXT, last_customer_txn_date TEXT, kyc_due_date TEXT);
  CREATE TABLE balances_monthly (account_id TEXT, month TEXT, amb INTEGER, eom_balance INTEGER, min_balance INTEGER);
  CREATE TABLE account_txns (account_id TEXT, customer_id TEXT, txn_date TEXT, amount INTEGER, direction TEXT, channel TEXT, category TEXT, debit_card_id TEXT);
  CREATE TABLE debit_cards (debit_card_id TEXT PRIMARY KEY, account_id TEXT, customer_id TEXT, product_id TEXT, issued_date TEXT, activated INTEGER, activated_date TEXT, status TEXT);
  CREATE TABLE mandates (mandate_id TEXT PRIMARY KEY, account_id TEXT, customer_id TEXT, type TEXT, biller_category TEXT, amount INTEGER, created_date TEXT, status TEXT, revoked_date TEXT, revoked_reason TEXT);
  CREATE TABLE term_deposits (td_id TEXT PRIMARY KEY, account_id TEXT, customer_id TEXT, type TEXT, amount INTEGER, opened_date TEXT, maturity_date TEXT, rate REAL);
`);

const insP = db.prepare('INSERT INTO account_products VALUES (?,?,?,?,?,?,?,?,?,?,?)');
for (const s of savings) insP.run(s.logo_id, 'savings', s.name, s.tier, '', s.min_balance ?? 0, s.interest_rate ?? 0, 0, s.debit_card ?? null, '', JSON.stringify(s.key_benefits ?? []));
for (const d of debits) insP.run(d.logo_id, 'debit_card', d.name, d.tier, d.network, 0, 0, d.annual_fee ?? 0, d.account ?? null, d.rewards_rule ?? '', JSON.stringify(d.key_benefits ?? []));

const insA = db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?,?,?,?,?)');
const insB = db.prepare('INSERT INTO balances_monthly VALUES (?,?,?,?,?)');
const insT = db.prepare('INSERT INTO account_txns VALUES (?,?,?,?,?,?,?,?)');
const insD = db.prepare('INSERT INTO debit_cards VALUES (?,?,?,?,?,?,?,?)');
const insM = db.prepare('INSERT INTO mandates VALUES (?,?,?,?,?,?,?,?,?,?)');
const insTD = db.prepare('INSERT INTO term_deposits VALUES (?,?,?,?,?,?,?,?)');

// The 13 months ending with the data's month, oldest first.
const months = [];
for (let i = 12; i >= 0; i--) {
  const d = new Date(D(asOf));
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - i);
  months.push(d.toISOString().slice(0, 7));
}
const txFrom = addDays(asOf, -91);
const CATEGORIES = [['grocery', 30], ['dining', 14], ['fuel', 12], ['online_shopping', 18], ['utilities', 6], ['travel', 5], ['electronics', 4], ['others', 11]];
const BILLERS = [['OTT subscription', 20], ['Mobile and broadband', 18], ['Insurance premium', 14], ['Mutual fund SIP', 18], ['Loan EMI', 14], ['Credit card bill', 10], ['Electricity', 6]];

let nA = 0, nT = 0, nD = 0, nM = 0, nTD = 0;
db.exec('BEGIN');
for (const c of customers) {
  if (rand() > 0.85) continue;
  const id = String(c.customer_id);
  const age = Number(c.age) || 35;
  const affluent = Number(c.credit_limit) >= p85;
  // Which variant fits them.
  const salaried = rand() < 0.3;
  const variant = salaried
    ? byTier('salary') ?? savings[0]
    : affluent && rand() < 0.7
      ? byTier('premium') ?? savings[0]
      : age < 30 && byTier('digital') && rand() < 0.55
        ? byTier('digital')
        : pickW([[byTier('regular') ?? byTier('digital') ?? savings[0], 55], [byTier('mid') ?? savings[0], 45]]);
  const accountId = `SA${id}`;
  nA++;
  const openDate = addDays(asOf, -int(30, 3000));
  const inoperative = rand() < 0.07 && D(openDate) < D(asOf) - 800 * 86400000;
  const lastCustomerTxn = inoperative ? addDays(asOf, -int(731, 1600)) : addDays(asOf, -int(0, 25));
  const kycDue = rand() < 0.06 ? addDays(asOf, int(-45, 60)) : null;
  // Salary: everyone on the salary variant, and ~10% of others. ~12% of them stopped (changed jobs) 2-6 months ago.
  const isSalary = !inoperative && (variant.tier === 'salary' || rand() < 0.1);
  const salaryAmount = isSalary ? r100(Math.min(400000, Math.max(18000, lognormal(60000, 0.6)))) : 0;
  const salaryStoppedMonthsAgo = isSalary && rand() < 0.12 ? int(2, 6) : 0;
  const salaryDay = rand() < 0.6 ? 1 : 28;
  const lastSalary = isSalary ? (() => {
    const d = new Date(D(asOf));
    d.setUTCMonth(d.getUTCMonth() - salaryStoppedMonthsAgo - (d.getUTCDate() >= salaryDay ? 0 : 1));
    d.setUTCDate(salaryDay);
    return d.toISOString().slice(0, 10);
  })() : null;
  insA.run(accountId, id, variant.logo_id, openDate, inoperative ? 'inoperative' : 'active', isSalary ? 1 : 0, salaryAmount || null, lastSalary, lastCustomerTxn, kycDue);

  // Balances: a base for the variant, then a trend (draining to term deposits, flat, or growing).
  const base = inoperative
    ? lognormal(1500, 1)
    : { digital: lognormal(6000, 0.9), regular: lognormal(22000, 0.8), mid: lognormal(45000, 0.8), premium: lognormal(320000, 0.9), salary: lognormal(Math.max(15000, salaryAmount * 0.6), 0.6) }[variant.tier] ?? lognormal(25000, 0.8);
  const trend = inoperative ? 0 : pickW([[-0.045, 20], [0, 65], [0.04, 15]]);
  const openMonth = openDate.slice(0, 7);
  months.forEach((m, i) => {
    if (m < openMonth) return;
    const level = Math.max(0, base * (1 + trend * (i - 12)) * between(0.85, 1.15));
    const amb = Math.round(level);
    insB.run(accountId, m, amb, Math.round(level * between(0.75, 1.25)), Math.round(level * between(0.2, 0.85)));
  });

  // The debit card on the variant's linked card.
  const debitVariant = debits.find((d) => d.logo_id === variant.debit_card) ?? debits[0];
  let debitId = null;
  let debitActive = false;
  if (debitVariant && rand() < 0.95) {
    debitId = `DC${id}`;
    const isNew = D(openDate) > D(asOf) - 60 * 86400000;
    debitActive = !inoperative && rand() < (isNew ? 0.45 : variant.tier === 'salary' ? 0.82 : 0.7);
    const issued = addDays(openDate, int(0, 10));
    insD.run(debitId, accountId, id, debitVariant.logo_id, issued, debitActive ? 1 : 0, debitActive ? addDays(issued, int(1, 40)) : null, inoperative ? 'blocked' : 'active');
    nD++;
  }

  // Mandates (UPI AutoPay, NACH, standing instructions).
  const mandates = [];
  if (!inoperative && rand() < 0.38) {
    const n = pickW([[1, 50], [2, 30], [3, 14], [4, 6]]);
    for (let k = 0; k < n; k++) {
      const revoked = rand() < 0.1;
      const created = addDays(asOf, -int(20, 900));
      const m = { id: `MD${id}${k}`, type: pickW([['UPI_AUTOPAY', 60], ['NACH', 30], ['SI', 10]]), biller: pickW(BILLERS), amount: r100(lognormal(1500, 0.9)) || 199 };
      const revokedDate = revoked ? addDays(asOf, -int(1, 90)) : null;
      insM.run(m.id, accountId, id, m.type, m.biller, m.amount, created, revoked ? 'revoked' : 'active', revokedDate, revoked ? pickW([['Insufficient balance', 75], ['Cancelled by customer', 25]]) : null);
      if (!revoked) mandates.push(m);
      nM++;
    }
  }

  // Term deposits.
  if (!inoperative && rand() < 0.22) {
    const opened = addDays(asOf, -int(30, 900));
    const maturing = rand() < 0.1;
    insTD.run(`FD${id}`, accountId, id, 'FD', r100(lognormal(200000, 0.8)), opened, maturing ? addDays(asOf, int(1, 30)) : addDays(asOf, int(31, 900)), Math.round(between(6.5, 7.6) * 100) / 100);
    nTD++;
  }
  if (!inoperative && rand() < 0.09) {
    insTD.run(`RD${id}`, accountId, id, 'RD', r100(lognormal(4000, 0.7)), addDays(asOf, -int(30, 700)), addDays(asOf, int(30, 700)), Math.round(between(6.2, 7.1) * 100) / 100);
    nTD++;
  }

  // The last 92 days of account activity (none for an inoperative account: only what the bank posts, left out).
  if (inoperative) continue;
  const tx = (date, amount, direction, channel, category = null, card = null) => {
    if (date < txFrom || date > asOf || date < openDate) return;
    insT.run(accountId, id, date, Math.max(1, Math.round(amount)), direction, channel, category, card);
    nT++;
  };
  const active = rand() < 0.85; // some active accounts barely move
  const perMonth = (n) => (active ? n : n * 0.2);
  for (let back = 0; back < 92; back++) {
    const date = addDays(asOf, -back);
    const dom = Number(date.slice(8, 10));
    if (isSalary && dom === salaryDay && (!lastSalary || date <= lastSalary)) tx(date, salaryAmount, 'credit', 'SALARY', 'salary');
    // Spending clusters after salary day.
    const boost = isSalary && dom >= salaryDay && dom <= salaryDay + 5 ? 2.2 : 1;
    if (rand() < (perMonth(age < 35 ? 7 : 4) / 30) * boost) tx(date, lognormal(450, 0.9), 'debit', 'UPI', pickW(CATEGORIES));
    if (rand() < perMonth(1.2) / 30) tx(date, r100(lognormal(4000, 0.5)), 'debit', 'ATM', 'cash');
    if (rand() < perMonth(1.5) / 30) tx(date, lognormal(1800, 0.7), 'debit', 'BILLPAY', 'utilities');
    if (rand() < perMonth(1) / 30) tx(date, lognormal(9000, 1), rand() < 0.55 ? 'credit' : 'debit', pickW([['NEFT', 40], ['IMPS', 60]]), 'transfer');
    if (rand() < perMonth(0.3) / 30) tx(date, r100(lognormal(15000, 0.8)), 'credit', 'CASH', 'cash deposit');
    if (debitActive && rand() < (perMonth(variant.tier === 'premium' ? 5 : 3) / 30) * boost) tx(date, lognormal(1600, 0.9), 'debit', rand() < 0.5 ? 'POS' : 'ECOM', pickW(CATEGORIES), debitId);
    for (const m of mandates) if (dom === 5) tx(date, m.amount, 'debit', m.type === 'NACH' ? 'NACH' : 'AUTOPAY', m.biller);
  }
}
db.exec('COMMIT');
db.exec(`
  CREATE INDEX ix_accounts_customer ON accounts(customer_id);
  CREATE INDEX ix_balances_account ON balances_monthly(account_id, month);
  CREATE INDEX ix_atx_account ON account_txns(account_id);
  CREATE INDEX ix_atx_date ON account_txns(txn_date);
  CREATE INDEX ix_atx_debit ON account_txns(debit_card_id) WHERE debit_card_id IS NOT NULL;
  CREATE INDEX ix_debit_customer ON debit_cards(customer_id);
  CREATE INDEX ix_mandates_account ON mandates(account_id);
  CREATE INDEX ix_td_account ON term_deposits(account_id);
  ANALYZE;
`);
console.log(`${dbPath}: ${nA} savings accounts, ${nD} debit cards, ${nM} mandates, ${nTD} term deposits, ${nT} account transactions (as of ${asOf}).`);
