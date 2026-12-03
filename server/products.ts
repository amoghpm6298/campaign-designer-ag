// Products the bank wants to sell: the product list (Smart Engage 2.0), next
// to the offer menu. An offer is a reward on the current card (a cost); a
// product is a different thing to sell (a card upgrade, a loan on the card,
// insurance). The schema is the NBA agent's product offering
// (~/ai-projects-feb26/propensity-agent, NBAOffering), with two changes for
// this system: eligibility is also written as conditions on the bank's
// signals (so it can be counted and checked), and the product page is a
// reference into the bank's Links registry (so SMS gets its short link).
//
//   <CAMPAIGN_DIR>/../products/<tenantId>.json
//
// Until the bank saves a change, it gets the starting list below (card-focused).
// Products are paused, never deleted: campaigns refer to them by id.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { campaignDir } from './campaignFiles';
import type { TenantConfig } from './tenants';
import type { SignalCondition } from './signals';
import { runWarehouseQuery, warehouseAvailable } from './warehouse';
import { listLinks } from './links';
import { catalogueKey } from './logos';
import { bankHasLine } from './productLines';
import { currentCheck, scheduleCompile, type EligibilityCheck } from './productEligibility';

/** What an offering is (rd, sweep and account added 2026-12-02 for savings customers: deposits, sweep, account upgrades and salary). */
export type ProductType = 'card' | 'loan' | 'fd' | 'rd' | 'sweep' | 'account' | 'insurance' | 'other';

