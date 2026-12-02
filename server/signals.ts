// The signals menu: named, defined facts about a customer that the agent may
// use by name — in bucket rules now; in switches, personal words in copy and
// incentive eligibility in later phases. The agent never writes what a signal
// means: each definition (and, for banks with data, the SQL behind it) is owned
// here. Like the link registry, code checks every reference.
//
// Data signals are worked out from the bank's warehouse. The engine cannot
// supply them yet, so they are "proposed": the canvas says so.
import { diskCached } from './diskCache';
import type { TenantConfig } from './tenants';
import { runWarehouseQuery, warehouseAvailable } from './warehouse';
import { idsByLine, type ProductLine } from './productLines';

export type SignalType = 'number' | 'money' | 'days' | 'category' | 'bool';
export type SignalUse = 'rule' | 'switch' | 'copy' | 'eligibility';

export interface Signal {
  key: string;
  label: string;
  type: SignalType;
  /** profile: who they are · behaviour: what they did · journey: what they did in this campaign. */
  kind: 'profile' | 'behaviour' | 'journey';
  /** What it means, in plain words. */
  definition: string;
  /** SQL over the warehouse returning (customer_id, value). Data signals only; never shown to the agent. */
  sql?: string;
  /** Category signals: the values it takes (filled from the data). */
  values?: string[];
  usableIn: SignalUse[];
  /** live: the engine can evaluate it today · proposed: designed, not yet supplied by the engine. */
  status: 'live' | 'proposed';
  /** restricted: may route people, never appears in message copy. */
  sensitivity: 'normal' | 'restricted';
  /** The product type it is about (absent: about the customer, any product). Savings and debit since 2026-12-02. */
  line?: ProductLine;
}

// Signal SQL is written with three placeholders, filled in when it runs (resolveSignalSql):
//   {{ASOF}}   "today": the last date in the data, or a past date (the 90-day trend replays the rules);
//   {{TX}}     the transactions that count: only the scoped logos' cards, and none after "today";
//   {{CARDS}}  the cards that count: only the scoped logos, and none issued after "today".
//   {{ACCOUNTS}} the savings accounts that count: the scoped savings variants (all, if the scope names none), opened by "today";
//   {{DEBIT}}    the debit cards that count: the scoped debit variants (all, if none), issued by "today";
//   {{ATX}}      account transactions on those accounts, none after "today".
// So every rule, size and trend counts within the flow's or campaign's scope, and nobody writes a product filter.
const ASOF = '{{ASOF}}';

/** What a signal is evaluated within: the scoped logos (none = all cards) and the day it is evaluated as of (none = the data's last day). */
export interface SignalContext {
  logos?: string[];
  asOf?: string;
}

/** Fills in a signal's placeholders for a scope and a day. */
export function resolveSignalSql(sql: string, ctx: SignalContext = {}): string {
  const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const logos = ctx.logos?.length ? `logo_id IN (${ctx.logos.map(lit).join(', ')})` : '';
  const asof = ctx.asOf ? lit(ctx.asOf) : '(SELECT MAX(transaction_date) FROM transactions)';
  const txWhere = [ctx.asOf ? `transaction_date <= ${lit(ctx.asOf)}` : '', logos ? `card_id IN (SELECT card_id FROM cards WHERE ${logos})` : ''].filter(Boolean);
  const cardWhere = [ctx.asOf ? `issued_date <= ${lit(ctx.asOf)}` : '', logos].filter(Boolean);
  const by = idsByLine(ctx.logos ?? []);
  const accWhere = [ctx.asOf ? `open_date <= ${lit(ctx.asOf)}` : '', by.savings.length ? `product_id IN (${by.savings.map(lit).join(', ')})` : ''].filter(Boolean);
  const accounts = accWhere.length ? `(SELECT * FROM accounts WHERE ${accWhere.join(' AND ')})` : 'accounts';
  const debWhere = [ctx.asOf ? `issued_date <= ${lit(ctx.asOf)}` : '', by.debit_card.length ? `product_id IN (${by.debit_card.map(lit).join(', ')})` : ''].filter(Boolean);
  const atxWhere = [ctx.asOf ? `txn_date <= ${lit(ctx.asOf)}` : '', by.savings.length ? `account_id IN (SELECT account_id FROM ${accounts})` : ''].filter(Boolean);
  return sql
    .replaceAll('{{ACCOUNTS}}', accounts)
    .replaceAll('{{DEBIT}}', debWhere.length ? `(SELECT * FROM debit_cards WHERE ${debWhere.join(' AND ')})` : 'debit_cards')
    .replaceAll('{{ATX}}', atxWhere.length ? `(SELECT * FROM account_txns WHERE ${atxWhere.join(' AND ')})` : 'account_txns')
    .replaceAll('{{ASOF}}', asof)
    .replaceAll('{{TX}}', txWhere.length ? `(SELECT * FROM transactions WHERE ${txWhere.join(' AND ')})` : 'transactions')
    .replaceAll('{{CARDS}}', cardWhere.length ? `(SELECT * FROM cards WHERE ${cardWhere.join(' AND ')})` : 'cards');
}