export interface Product {
  product_id: string;
  product_name: string;
  product_type: ProductType;
  description: string;
  /** Who it is for, in words (as the bank wrote it). */
  target_audience_description: string;
  /** Eligibility in plain words: who it includes and who it leaves out. */
  eligibility_rules: { include: string[]; exclude: string[] };
  /** The same eligibility as conditions on the bank's signals: the old shape, kept so older files read. Not used. */
  eligibility: SignalCondition[];
  /**
   * Who is eligible, in English (Nimit, 2026-12-03): the source of truth. Turned into SQL on the bank's data by
   * server/productEligibility.ts and stored beside it. Older products have only eligibility_rules: read as text.
   */
  eligibility_text?: string;
  /** The product page: a reference into the bank's Links. */
  link: string;
  /** live: pitched · paused: kept, not pitched for now · retired: no longer offered (kept so old campaigns still make sense). */
  status: 'live' | 'paused' | 'retired';
  /** Which product holders it is pitched to (2026-12-03): set on the debit card ones; otherwise read from its type. */
  line?: 'credit_card' | 'savings' | 'debit_card';
  /** Starting data, not the bank's real product. */
  mock?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export const PRODUCT_TYPES: ProductType[] = ['card', 'loan', 'fd', 'rd', 'sweep', 'account', 'insurance', 'other'];

export function productsDir(): string {
  return process.env.PRODUCTS_DIR ? resolve(process.env.PRODUCTS_DIR) : resolve(dirname(campaignDir()), 'products');
}

const fileFor = (tenantId: string, dir: string) => {
  if (!/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid tenant id.');
  return join(dir, `${tenantId}.json`);
};

/** The starting list: card-focused, with product pages seeded in Links (server/links.ts). */
function startingList(): Product[] {
  const p = (x: Omit<Product, 'status' | 'mock'>): Product => ({ ...x, status: 'live', mock: true });
  return [
    p({
      product_id: 'premium_upgrade',
      product_name: 'Premium card upgrade',
      product_type: 'card',
      description: 'An upgrade to the bank’s premium card: higher rewards, lounge access and a higher limit.',
      target_audience_description: 'Customers who already spend a lot on their card and use it often.',
      eligibility_rules: { include: ['Spent ₹1 lakh or more on the card in the last 90 days'], exclude: ['Already on the premium card', 'Flagged NPA or fraud'] },
      eligibility: [{ attribute: 'spend_90d', operator: 'Greater than', value: '100000' }],
      link: 'apply_upgrade',
    }),
    p({
      product_id: 'addon_card',
      product_name: 'Add-on card for family',
      product_type: 'card',
      description: 'A free add-on card for a family member, sharing the main card’s limit and earning rewards on one account.',
      target_audience_description: 'Active cardholders who could bring family spending onto the card.',
      eligibility_rules: { include: ['Used the card in the last 60 days'], exclude: ['Flagged NPA or fraud'] },
      eligibility: [{ attribute: 'days_since_last_txn', operator: 'Less than', value: '60' }],
      link: 'apply_addon',
    }),
    p({
      product_id: 'loan_on_card',
      product_name: 'Loan on your card',
      product_type: 'loan',
      description: 'A pre-approved loan within the card limit, paid into the bank account and repaid in EMIs.',
      target_audience_description: 'Customers eligible for EMI with room on their limit.',
      eligibility_rules: { include: ['Eligible for EMI conversion', 'Using under 50% of the limit'], exclude: ['Flagged NPA or fraud'] },
      eligibility: [
        { attribute: 'emi_eligible', operator: 'Is', value: 'true' },
        { attribute: 'utilisation_pct', operator: 'Less than', value: '50' },
      ],
      link: 'apply_loan_on_card',
    }),
    p({
      product_id: 'balance_transfer',
      product_name: 'Balance transfer',
      product_type: 'loan',
      description: 'Move another card’s outstanding balance to this card at a lower rate, repaid in EMIs.',
      target_audience_description: 'Customers with room on their limit who may carry balances elsewhere.',
      eligibility_rules: { include: ['Using under 40% of the limit'], exclude: ['Flagged NPA or fraud'] },
      eligibility: [{ attribute: 'utilisation_pct', operator: 'Less than', value: '40' }],
      link: 'apply_balance_transfer',
    }),
    p({
      product_id: 'card_protection',
      product_name: 'Card protection plan',
      product_type: 'insurance',
      description: 'Cover against fraud, lost or stolen cards, with one call to block every card.',
      target_audience_description: 'Any active cardholder.',
      eligibility_rules: { include: ['Has used the card'], exclude: [] },
      eligibility: [{ attribute: 'ever_transacted', operator: 'Is', value: 'true' }],
      link: 'buy_card_protection',
    }),
    p({
      product_id: 'travel_card',
      product_name: 'Travel credit card',
      product_type: 'card',
      description: 'A travel card with air miles, lounge access and low forex markup.',
      target_audience_description: 'Customers whose top spend is travel.',
      eligibility_rules: { include: ['Top spend category in the last 90 days is travel'], exclude: ['Flagged NPA or fraud'] },
      eligibility: [{ attribute: 'top_category', operator: 'Equals', value: 'travel' }],
      link: 'apply_travel_card',
    }),
  ];
}

/**
 * What to sell savings account holders (Nimit, 2026-12-02: stage 4), for a bank with savings accounts: deposits,
 * sweep, an account upgrade and salary. Eligibility in the savings signals; pages in Links (savings pages).
 */
function savingsList(): Product[] {
  const p = (x: Omit<Product, 'status' | 'mock'>): Product => ({ ...x, status: 'live', mock: true });
  return [
    p({
      product_id: 'fixed_deposit',
      product_name: 'Fixed deposit',
      product_type: 'fd',
      description: 'An FD from the savings balance in a few taps: a higher rate than savings, for a term the customer picks.',
      target_audience_description: 'Savings customers with money that has stayed put for months and no FD yet.',
      eligibility_rules: { include: ['Over ₹1 lakh that stayed in the account for the last 3 months', 'No FD with the bank'], exclude: ['Below the minimum balance', 'Flagged NPA or fraud'] },
      eligibility: [
        { attribute: 'idle_balance', operator: 'Greater than', value: '100000' },
        { attribute: 'has_fd', operator: 'Is', value: 'false' },
        { attribute: 'below_min_balance', operator: 'Is', value: 'false' },
      ],
      link: 'open_fd',
    }),
    p({
      product_id: 'fd_renewal',
      product_name: 'Renew a maturing FD',
      product_type: 'fd',
      description: 'Renew an FD that matures soon, at the current rate, before the money moves out.',
      target_audience_description: 'Customers whose FD matures in the next 30 days.',
      eligibility_rules: { include: ['An FD maturing in the next 30 days'], exclude: [] },
      eligibility: [{ attribute: 'fd_maturing_30d', operator: 'Is', value: 'true' }],
      link: 'open_fd',
    }),
    p({
      product_id: 'recurring_deposit',
      product_name: 'Recurring deposit',
      product_type: 'rd',
      description: 'Save a fixed amount every month, taken from the account after salary, at an FD-like rate.',
      target_audience_description: 'Salaried customers who could save a little each month.',
      eligibility_rules: { include: ['Salary credited to the account'], exclude: ['Below the minimum balance'] },
      eligibility: [
        { attribute: 'salary_account', operator: 'Is', value: 'true' },
        { attribute: 'below_min_balance', operator: 'Is', value: 'false' },
      ],
      link: 'open_rd',
    }),
    p({
      product_id: 'auto_sweep',
      product_name: 'Auto-sweep into FD',
      product_type: 'sweep',
      description: 'Balance above a chosen amount moves into an FD automatically and comes back when needed: FD interest, savings access.',
      target_audience_description: 'Customers who keep a high average balance.',
      eligibility_rules: { include: ['Average monthly balance over ₹50,000 for 3 months'], exclude: [] },
      eligibility: [{ attribute: 'amb_3m', operator: 'Greater than', value: '50000' }],
      link: 'turn_on_sweep',
    }),
    p({
      product_id: 'account_upgrade',
      product_name: 'Savings account upgrade',
      product_type: 'account',
      description: 'An upgrade to the higher savings tier: better debit card, more free transactions and benefits, for a higher minimum balance.',
      target_audience_description: 'Customers whose average balance already meets the higher tier.',
      eligibility_rules: { include: ['Average monthly balance over ₹50,000 for 3 months'], exclude: ['Already on the top tier'] },
      eligibility: [{ attribute: 'amb_3m', operator: 'Greater than', value: '50000' }],
      link: 'upgrade_account',
    }),
    p({
      product_id: 'salary_account',
      product_name: 'Make this your salary account',
      product_type: 'account',
      description: 'Move salary to this account: salary-account benefits, no minimum balance while salary is credited.',
      target_audience_description: 'Active savings customers whose salary lands elsewhere.',
      eligibility_rules: { include: ['Used the account in the last 30 days'], exclude: ['Already a salary account'] },
      eligibility: [
        { attribute: 'salary_account', operator: 'Is', value: 'false' },
        { attribute: 'days_since_customer_txn', operator: 'Less than', value: '30' },
      ],
      link: 'change_salary_account',
    }),
  ];
}

/** What to cross-sell to debit cardholders (Nimit, 2026-12-03: "seed cross-sell products for debit card as well"). */
function debitList(): Product[] {
  const p = (x: Omit<Product, 'status' | 'mock' | 'line'>): Product => ({ ...x, line: 'debit_card', status: 'live', mock: true });
  return [
    p({
      product_id: 'premium_debit_card',
      product_name: 'Premium debit card upgrade',
      product_type: 'card',
      description: 'A higher-tier debit card: airport lounge visits, higher daily limits, better cashback and purchase protection.',
      target_audience_description: 'Debit cardholders who already spend often on the card, shop and online.',
      eligibility_rules: { include: ['Over ₹50,000 of debit card spend in the last 90 days', 'Debit card activated'], exclude: ['Below the minimum balance', 'Flagged NPA or fraud'] },
      eligibility: [
        { attribute: 'debit_activated', operator: 'Is', value: 'true' },
        { attribute: 'debit_spend_90d', operator: 'Greater than', value: '50000' },
        { attribute: 'below_min_balance', operator: 'Is', value: 'false' },
      ],
      link: 'upgrade_debit_card',
    }),
    p({
      product_id: 'debit_card_emi',
      product_name: 'EMI on debit card',
      product_type: 'loan',
      description: 'Pre-approved EMI on big debit card purchases: split a phone or appliance into 3 to 12 monthly payments, no credit card needed.',
      target_audience_description: 'Regular debit card shoppers with a steady balance who make the odd large purchase.',
      eligibility_rules: { include: ['Debit card used for 3 or more purchases in the last 30 days', 'Debit card activated'], exclude: ['Below the minimum balance', 'Flagged NPA or fraud'] },
      eligibility: [
        { attribute: 'debit_activated', operator: 'Is', value: 'true' },
        { attribute: 'debit_txns_30d', operator: 'Greater than', value: '2' },
        { attribute: 'below_min_balance', operator: 'Is', value: 'false' },
      ],
      link: 'debit_card_emi',
    }),
    p({
      product_id: 'first_credit_card',
      product_name: 'First credit card',
      product_type: 'card',
      description: 'A credit card for debit-only customers, pre-approved from their account history: rewards, interest-free days and a credit history.',
      target_audience_description: 'Debit cardholders who spend steadily on the debit card and have no credit card with the bank.',
      eligibility_rules: { include: ['Over ₹25,000 of debit card spend in the last 90 days', 'No credit card with the bank'], exclude: ['Below the minimum balance', 'Flagged NPA or fraud'] },
      eligibility: [
        { attribute: 'debit_spend_90d', operator: 'Greater than', value: '25000' },
        { attribute: 'below_min_balance', operator: 'Is', value: 'false' },
      ],
      link: 'apply_first_credit_card',
    }),
    p({
      product_id: 'debit_card_protection',
      product_name: 'Debit card protection plan',
      product_type: 'insurance',
      description: 'Cover for fraud, a lost or stolen card and the wallet with it, with one call to block every card.',
      target_audience_description: 'Debit cardholders who use the card online or abroad.',
      eligibility_rules: { include: ['Debit card activated', 'Used the debit card in the last 30 days'], exclude: ['Flagged NPA or fraud'] },
      eligibility: [
        { attribute: 'debit_activated', operator: 'Is', value: 'true' },
        { attribute: 'debit_txns_30d', operator: 'Greater than', value: '0' },
      ],
      link: 'debit_card_protection',
    }),
  ];
}

type BankTenant = Pick<TenantConfig, 'tenantId' | 'warehouse'>;

/** A bank's list with the savings offerings added where it has savings accounts and doesn't have them yet. */
function withSavings(tenant: BankTenant, list: Product[]): Product[] {
  if (!bankHasLine(catalogueKey(tenant as never), 'savings')) return list;
  const have = new Set(list.map((p) => p.product_id));
  return [...list, ...savingsList().filter((p) => !have.has(p.product_id)), ...(bankHasLine(catalogueKey(tenant as never), 'debit_card') ? debitList().filter((p) => !have.has(p.product_id)) : [])];
}

/** A product's eligibility in English: its own text, or (older products) its include / leave-out lines as one text. */
export function eligibilityText(p: Pick<Product, 'eligibility_text' | 'eligibility_rules'>): string {
  if (p.eligibility_text?.trim()) return p.eligibility_text.trim();
  const inc = p.eligibility_rules?.include ?? [];
  const exc = p.eligibility_rules?.exclude ?? [];
  return [inc.length ? `${inc.join('. ')}.` : '', exc.length ? `Leave out: ${exc.map((x) => x.replace(/^./, (c) => c.toLowerCase())).join('; ')}.` : ''].filter(Boolean).join(' ');
}
const withText = (list: Product[]): Product[] => list.map((p) => ({ ...p, eligibility_text: eligibilityText(p) }));

/** The generated check for a product's current English (its SQL and count), or null when there is none yet. */
export function productEligibility(tenant: BankTenant, p: Product, dir = productsDir()): EligibilityCheck | null {
  return currentCheck(dir, tenant.tenantId, p.product_id, eligibilityText(p));
}

/** Generates the check in the background if the English has none yet (or changed). */
export function scheduleEligibility(tenant: BankTenant, p: Product, dir = productsDir()): void {
  const text = eligibilityText(p);
  if (text) scheduleCompile(tenant, dir, { product_id: p.product_id, product_name: p.product_name, text });
}

/** The bank's products, paused ones included. */
export function productsFor(tenant: BankTenant | null | undefined, dir = productsDir()): Product[] {
  if (!tenant?.tenantId) return withText(startingList());
  const p = fileFor(tenant.tenantId, dir);
  if (existsSync(p)) {
    try {
      return withText(withSavings(tenant, JSON.parse(readFileSync(p, 'utf8')) as Product[]));
    } catch {
      /* a broken file falls back to the starting list */
    }
  }
  return withText(withSavings(tenant, startingList()));
}

function write(tenantId: string, list: Product[], dir: string): void {
  const p = fileFor(tenantId, dir);
  mkdirSync(dir, { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 1));
  renameSync(tmp, p);
}

const ID = /^[a-z][a-z0-9_]{1,40}$/;

/** Checks a product as ops entered it; returns it cleaned, or the problems in plain words. */
export function checkProduct(input: Partial<Product>, linkRefs: string[]): { product?: Product; problems: string[] } {
  const problems: string[] = [];
  const str = (v: unknown) => String(v ?? '').trim();
  const id = str(input.product_id);
  if (!ID.test(id)) problems.push('The reference is lower-case letters, digits and underscores, starting with a letter (e.g. travel_card).');
  if (!str(input.product_name)) problems.push('Give the product a name.');
  if (!str(input.description)) problems.push('Say what the product is.');
  const type = PRODUCT_TYPES.find((t) => t === input.product_type);
  if (!type) problems.push('Choose the product type: card, loan, FD, insurance or other.');
  const link = str(input.link);
  if (!link) problems.push('Choose the product page from Links.');
  else if (!linkRefs.includes(link)) problems.push(`There is no link "${link}". Add it in Links first.`);
  // Eligibility in English; the SQL is generated from it after the save (server/productEligibility.ts).
  const text = str(input.eligibility_text) || eligibilityText({ eligibility_rules: input.eligibility_rules ?? { include: [], exclude: [] } });
  if (!text) problems.push('Say who is eligible, in words (who it includes and who it leaves out).');
  if (problems.length) return { problems };
  return {
    problems,
    product: {
      product_id: id,
      product_name: str(input.product_name),
      product_type: type!,
      description: str(input.description),
      target_audience_description: str(input.target_audience_description),
      eligibility_rules: { include: [], exclude: [] },
      eligibility: [],
      eligibility_text: text,
      link,
      ...(input.line === 'credit_card' || input.line === 'savings' || input.line === 'debit_card' ? { line: input.line } : {}),
      status: input.status === 'paused' || input.status === 'retired' ? input.status : 'live',
    },
  };
}

/** Adds or changes a product. Its reference never changes once created. */
export function saveProduct(tenant: BankTenant, input: Partial<Product>, by = 'ops', dir = productsDir()): { ok: boolean; error?: string; problems?: string[]; product?: Product } {
  const { product, problems } = checkProduct(input, listLinks(tenant.tenantId).filter((l) => l.status === 'active').map((l) => l.ref));
  if (!product) return { ok: false, error: problems[0], problems };
  const list = productsFor(tenant, dir);
  const saved: Product = { ...product, updatedAt: new Date().toISOString(), updatedBy: by };
  write(tenant.tenantId, list.some((x) => x.product_id === saved.product_id) ? list.map((x) => (x.product_id === saved.product_id ? saved : x)) : [...list, saved], dir);
  scheduleEligibility(tenant, saved, dir);
  return { ok: true, product: saved };
}

export function setProductStatus(tenant: BankTenant, id: string, status: Product['status'], by = 'ops', dir = productsDir()): { ok: boolean; error?: string } {
  if (status !== 'live' && status !== 'paused' && status !== 'retired') return { ok: false, error: 'Unknown status.' };
  const list = productsFor(tenant, dir);
  if (!list.some((x) => x.product_id === id)) return { ok: false, error: `No product "${id}".` };
  write(tenant.tenantId, list.map((x) => (x.product_id === id ? { ...x, status, updatedAt: new Date().toISOString(), updatedBy: by } : x)), dir);
  return { ok: true };
}

/** Deletes an offering for good. Callers check first that nothing uses it (server/analyst/changes.ts keeps it restorable). */
export function deleteProduct(tenant: BankTenant, id: string, dir = productsDir()): { ok: boolean; error?: string } {
  const list = productsFor(tenant, dir);
  if (!list.some((x) => x.product_id === id)) return { ok: false, error: `No offering "${id}".` };
  write(tenant.tenantId, list.filter((x) => x.product_id !== id), dir);
  return { ok: true };
}

/** Puts an offering back exactly as it was (an undo or a restore), without re-checking it against today's signals and links. */
export function putProduct(tenant: BankTenant, p: Product, by = 'ops', dir = productsDir()): void {
  const list = productsFor(tenant, dir);
  const saved = { ...p, updatedAt: new Date().toISOString(), updatedBy: by };
  write(tenant.tenantId, list.some((x) => x.product_id === p.product_id) ? list.map((x) => (x.product_id === p.product_id ? saved : x)) : [...list, saved], dir);
  scheduleEligibility(tenant, saved, dir);
}

/** The product as the designer sees it: its English, and how many customers its generated check selects. */
export function productForAgent(p: Product, tenant: BankTenant | null) {
  const c = tenant ? productEligibility(tenant, p) : null;
  return {
    id: p.product_id,
    name: p.product_name,
    type: p.product_type,
    description: p.description,
    targetAudience: p.target_audience_description,
    eligibility: eligibilityText(p),
    eligibleCustomers: c?.count ?? null,
    ...(c?.notChecked?.length ? { notCheckedOnData: c.notChecked } : {}),
    ...(!c ? { eligibilityCheck: 'not generated yet' } : c.error ? { eligibilityCheck: c.error } : {}),
    link: p.link,
  };
}

/** How many of a group's customers are eligible for a product (its generated eligibility query). Needs the warehouse. */
export function eligibleShare(bank: string, groupSql: string, eligibilitySql: string | null | undefined): { size: number; eligible: number } | { error: string } {
  if (!warehouseAvailable(bank)) return { error: 'No data access for this bank.' };
  if (!eligibilitySql) return { error: "The product's eligibility hasn't been checked on the data yet." };
  const conds = [eligibilitySql];
  const inner = groupSql.trim().replace(/;+\s*$/, '');
  const count = (filters: string[]) =>
    Number(runWarehouseQuery(bank, `SELECT COUNT(DISTINCT g.customer_id) AS n FROM (${inner}) g${filters.length ? ` WHERE ${filters.map((f) => `g.customer_id IN (${f})`).join(' AND ')}` : ''}`).rows[0]?.n ?? 0);
  try {
    return { size: count([]), eligible: count(conds) };
  } catch (e) {
    return { error: `Could not count: ${(e as Error).message}` };
  }
}