/** Data signals for a bank with the standard mock warehouse (customers, transactions, emi_eligibility). */
const DATA_SIGNALS: Signal[] = [
  {
    key: 'tenure_months',
    label: 'Months since account opened',
    type: 'number',
    kind: 'profile',
    definition: 'Whole months between the account opening date and today.',
    sql: `SELECT customer_id, CAST((julianday(${ASOF}) - julianday(account_open_date)) / 30.44 AS INTEGER) AS value FROM customers`,
    usableIn: ['rule', 'switch', 'copy', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'logo',
    line: 'credit_card',
    label: 'Card logo held',
    type: 'category',
    kind: 'profile',
    definition: 'The card logos (card products) the customer holds, within the scope. A customer with two cards matches both.',
    sql: `SELECT k.customer_id, l.name AS value FROM {{CARDS}} k JOIN logos l ON l.logo_id = k.logo_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'cards_held',
    line: 'credit_card',
    label: 'Cards held with the bank',
    type: 'number',
    kind: 'profile',
    definition: 'How many of the bank\'s credit cards the customer holds, any logo.',
    sql: `SELECT customer_id, COUNT(*) AS value FROM cards WHERE issued_date <= {{ASOF}} GROUP BY customer_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'card_activated',
    line: 'credit_card',
    label: 'Card activated',
    type: 'bool',
    kind: 'behaviour',
    definition: 'Whether the customer has activated their card (any card in the scope).',
    sql: `SELECT customer_id, CASE WHEN MAX(CASE WHEN activated = 1 AND activated_date <= {{ASOF}} THEN 1 ELSE 0 END) = 1 THEN 'true' ELSE 'false' END AS value FROM {{CARDS}} GROUP BY customer_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'days_since_card_issued',
    line: 'credit_card',
    label: 'Days since the card was issued',
    type: 'days',
    kind: 'profile',
    definition: 'Days since their card in the scope was issued (the newest, if they hold more than one).',
    sql: `SELECT customer_id, CAST(julianday({{ASOF}}) - julianday(MAX(issued_date)) AS INTEGER) AS value FROM {{CARDS}} GROUP BY customer_id`,
    usableIn: ['rule', 'switch', 'copy', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'credit_limit',
    line: 'credit_card',
    label: 'Credit limit',
    type: 'money',
    kind: 'profile',
    definition: 'The card credit limit in rupees.',
    sql: `SELECT customer_id, credit_limit AS value FROM customers`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'restricted',
  },
  {
    key: 'utilisation_pct',
    line: 'credit_card',
    label: 'Share of limit in use',
    type: 'number',
    kind: 'profile',
    definition: 'Current balance as a percentage of the credit limit.',
    sql: `SELECT customer_id, ROUND(100.0 * current_balance / NULLIF(credit_limit, 0), 1) AS value FROM customers`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'restricted',
  },
  {
    key: 'preferred_language',
    label: 'Preferred language',
    type: 'category',
    kind: 'profile',
    definition: 'The language the customer chose for communication.',
    sql: `SELECT customer_id, preferred_language AS value FROM customers`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'ever_transacted',
    line: 'credit_card',
    label: 'Has ever used the card',
    type: 'bool',
    kind: 'behaviour',
    definition: 'Whether the customer has made at least one card transaction.',
    // One pass over the (scoped) transactions, then a join: a lookup per customer would scan the filtered table 50,000 times.
    sql: `SELECT c.customer_id, CASE WHEN t.customer_id IS NULL THEN 'false' ELSE 'true' END AS value FROM customers c LEFT JOIN (SELECT DISTINCT customer_id FROM {{TX}}) t ON t.customer_id = c.customer_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'days_since_last_txn',
    line: 'credit_card',
    label: 'Days since last card use',
    type: 'days',
    kind: 'behaviour',
    definition: 'Days between the last card transaction and today. Empty for customers who never used the card.',
    sql: `SELECT customer_id, CAST(julianday(${ASOF}) - julianday(MAX(transaction_date)) AS INTEGER) AS value FROM {{TX}} GROUP BY customer_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'spend_90d',
    line: 'credit_card',
    label: 'Card spend, last 90 days',
    type: 'money',
    kind: 'behaviour',
    definition: 'Total card spend in rupees over the last 90 days (0 if none).',
    sql: `SELECT c.customer_id, COALESCE(t.v, 0) AS value FROM customers c LEFT JOIN (SELECT customer_id, ROUND(SUM(amount)) AS v FROM {{TX}} WHERE transaction_date >= date(${ASOF}, '-90 day') GROUP BY customer_id) t ON t.customer_id = c.customer_id`,
    usableIn: ['rule', 'switch', 'copy', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'txn_count_30d',
    line: 'credit_card',
    label: 'Card transactions, last 30 days',
    type: 'number',
    kind: 'behaviour',
    definition: 'Number of card transactions in the last 30 days (0 if none).',
    sql: `SELECT c.customer_id, COALESCE(t.n, 0) AS value FROM customers c LEFT JOIN (SELECT customer_id, COUNT(*) AS n FROM {{TX}} WHERE transaction_date >= date(${ASOF}, '-30 day') GROUP BY customer_id) t ON t.customer_id = c.customer_id`,
    usableIn: ['rule', 'switch', 'copy', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'top_category',
    line: 'credit_card',
    label: 'Top spend category, last 90 days',
    type: 'category',
    kind: 'behaviour',
    definition: 'The category with the most card transactions in the last 90 days. Empty if no transactions.',
    sql: `SELECT customer_id, category AS value FROM (SELECT customer_id, category, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY COUNT(*) DESC, category) AS rk FROM {{TX}} WHERE transaction_date >= date(${ASOF}, '-90 day') GROUP BY customer_id, category) WHERE rk = 1`,
    usableIn: ['rule', 'switch', 'copy', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'has_emi',
    line: 'credit_card',
    label: 'Has an active EMI',
    type: 'bool',
    kind: 'behaviour',
    definition: 'Whether the customer has at least one existing EMI.',
    sql: `SELECT c.customer_id, CASE WHEN COALESCE(e.existing_emi_count, 0) > 0 THEN 'true' ELSE 'false' END AS value FROM customers c LEFT JOIN emi_eligibility e ON e.customer_id = c.customer_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'emi_eligible',
    line: 'credit_card',
    label: 'Eligible for EMI conversion',
    type: 'bool',
    kind: 'profile',
    definition: "Whether the bank's credit policy lets the customer convert purchases to EMI. Set by the bank; a campaign cannot change it.",
    sql: `SELECT c.customer_id, CASE WHEN COALESCE(e.eligible_for_emi, 0) = 1 THEN 'true' ELSE 'false' END AS value FROM customers c LEFT JOIN emi_eligibility e ON e.customer_id = c.customer_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'max_emi_amount',
    line: 'credit_card',
    label: 'Largest EMI amount allowed',
    type: 'money',
    kind: 'profile',
    definition: "The largest purchase the bank's credit policy lets the customer convert to EMI (0 if not eligible).",
    sql: `SELECT c.customer_id, COALESCE(e.max_emi_amount, 0) AS value FROM customers c LEFT JOIN emi_eligibility e ON e.customer_id = c.customer_id`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'restricted',
  },
  {
    key: 'last_login_days',
    label: 'Days since last app login',
    type: 'days',
    kind: 'behaviour',
    definition: 'Days between the last app login and today.',
    sql: `SELECT customer_id, CAST(julianday(${ASOF}) - julianday(last_login_date) AS INTEGER) AS value FROM customers`,
    usableIn: ['rule', 'switch', 'eligibility'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  // ---- Savings accounts (Nimit, 2026-12-02: bank-wide). Within the scope's savings variants, or all accounts. ----
  { key: 'account_variant', line: 'savings', label: 'Savings account held', type: 'category', kind: 'profile', definition: "The savings account variant the customer holds (e.g. a salary or premium account).", sql: `SELECT a.customer_id, p.name AS value FROM {{ACCOUNTS}} a JOIN account_products p ON p.product_id = a.product_id`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'amb_3m', line: 'savings', label: 'Average balance, last 3 months', type: 'money', kind: 'behaviour', definition: 'The average monthly balance (AMB) over the last three full months, in ₹.', sql: `SELECT a.customer_id, ROUND(AVG(b.amb)) AS value FROM {{ACCOUNTS}} a JOIN balances_monthly b ON b.account_id = a.account_id WHERE b.month >= strftime('%Y-%m', date(${ASOF}, 'start of month', '-3 months')) AND b.month < strftime('%Y-%m', ${ASOF}) GROUP BY a.customer_id`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'restricted' },
  { key: 'balance_change_90d_pct', line: 'savings', label: 'Change in average balance, 3 months (%)', type: 'number', kind: 'behaviour', definition: "Last full month's average balance against the month three months before it, as a % change (negative: money is leaving).", sql: `SELECT a.customer_id, ROUND(100.0 * (b1.amb - b4.amb) / b4.amb, 1) AS value FROM {{ACCOUNTS}} a JOIN balances_monthly b1 ON b1.account_id = a.account_id AND b1.month = strftime('%Y-%m', date(${ASOF}, 'start of month', '-1 month')) JOIN balances_monthly b4 ON b4.account_id = a.account_id AND b4.month = strftime('%Y-%m', date(${ASOF}, 'start of month', '-4 months')) WHERE b4.amb > 0`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'below_min_balance', line: 'savings', label: 'Below the minimum balance', type: 'bool', kind: 'behaviour', definition: "Whether last month's average balance was below the account's required minimum (inoperative accounts excluded: they are never charged).", sql: `SELECT a.customer_id, CASE WHEN a.status = 'active' AND p.min_balance > 0 AND b.amb < p.min_balance THEN 'true' ELSE 'false' END AS value FROM {{ACCOUNTS}} a JOIN account_products p ON p.product_id = a.product_id JOIN balances_monthly b ON b.account_id = a.account_id AND b.month = strftime('%Y-%m', date(${ASOF}, 'start of month', '-1 month'))`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'idle_balance', line: 'savings', label: 'Money that stayed put, 3 months', type: 'money', kind: 'behaviour', definition: 'The lowest balance in each of the last three full months, the smallest of them: money that never moved, so could earn more in an FD or sweep.', sql: `SELECT a.customer_id, MIN(b.min_balance) AS value FROM {{ACCOUNTS}} a JOIN balances_monthly b ON b.account_id = a.account_id WHERE b.month >= strftime('%Y-%m', date(${ASOF}, 'start of month', '-3 months')) AND b.month < strftime('%Y-%m', ${ASOF}) GROUP BY a.customer_id`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'restricted' },
  { key: 'salary_account', line: 'savings', label: 'Salary credited to the account', type: 'bool', kind: 'profile', definition: 'Whether the account has received a salary credit.', sql: `SELECT customer_id, CASE WHEN is_salary = 1 THEN 'true' ELSE 'false' END AS value FROM {{ACCOUNTS}}`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'months_since_salary', line: 'savings', label: 'Months since the last salary credit', type: 'number', kind: 'behaviour', definition: 'Whole months since the last salary credit (salaried customers only; 0 means this month or last).', sql: `SELECT customer_id, CAST((julianday(${ASOF}) - julianday(last_salary_date)) / 30.44 AS INTEGER) AS value FROM {{ACCOUNTS}} WHERE is_salary = 1 AND last_salary_date IS NOT NULL`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'inoperative', line: 'savings', label: 'Account inoperative', type: 'bool', kind: 'behaviour', definition: 'Whether the account is inoperative: no customer-initiated transaction for 2 years or more (RBI). It costs nothing to reactivate, and no minimum-balance charge applies.', sql: `SELECT customer_id, CASE WHEN status = 'inoperative' THEN 'true' ELSE 'false' END AS value FROM {{ACCOUNTS}}`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'days_since_customer_txn', line: 'savings', label: 'Days since the customer last used the account', type: 'days', kind: 'behaviour', definition: 'Days since the last transaction the customer made themselves (not interest or charges the bank posts).', sql: `SELECT customer_id, CAST(julianday(${ASOF}) - julianday(last_customer_txn_date) AS INTEGER) AS value FROM {{ACCOUNTS}}`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'active_mandates', line: 'savings', label: 'Active autopay mandates', type: 'number', kind: 'behaviour', definition: 'How many UPI AutoPay, NACH or standing-instruction mandates are active on the account (0 if none).', sql: `SELECT a.customer_id, COUNT(m.mandate_id) AS value FROM {{ACCOUNTS}} a LEFT JOIN mandates m ON m.account_id = a.account_id AND m.status = 'active' GROUP BY a.customer_id`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'mandate_revoked_low_balance_90d', line: 'savings', label: 'Autopay stopped for low balance, 90 days', type: 'bool', kind: 'behaviour', definition: 'Whether an autopay mandate was revoked for insufficient balance in the last 90 days.', sql: `SELECT a.customer_id, CASE WHEN EXISTS (SELECT 1 FROM mandates m WHERE m.account_id = a.account_id AND m.status = 'revoked' AND m.revoked_reason = 'Insufficient balance' AND m.revoked_date >= date(${ASOF}, '-90 day')) THEN 'true' ELSE 'false' END AS value FROM {{ACCOUNTS}} a`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'upi_txns_30d', line: 'savings', label: 'UPI payments from the account, 30 days', type: 'number', kind: 'behaviour', definition: 'UPI payments made from the account in the last 30 days.', sql: `SELECT a.customer_id, COUNT(t.account_id) AS value FROM {{ACCOUNTS}} a LEFT JOIN {{ATX}} t ON t.account_id = a.account_id AND t.channel = 'UPI' AND t.direction = 'debit' AND t.txn_date >= date(${ASOF}, '-30 day') GROUP BY a.customer_id`, usableIn: ['rule', 'switch', 'copy', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'has_fd', line: 'savings', label: 'Holds a fixed deposit', type: 'bool', kind: 'profile', definition: 'Whether the customer has a fixed deposit with the bank.', sql: `SELECT a.customer_id, CASE WHEN EXISTS (SELECT 1 FROM term_deposits d WHERE d.account_id = a.account_id AND d.type = 'FD' AND d.maturity_date > ${ASOF}) THEN 'true' ELSE 'false' END AS value FROM {{ACCOUNTS}} a`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'fd_maturing_30d', line: 'savings', label: 'FD maturing in 30 days', type: 'bool', kind: 'behaviour', definition: 'Whether a fixed deposit matures in the next 30 days (the moment to renew it, or the money may leave).', sql: `SELECT a.customer_id, CASE WHEN EXISTS (SELECT 1 FROM term_deposits d WHERE d.account_id = a.account_id AND d.type = 'FD' AND d.maturity_date > ${ASOF} AND d.maturity_date <= date(${ASOF}, '+30 day')) THEN 'true' ELSE 'false' END AS value FROM {{ACCOUNTS}} a`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'kyc_due', line: 'savings', label: 'KYC update due', type: 'bool', kind: 'profile', definition: 'Whether a KYC update is due within 30 days or overdue.', sql: `SELECT customer_id, CASE WHEN kyc_due_date IS NOT NULL AND kyc_due_date <= date(${ASOF}, '+30 day') THEN 'true' ELSE 'false' END AS value FROM {{ACCOUNTS}}`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  // ---- Debit cards. Within the scope's debit variants, or all debit cards. ----
  { key: 'debit_activated', line: 'debit_card', label: 'Debit card activated', type: 'bool', kind: 'behaviour', definition: 'Whether the customer has activated their debit card.', sql: `SELECT customer_id, CASE WHEN MAX(CASE WHEN activated = 1 AND activated_date <= ${ASOF} THEN 1 ELSE 0 END) = 1 THEN 'true' ELSE 'false' END AS value FROM {{DEBIT}} GROUP BY customer_id`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'days_since_debit_issued', line: 'debit_card', label: 'Days since the debit card was issued', type: 'days', kind: 'profile', definition: 'Days since the debit card was issued.', sql: `SELECT customer_id, CAST(julianday(${ASOF}) - julianday(MAX(issued_date)) AS INTEGER) AS value FROM {{DEBIT}} GROUP BY customer_id`, usableIn: ['rule', 'switch', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'debit_spend_90d', line: 'debit_card', label: 'Debit card spend, 90 days', type: 'money', kind: 'behaviour', definition: 'Shop and online spend on the debit card in the last 90 days, in ₹ (0 if none).', sql: `SELECT d.customer_id, COALESCE(SUM(t.amount), 0) AS value FROM {{DEBIT}} d LEFT JOIN {{ATX}} t ON t.debit_card_id = d.debit_card_id AND t.channel IN ('POS', 'ECOM') AND t.txn_date >= date(${ASOF}, '-90 day') GROUP BY d.customer_id`, usableIn: ['rule', 'switch', 'copy', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'debit_txns_30d', line: 'debit_card', label: 'Debit card purchases, 30 days', type: 'number', kind: 'behaviour', definition: 'Shop and online purchases on the debit card in the last 30 days.', sql: `SELECT d.customer_id, COUNT(t.debit_card_id) AS value FROM {{DEBIT}} d LEFT JOIN {{ATX}} t ON t.debit_card_id = d.debit_card_id AND t.channel IN ('POS', 'ECOM') AND t.txn_date >= date(${ASOF}, '-30 day') GROUP BY d.customer_id`, usableIn: ['rule', 'switch', 'copy', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
  { key: 'debit_top_category', line: 'debit_card', label: 'Top debit card category, 90 days', type: 'category', kind: 'behaviour', definition: 'The category with the most debit card purchases in the last 90 days.', sql: `SELECT customer_id, category AS value FROM (SELECT d.customer_id, t.category, ROW_NUMBER() OVER (PARTITION BY d.customer_id ORDER BY COUNT(*) DESC, t.category) AS rk FROM {{DEBIT}} d JOIN {{ATX}} t ON t.debit_card_id = d.debit_card_id AND t.channel IN ('POS', 'ECOM') AND t.txn_date >= date(${ASOF}, '-90 day') GROUP BY d.customer_id, t.category) WHERE rk = 1`, usableIn: ['rule', 'switch', 'copy', 'eligibility'], status: 'proposed', sensitivity: 'normal' },
];

/** What the customer did in this campaign. Every bank has these. */
const JOURNEY_SIGNALS: Signal[] = [
  {
    key: 'read_last_message',
    label: 'Read the last message',
    type: 'bool',
    kind: 'journey',
    definition: 'Whether the channel reported the previous message as read. Today this is the delivery-status branch.',
    values: ['true', 'false'],
    usableIn: ['switch'],
    status: 'live',
    sensitivity: 'normal',
  },
  {
    key: 'clicked_last_message',
    label: 'Clicked the last message',
    type: 'bool',
    kind: 'journey',
    definition: "Whether the customer tapped the previous message's link.",
    values: ['true', 'false'],
    usableIn: ['switch'],
    status: 'proposed',
    sensitivity: 'normal',
  },
  {
    key: 'spent_since_entry',
    label: 'Spent since joining the campaign',
    type: 'money',
    kind: 'journey',
    definition: 'Card spend in rupees since the customer entered this campaign.',
    usableIn: ['switch'],
    status: 'proposed',
    sensitivity: 'normal',
  },
];

const valuesCache = new Map<string, string[]>();

/** Category values from the data, so the menu shows what each signal can actually be. */
function categoryValues(bank: string, s: Signal): string[] | undefined {
  if (s.type === 'bool') return ['true', 'false'];
  if (s.type !== 'category' || !s.sql) return s.values;
  const k = `${bank}:${s.key}`;
  if (!valuesCache.has(k)) {
    try {
      const sql = s.sql;
      valuesCache.set(k, diskCached(bank, `values:${s.key}`, () => runWarehouseQuery(bank, `SELECT DISTINCT value FROM (${resolveSignalSql(sql)}) WHERE value IS NOT NULL ORDER BY value`).rows.map((x) => String(x.value))));
    } catch {
      valuesCache.set(k, []);
    }
  }
  return valuesCache.get(k);
}

/** The signals a bank offers: data signals only where it has a warehouse; journey signals always. */
export function signalsFor(tenant: Pick<TenantConfig, 'warehouse'> | null | undefined, lines?: ProductLine[]): Signal[] {
  const bank = tenant?.warehouse?.bank;
  // Savings and debit signals only where the bank's data has them (scripts/add-casa.mjs); with `lines`, only signals
  // about those product types (and those about the customer, any product).
  const casa = !!bank && warehouseAvailable(bank) && hasCasa(bank);
  const fits = (sg: Signal) => (!sg.line || sg.line === 'credit_card' || casa) && (!lines?.length || !sg.line || lines.includes(sg.line));
  const data = bank && warehouseAvailable(bank) ? DATA_SIGNALS.filter(fits).map((sg) => ({ ...sg, values: categoryValues(bank, sg) })) : [];
  return [...data, ...JOURNEY_SIGNALS];
}

const casaCache = new Map<string, boolean>();
/** Whether a bank's data has the savings tables. */
export function hasCasa(bank: string): boolean {
  if (!casaCache.has(bank)) {
    casaCache.set(
      bank,
      diskCached(bank, 'has-casa', () => {
        try {
          runWarehouseQuery(bank, 'SELECT 1 FROM accounts LIMIT 1');
          return true;
        } catch {
          return false;
        }
      }),
    );
  }
  return casaCache.get(bank)!;
}

/** The menu as the agent sees it: no SQL; the operators each signal takes, spelled exactly. */
export function signalsForAgent(signals: Signal[]) {
  return signals.map(({ sql: _sql, ...s }) => (void _sql, { ...s, operators: operatorsFor(s.type) }));
}

const OPERATOR_ALIASES: Record<string, string> = {
  '=': 'Equals', '==': 'Equals', eq: 'Equals', equals: 'Equals', is: 'Equals',
  '!=': 'Not Equals', '<>': 'Not Equals', ne: 'Not Equals', 'not equals': 'Not Equals', 'is not': 'Not Equals',
  '>': 'Greater than', gt: 'Greater than', 'greater than': 'Greater than', more: 'Greater than',
  '<': 'Less than', lt: 'Less than', 'less than': 'Less than',
  in: 'Any of', 'one of': 'Any of', one_of: 'Any of', 'any of': 'Any of', anyof: 'Any of',
  between: 'Between',
};

/**
 * The canonical spelling of a condition: common operator spellings ("=", "in", "eq") become the
 * builder's, and a list of values becomes "a,b". Deterministic, so what is checked is what is stored.
 */
export function canonicalCondition(signals: Signal[], c: { attribute?: unknown; operator?: unknown; value?: unknown }): SignalCondition {
  const s = signals.find((x) => x.key === String(c.attribute ?? '').trim());
  const raw = String(c.operator ?? '').trim();
  let op = operatorsFor(s?.type ?? 'category').find((o) => o.toLowerCase() === raw.toLowerCase()) ?? OPERATOR_ALIASES[raw.toLowerCase()] ?? raw;
  let value = Array.isArray(c.value) ? (c.value as unknown[]).map(String).join(',') : String(c.value ?? '');
  if (s?.type === 'bool' && op === 'Equals') op = 'Is';
  if (s?.type === 'category' && op === 'Any of' && !value.includes(',')) op = 'Equals';
  if (s?.type === 'category' && op === 'Equals' && value.includes(',')) op = 'Any of';
  value = value.trim();
  return { attribute: String(c.attribute ?? '').trim(), operator: op, value };
}

/** The operators a signal of this type accepts (builder spelling). */
export function operatorsFor(type: SignalType): string[] {
  if (type === 'bool') return ['Is'];
  if (type === 'category') return ['Equals', 'Not Equals', 'Any of'];
  return ['Equals', 'Not Equals', 'Greater than', 'Less than', 'Between'];
}

export interface SignalCondition {
  attribute?: string;
  operator?: string;
  value?: string;
}

/** Why a condition on a signal can't be used here, or null when it's fine. */
export function signalConditionProblem(signals: Signal[], c: SignalCondition, use: SignalUse): string | null {
  const s = signals.find((x) => x.key === String(c.attribute ?? '').trim());
  if (!s) return `"${c.attribute}" is not a signal for this bank. ${signals.length ? `Use list_signals; known: ${signals.map((x) => x.key).join(', ')}.` : 'This bank has no signals.'}`;
  if (!s.usableIn.includes(use)) return `Signal "${s.key}" can't be used in a ${use === 'rule' ? 'bucket rule' : use}.`;
  const ops = operatorsFor(s.type);
  if (!ops.includes(String(c.operator))) return `Signal "${s.key}" takes ${ops.join(', ')}, not "${c.operator}".`;
  const v = String(c.value ?? '').trim();
  if (!v) return `Signal "${s.key}" needs a value.`;
  if (s.type === 'bool' && !['true', 'false'].includes(v.toLowerCase())) return `Signal "${s.key}" is true or false.`;
  if (['number', 'money', 'days'].includes(s.type)) {
    const parts = c.operator === 'Between' ? v.split(',') : [v];
    if ((c.operator === 'Between' && parts.length !== 2) || parts.some((p) => !Number.isFinite(Number(p.trim())))) return `Signal "${s.key}" needs a number${c.operator === 'Between' ? ' range "min,max"' : ''}.`;
  }
  if (s.type === 'category' && s.values?.length) {
    const asked = c.operator === 'Any of' ? v.split(',').map((x) => x.trim()) : [v];
    const unknown = asked.filter((a) => !s.values!.includes(a));
    if (unknown.length) return `Signal "${s.key}" has no value ${unknown.map((u) => `"${u}"`).join(', ')}. Values: ${s.values.join(', ')}.`;
  }
  return null;
}

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

/** SQL selecting the customer_ids that meet one condition on a signal (data signals only). */
export function conditionSql(signals: Signal[], c: SignalCondition, ctx: SignalContext = {}): string | null {
  const s = signals.find((x) => x.key === c.attribute);
  if (!s?.sql) return null;
  const v = String(c.value ?? '').trim();
  const num = ['number', 'money', 'days'].includes(s.type);
  const lit = (x: string) => (num ? String(Number(x)) : q(x));
  let where: string;
  switch (c.operator) {
    case 'Equals':
    case 'Is':
      where = `value = ${lit(s.type === 'bool' ? v.toLowerCase() : v)}`;
      break;
    case 'Not Equals':
      where = `value <> ${lit(v)}`;
      break;
    case 'Greater than':
      where = `value > ${lit(v)}`;
      break;
    case 'Less than':
      where = `value < ${lit(v)}`;
      break;
    case 'Between': {
      const [a, b] = v.split(',').map((x) => x.trim());
      where = `value BETWEEN ${lit(a)} AND ${lit(b)}`;
      break;
    }
    case 'Any of':
      where = `value IN (${v.split(',').map((x) => lit(x.trim())).join(', ')})`;
      break;
    default:
      return null;
  }
  return `SELECT DISTINCT customer_id FROM (${resolveSignalSql(s.sql, ctx)}) WHERE ${where}`;
}

/** Plain words for a condition on a signal, e.g. "Card spend, last 90 days greater than ₹20,000". */
export function signalConditionText(signals: Signal[], c: SignalCondition): string {
  const s = signals.find((x) => x.key === c.attribute);
  const label = s?.label ?? String(c.attribute);
  const v = String(c.value ?? '');
  const fmt = (x: string) => (s?.type === 'money' ? `₹${Number(x).toLocaleString('en-IN')}` : s?.type === 'days' ? `${x} days` : x);
  const op: Record<string, string> = { Equals: 'is', Is: 'is', 'Not Equals': 'is not', 'Greater than': 'more than', 'Less than': 'less than', 'Any of': 'is any of', Between: 'between' };
  const val = c.operator === 'Between' ? v.split(',').map((x) => fmt(x.trim())).join(' and ') : s?.type === 'bool' ? '' : fmt(v);
  if (s?.type === 'bool') return v.toLowerCase() === 'true' ? label : `Not: ${label.toLowerCase()}`;
  return `${label} ${op[String(c.operator)] ?? c.operator} ${val}`.trim();
}

export interface FieldSample {
  key: string;
  label: string;
  /** A typical customer's value, as it reads in a message. */
  sample: string;
  /** The longest value it can take, as it reads (for SMS length). */
  longest: string;
}

const sampleCache = new Map<string, FieldSample[]>();

/** For signals usable in copy: a typical value and the longest one, from the bank's data, formatted. */
export function fieldSamples(tenant: Pick<TenantConfig, 'warehouse'> | null | undefined, format: (key: string, type: SignalType, v: unknown) => string): FieldSample[] {
  const bank = tenant?.warehouse?.bank;
  const list = signalsFor(tenant).filter((s) => s.usableIn.includes('copy') && s.sensitivity === 'normal');
  if (!bank || !warehouseAvailable(bank)) return list.map((s) => ({ key: s.key, label: s.label, sample: '', longest: '' }));
  const hit = sampleCache.get(bank);
  if (hit) return hit;
  // On disk with the data file's stamp (server/diskCache.ts), keyed by which fields there are.
  const out = diskCached(bank, `samples:${list.length}`, () => list.map((s) => {
    try {
      if (s.type === 'category') {
        const top = runWarehouseQuery(bank, `SELECT value, COUNT(*) AS n FROM (${resolveSignalSql(s.sql ?? "")}) WHERE value IS NOT NULL GROUP BY value ORDER BY n DESC LIMIT 1`).rows[0]?.value;
        const longest = (s.values ?? []).map((v) => format(s.key, s.type, v)).sort((a, b) => b.length - a.length)[0] ?? '';
        return { key: s.key, label: s.label, sample: format(s.key, s.type, top), longest };
      }
      const r = runWarehouseQuery(bank, `SELECT AVG(value) AS avg, MAX(value) AS mx FROM (${resolveSignalSql(s.sql ?? "")}) WHERE value IS NOT NULL`).rows[0] ?? {};
      return { key: s.key, label: s.label, sample: format(s.key, s.type, r.avg), longest: format(s.key, s.type, r.mx) };
    } catch {
      return { key: s.key, label: s.label, sample: '', longest: '' };
    }
  }));
  sampleCache.set(bank, out);
  return out;
}
