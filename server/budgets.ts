// Budgets (Nimit, 2026-12-03): guardrails on what rewards cost the bank, at four levels.
//   1. An offer, benefit, journey or campaign: its own optional cap (`budgetCap` on the item, set during its setup).
//   2. A program: one product (a credit card, a savings account variant, a debit card).
//   3. A portfolio: Credit cards, or CASA (savings accounts and debit cards together).
//   4. The bank.
// Levels 2-4 live here, each a fixed amount for a date range. A scope can have several (an annual budget and a
// festive-month one): spend must fit every one in force. Spent = what customers earned, net of clawbacks, by the day
// it was earned (offers and benefits both); disbursed = what has been posted. When a budget is spent, new issuing stops
// under it: journeys and campaigns stop giving its offers and opt-ins close; offers already given keep paying, and
// benefits keep running (every holder was promised them), so the budget shows overspent. Nothing executes in this demo:
// the stop is the budget's status, the engine export and the agents refusing to attach an item under a spent budget.
// Like cohorts, a budget needs a person's approval (draft → waiting for approval → approved); editing an approved one
// keeps the approved version in force until the new one is approved. Retired, never deleted.
//
// Spend comes from the results tables (server/results/simulate.ts) as of the data's last day, which is "today" here.
//   <data>/budgets/<tenantId>.json
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { campaignDir, listCampaigns, loadStores } from './campaignFiles';
import { incentivesFor, kindOfIncentive, type Incentive } from './incentives';
import { lineOf, logosFor, shortLogoName, type Scope } from './logos';
import { lineOfId, type ProductLine } from './productLines';
import { resolveTenant, type TenantConfig } from './tenants';
import { warehouseAvailable, warehousePath, warehouseSchema } from './warehouse';
import { ensureResults, resultsPath } from './results/simulate';

export type BudgetLevel = 'bank' | 'portfolio' | 'program';
export type Portfolio = 'credit_card' | 'casa';
export type BudgetStatus = 'draft' | 'pending' | 'approved' | 'retired';
export const PORTFOLIO_LABEL: Record<Portfolio, string> = { credit_card: 'Credit cards', casa: 'CASA (savings and debit)' };
export const LEVEL_LABEL: Record<BudgetLevel, string> = { bank: 'Bank', portfolio: 'Portfolio', program: 'Program' };
export const DEFAULT_ALERTS = [50, 80, 100];
const portfolioOfLine = (l: ProductLine): Portfolio => (l === 'credit_card' ? 'credit_card' : 'casa');

/** What a budget is: the part a person approves. */
export interface BudgetTerms {
  name: string;
  level: BudgetLevel;
  /** bank: '' · portfolio: credit_card | casa · program: a product id from Accounts & cards. */
  ref: string;
  /** ₹ */
  amount: number;
  /** YYYY-MM-DD, both days included. */
  from: string;
  to: string;
  /** % used at which an alert is raised. */
  alerts: number[];
}

export interface Budget extends BudgetTerms {
  id: string;
  status: BudgetStatus;
  version: number;
  /** The approved version in force while a newer draft or pending version waits. */
  approved?: BudgetTerms & { version: number; approvedBy: string; approvedAt: string };
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  submittedBy?: string;
  submittedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  source?: string;
}

// ---------- the store ----------
export function budgetsDir(): string {
  return process.env.BUDGETS_DIR ? resolve(process.env.BUDGETS_DIR) : resolve(dirname(campaignDir()), 'budgets');
}
const fileFor = (tenantId: string) => {
  if (!/^[A-Za-z0-9_-]+$/.test(tenantId)) throw new Error('Unknown bank.');
  return join(budgetsDir(), `${tenantId}.json`);
};
export function budgetsFor(tenantId: string): Budget[] {
  try {
    const f = fileFor(tenantId);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Budget[]) : [];
  } catch {
    return [];
  }
}
function writeAll(tenantId: string, list: Budget[]): void {
  const f = fileFor(tenantId);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(list, null, 1));
  renameSync(`${f}.tmp`, f);
}
/** Puts one budget exactly into the given state (null: gone): for undo and restore. */
export function putBudget(tenantId: string, id: string, state: Budget | null): void {
  const list = budgetsFor(tenantId).filter((b) => b.id !== id);
  writeAll(tenantId, state ? [...list, state] : list);
}

/** The terms in force: the approved version (null: none approved yet, or retired). */
export function inForce(b: Budget): (BudgetTerms & { id: string; version: number }) | null {
  if (b.status === 'retired') return null;
  if (b.status === 'approved') return { id: b.id, version: b.version, name: b.name, level: b.level, ref: b.ref, amount: b.amount, from: b.from, to: b.to, alerts: b.alerts };
  return b.approved ? { id: b.id, ...b.approved } : null;
}

const terms = (b: BudgetTerms): BudgetTerms => ({ name: b.name, level: b.level, ref: b.ref, amount: b.amount, from: b.from, to: b.to, alerts: b.alerts });
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'budget';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What a scope is, in words: "Yes Bank", "Credit cards", "ACE credit card". */
export function scopeName(tenant: Pick<TenantConfig, 'warehouse' | 'issuer' | 'displayName'>, level: BudgetLevel, ref: string): string {
  if (level === 'bank') return tenant.displayName ?? tenant.issuer ?? 'The bank';
  if (level === 'portfolio') return PORTFOLIO_LABEL[ref as Portfolio] ?? ref;
  const l = logosFor(tenant).find((x) => x.logo_id === ref);
  return l ? shortLogoName(l.name) : ref;
}

export interface SaveResult {
  ok: boolean;
  error?: string;
  budget?: Budget;
  /** Not refusals: e.g. a program budget bigger than what its portfolio has left. */
  warnings?: string[];
}

/** Adds or changes a budget: it goes straight to waiting for approval. An approved one being changed stays in force until the new version is approved. */
export function saveBudget(tenant: TenantConfig, input: Partial<BudgetTerms> & { id?: string }, by: string): SaveResult {
  const list = budgetsFor(tenant.tenantId);
  const before = input.id ? (list.find((b) => b.id === input.id) ?? null) : null;
  if (input.id && !before) return { ok: false, error: `No budget "${input.id}".` };
  if (before?.status === 'retired') return { ok: false, error: 'It is retired. Bring it back before changing it.' };
  const t: BudgetTerms = {
    name: String(input.name ?? before?.name ?? '').trim(),
    level: (input.level ?? before?.level) as BudgetLevel,
    ref: String(input.ref ?? before?.ref ?? '').trim(),
    amount: Number(input.amount ?? before?.amount),
    from: String(input.from ?? before?.from ?? ''),
    to: String(input.to ?? before?.to ?? ''),
    alerts: [...new Set((Array.isArray(input.alerts) ? input.alerts : (before?.alerts ?? DEFAULT_ALERTS)).map(Number))].sort((a, b) => a - b),
  };
  if (!t.name) return { ok: false, error: 'Give the budget a name.' };
  if (!['bank', 'portfolio', 'program'].includes(t.level)) return { ok: false, error: 'Its level is bank, portfolio or program.' };
  if (t.level === 'bank') t.ref = '';
  if (t.level === 'portfolio' && !(t.ref in PORTFOLIO_LABEL)) return { ok: false, error: 'A portfolio is credit_card (Credit cards) or casa (savings accounts and debit cards).' };
  if (t.level === 'program' && !logosFor(tenant).some((l) => l.logo_id === t.ref)) return { ok: false, error: `"${t.ref}" isn't one of the bank's products. Use a product id from Accounts & cards.` };
  if (!(t.amount > 0)) return { ok: false, error: 'The amount is in rupees and more than zero.' };
  if (!DAY.test(t.from) || !DAY.test(t.to) || Number.isNaN(Date.parse(t.from)) || Number.isNaN(Date.parse(t.to))) return { ok: false, error: 'Give its dates as YYYY-MM-DD.' };
  if (t.from > t.to) return { ok: false, error: 'It ends before it starts.' };
  if (!t.alerts.length || t.alerts.some((a) => !(a > 0 && a <= 100))) return { ok: false, error: 'Alerts are percentages used, from 1 to 100.' };
  if (list.some((b) => b.id !== before?.id && b.status !== 'retired' && b.name.toLowerCase() === t.name.toLowerCase())) return { ok: false, error: `There is already a budget called "${t.name}".` };
  if (before && JSON.stringify(terms(before)) === JSON.stringify(t)) return { ok: true, budget: before };
  const now = new Date().toISOString();
  let id = before?.id ?? slug(t.name);
  while (!before && list.some((b) => b.id === id)) id = `${id}_2`;
  const b: Budget = {
    ...(before ?? { createdBy: by, createdAt: now, version: 0 }),
    ...t,
    id,
    // No drafts (Nimit, 2026-12-03): saving sends it for approval.
    status: 'pending',
    version: before ? before.version + (before.status === 'pending' ? 0 : 1) : 1,
    updatedBy: by,
    updatedAt: now,
    submittedBy: by,
    submittedAt: now,
  } as Budget;
  if (before?.status === 'approved') b.approved = { ...terms(before), version: before.version, approvedBy: before.approvedBy ?? '', approvedAt: before.approvedAt ?? '' };
  delete b.approvedBy;
  delete b.approvedAt;
  putBudget(tenant.tenantId, id, b);
  return { ok: true, budget: b, warnings: nestingWarnings(tenant, b) };
}

/** Draft → waiting for approval. */
export function submitBudget(tenantId: string, id: string, by: string): SaveResult {
  const b = budgetsFor(tenantId).find((x) => x.id === id);
  if (!b) return { ok: false, error: `No budget "${id}".` };
  if (b.status === 'pending') return { ok: true, budget: b }; // saving already sends it
  if (b.status !== 'draft') return { ok: false, error: `It is ${b.status}.` };
  const next: Budget = { ...b, status: 'pending', submittedBy: by, submittedAt: new Date().toISOString() };
  putBudget(tenantId, id, next);
  return { ok: true, budget: next };
}

/** Waiting → approved (anyone with access, recorded): from now on it is in force. */
export function approveBudget(tenantId: string, id: string, by: string): SaveResult {
  const b = budgetsFor(tenantId).find((x) => x.id === id);
  if (!b) return { ok: false, error: `No budget "${id}".` };
  if (b.status !== 'pending') return { ok: false, error: 'Only a budget waiting for approval can be approved.' };
  const next: Budget = { ...b, status: 'approved', approvedBy: by, approvedAt: new Date().toISOString() };
  delete next.approved;
  putBudget(tenantId, id, next);
  return { ok: true, budget: next };
}

/** Retire (no longer in force) or bring it back, waiting for approval again. */
export function retireBudget(tenantId: string, id: string, by: string, back = false): SaveResult {
  const b = budgetsFor(tenantId).find((x) => x.id === id);
  if (!b) return { ok: false, error: `No budget "${id}".` };
  const now = new Date().toISOString();
  const next: Budget = { ...b, status: back ? 'pending' : 'retired', updatedBy: by, updatedAt: now, ...(back ? { submittedBy: by, submittedAt: now } : {}) };
  if (back) delete next.approved;
  putBudget(tenantId, id, next);
  return { ok: true, budget: next };
}

// ---------- spend ----------
/** One day's spend on one item, given by one journey or campaign (or none), on one product. */
interface SpendRow {
  day: string;
  kind: 'offer' | 'benefit';
  item: string;
  via: string | null;
  product: string;
  /** Earned, net of what was clawed back. */
  net: number;
  /** Of that, what was posted by the data's last day. */
  posted: number;
}
interface Spend {
  asOf: string;
  rows: SpendRow[];
}
const spendCache = new Map<string, { stamp: string; spend: Spend }>();

/**
 * Every reward's cost by day, item, giver and product, from the results tables (cached on the results file). An offer
 * given by a journey or campaign has no product on its payout: it is put on the customer's product the offer is for
 * (its own products first, else any of the customer's), so program and portfolio budgets see it.
 */
export function spendOf(tenantId: string): Spend | null {
  const t = resolveTenant(tenantId);
  const bank = t?.warehouse?.bank;
  if (!t || !bank || !warehouseAvailable(bank)) return null;
  // The file as it is: building it is the heavy step, so a budget never triggers one when a file exists.
  const path = existsSync(resultsPath(tenantId)) ? resultsPath(tenantId) : ensureResults(tenantId);
  if (!path || !existsSync(path)) return null;
  const asOf = warehouseSchema(bank).dataAsOf ?? '';
  const stamp = `${statSync(path).mtimeMs}|${asOf}`;
  const hit = spendCache.get(tenantId);
  if (hit?.stamp === stamp) return hit.spend;
  const db = new DatabaseSync(path, { readOnly: true });
  const rows: SpendRow[] = [];
  try {
    const q = (table: string, idCol: string, via: string) =>
      db
        .prepare(
          `SELECT earned_date AS day, ${idCol} AS item, ${via} AS via, logo_id AS product, SUM(cost - COALESCE(clawback, 0)) AS net,
            SUM(CASE WHEN posted_date IS NOT NULL AND posted_date <= ? THEN cost - COALESCE(clawback, 0) ELSE 0 END) AS posted
           FROM ${table} WHERE logo_id IS NOT NULL GROUP BY 1, 2, 3, 4`,
        )
        .all(asOf) as { day: string; item: string; via: string | null; product: string; net: number; posted: number }[];
    for (const r of q('benefit_payouts', 'benefit_id', 'NULL')) rows.push({ ...r, kind: 'benefit', net: Number(r.net) || 0, posted: Number(r.posted) || 0 });
    for (const r of q('offer_payouts', 'offer_id', 'via_item_id')) rows.push({ ...r, kind: 'offer', net: Number(r.net) || 0, posted: Number(r.posted) || 0 });
    // Offers given by a journey or campaign: no product on the payout.
    const given = db
      .prepare(
        `SELECT earned_date AS day, offer_id AS item, via_item_id AS via, customer_id AS cid, cost - COALESCE(clawback, 0) AS net,
          CASE WHEN posted_date IS NOT NULL AND posted_date <= ? THEN cost - COALESCE(clawback, 0) ELSE 0 END AS posted
         FROM offer_payouts WHERE logo_id IS NULL`,
      )
      .all(asOf) as { day: string; item: string; via: string | null; cid: string; net: number; posted: number }[];
    if (given.length) {
      const held = holdings(bank, [...new Set(given.map((g) => String(g.cid)))]);
      const scopeOf = new Map(incentivesFor(t).map((i) => [i.id, i.scope && 'logos' in i.scope ? new Set(i.scope.logos) : null]));
      const lineOfItem = new Map(incentivesFor(t).map((i) => [i.id, i.line ?? 'credit_card']));
      const merged = new Map<string, SpendRow>();
      for (const g of given) {
        const mine = held.get(String(g.cid)) ?? [];
        const scope = scopeOf.get(g.item);
        const product = (scope ? mine.find((p) => scope.has(p)) : undefined) ?? mine.find((p) => lineOfId(p) === lineOfItem.get(g.item)) ?? mine[0] ?? 'unknown';
        const k = `${g.day}|${g.item}|${g.via}|${product}`;
        const m = merged.get(k) ?? { day: g.day, kind: 'offer' as const, item: g.item, via: g.via, product, net: 0, posted: 0 };
        m.net += Number(g.net) || 0;
        m.posted += Number(g.posted) || 0;
        merged.set(k, m);
      }
      rows.push(...merged.values());
    }
  } finally {
    db.close();
  }
  const spend = { asOf, rows };
  spendCache.set(tenantId, { stamp, spend });
  return spend;
}

/** Each customer's products (credit cards, savings accounts, debit cards), oldest first. */
function holdings(bank: string, ids: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const db = new DatabaseSync(warehousePath(bank), { readOnly: true });
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const marks = chunk.map(() => '?').join(',');
      const parts = [`SELECT customer_id AS cid, logo_id AS p, issued_date AS d FROM cards WHERE customer_id IN (${marks})`];
      const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
      if (has('accounts')) parts.push(`SELECT customer_id, product_id, open_date FROM accounts WHERE customer_id IN (${marks})`);
      if (has('debit_cards')) parts.push(`SELECT customer_id, product_id, issued_date FROM debit_cards WHERE customer_id IN (${marks})`);
      const rows = db.prepare(`${parts.join(' UNION ALL ')} ORDER BY 1, 3`).all(...parts.flatMap(() => chunk)) as { cid: unknown; p: string }[];
      for (const r of rows) (out.get(String(r.cid)) ?? out.set(String(r.cid), []).get(String(r.cid))!).push(r.p);
    }
  } finally {
    db.close();
  }
  return out;
}

const inScope = (level: BudgetLevel, ref: string, product: string) =>
  level === 'bank' ? true : level === 'portfolio' ? portfolioOfLine(lineOfId(product)) === ref : product === ref;

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const RUN_RATE_DAYS = 28;

export type Phase = 'scheduled' | 'active' | 'ended';
export type Health = 'on_track' | 'at_risk' | 'spent' | 'not_started';
export interface BudgetView {
  phase: Phase;
  spent: number;
  disbursed: number;
  remaining: number;
  /** % of the amount spent. */
  used: number;
  /** What it will have spent by its end at the last four weeks' rate (active budgets). */
  projected: number;
  /** The day it runs out at that rate, if before its end. */
  runsOutOn: string | null;
  daysLeft: number;
  health: Health;
  /** Each alert threshold reached, with the day it was. */
  crossed: { at: number; on: string }[];
}

/** How a set of terms stands on the spend: spent, projected, thresholds crossed. */
export function viewOf(t: BudgetTerms, spend: Spend): BudgetView {
  const asOf = spend.asOf;
  const phase: Phase = t.from > asOf ? 'scheduled' : t.to < asOf ? 'ended' : 'active';
  const end = t.to < asOf ? t.to : asOf;
  const byDay = new Map<string, number>();
  let spent = 0;
  let disbursed = 0;
  let recent = 0;
  const recentFrom = addDays(asOf, -(RUN_RATE_DAYS - 1));
  for (const r of spend.rows) {
    if (!inScope(t.level, t.ref, r.product)) continue;
    if (r.day >= recentFrom && r.day <= asOf) recent += r.net;
    if (r.day < t.from || r.day > end) continue;
    spent += r.net;
    disbursed += r.posted;
    byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.net);
  }
  const rate = recent / RUN_RATE_DAYS;
  const daysLeft = phase === 'active' ? daysBetween(asOf, t.to) : phase === 'scheduled' ? daysBetween(t.from, t.to) + 1 : 0;
  const projected = phase === 'ended' ? spent : spent + rate * daysLeft;
  const remaining = t.amount - spent;
  const runsOutOn = phase === 'active' && remaining > 0 && rate > 0 && remaining / rate < daysLeft ? addDays(asOf, Math.ceil(remaining / rate)) : null;
  const crossed: { at: number; on: string }[] = [];
  let cum = 0;
  for (const d of [...byDay.keys()].sort()) {
    cum += byDay.get(d)!;
    for (const a of t.alerts) if (!crossed.some((c) => c.at === a) && cum >= (t.amount * a) / 100) crossed.push({ at: a, on: d });
  }
  const health: Health = phase === 'scheduled' ? 'not_started' : spent >= t.amount ? 'spent' : projected > t.amount ? 'at_risk' : 'on_track';
  return { phase, spent: Math.round(spent), disbursed: Math.round(disbursed), remaining: Math.round(remaining), used: Math.round((spent / t.amount) * 1000) / 10, projected: Math.round(projected), runsOutOn, daysLeft, health, crossed };
}

/** A budget's spend day by day (cumulative), against the straight line from nothing to its amount, and what used it. */
export function budgetDetail(tenant: TenantConfig, t: BudgetTerms): { daily: { day: string; spent: number; line: number }[]; top: { id: string; name: string; kind: string; spent: number }[]; givers: { id: string; name: string; spent: number }[] } {
  const spend = spendOf(tenant.tenantId);
  if (!spend) return { daily: [], top: [], givers: [] };
  const end = t.to < spend.asOf ? t.to : spend.asOf;
  const byDay = new Map<string, number>();
  const byItem = new Map<string, { kind: string; spent: number }>();
  const byVia = new Map<string, number>();
  for (const r of spend.rows) {
    if (r.day < t.from || r.day > end || !inScope(t.level, t.ref, r.product)) continue;
    byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.net);
    const it = byItem.get(r.item) ?? { kind: r.kind, spent: 0 };
    it.spent += r.net;
    byItem.set(r.item, it);
    if (r.via) byVia.set(r.via, (byVia.get(r.via) ?? 0) + r.net);
  }
  const total = daysBetween(t.from, t.to) + 1;
  const daily: { day: string; spent: number; line: number }[] = [];
  let cum = 0;
  for (let d = t.from, n = 1; d <= end; d = addDays(d, 1), n++) {
    cum += byDay.get(d) ?? 0;
    daily.push({ day: d, spent: Math.round(cum), line: Math.round((t.amount * n) / total) });
  }
  const names = new Map(incentivesFor(tenant).map((i) => [i.id, i.label]));
  const flows = new Map(listCampaigns(tenant.tenantId).map((c) => [c.sessionId, `${c.kind === 'flow' ? 'Journey' : 'Campaign'} "${c.name}"`]));
  return {
    daily,
    top: [...byItem.entries()].sort((a, b) => b[1].spent - a[1].spent).slice(0, 8).map(([id, v]) => ({ id, name: names.get(id) ?? id, kind: v.kind, spent: Math.round(v.spent) })),
    givers: [...byVia.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, s]) => ({ id, name: flows.get(id) ?? id, spent: Math.round(s) })),
  };
}

// ---------- level 1: an item's own cap ----------
export interface ItemCap {
  id: string;
  name: string;
  kind: 'offer' | 'benefit';
  status: string;
  cap: number | null;
  spent: number;
  remaining: number | null;
  used: number | null;
  health: Health;
}

/** Spend on one offer or benefit, or given by one journey or campaign, to date. */
function itemSpend(spend: Spend, id: string): number {
  let s = 0;
  for (const r of spend.rows) if (r.item === id || r.via === id) s += r.net;
  return s;
}

/**
 * Every live or paused benefit and offer with what it has cost to date, and its own cap if it has one (Nimit,
 * 2026-12-03: tracked per benefit and per offer; journeys and campaigns spend only through these).
 */
export function itemCaps(tenant: TenantConfig): ItemCap[] {
  const spend = spendOf(tenant.tenantId);
  return incentivesFor(tenant)
    .filter((i) => i.status !== 'draft')
    .map((i) => {
      const spent = spend ? Math.round(itemSpend(spend, i.id)) : 0;
      const cap = Number(i.budgetCap) > 0 ? Number(i.budgetCap) : null;
      return {
        id: i.id,
        name: i.label,
        kind: kindOfIncentive(i) === 'cvp' ? ('benefit' as const) : ('offer' as const),
        status: i.status,
        cap,
        spent,
        remaining: cap == null ? null : cap - spent,
        used: cap == null ? null : Math.round((spent / cap) * 1000) / 10,
        health: (cap == null ? 'on_track' : spent >= cap ? 'spent' : spent >= cap * 0.8 ? 'at_risk' : 'on_track') as Health,
      };
    })
    .sort((x, y) => y.spent - x.spent);
}

// ---------- what an item falls under ----------
/** The products an offer, benefit or campaign can pay out on: its scope's, or every product of its type(s). */
function productsOf(tenant: TenantConfig, scope: Scope | null | undefined, lines: ProductLine[]): string[] {
  const all = logosFor(tenant).filter((l) => l.status !== 'retired');
  if (scope && 'logos' in scope) return scope.logos;
  return all.filter((l) => lines.includes(lineOf(l))).map((l) => l.logo_id);
}

/** Does a scope budget cover any of these products? */
const covers = (t: BudgetTerms, products: string[]) => t.level === 'bank' || products.some((p) => inScope(t.level, t.ref, p));

export interface BudgetLine {
  id: string;
  name: string;
  level: BudgetLevel | 'item';
  scope: string;
  amount: number;
  from: string | null;
  to: string | null;
  spent: number;
  remaining: number;
  used: number;
  runsOutOn: string | null;
  health: Health;
  /** It covers only some of the item's products: when spent, issuing stops for those products only. */
  partial?: boolean;
}

export interface ItemBudgetStatus {
  /** ok · at_risk (a budget it falls under will run out before its end) · spent (new issuing has stopped). */
  status: 'ok' | 'at_risk' | 'spent';
  /** Its own cap, if it has one. */
  own: BudgetLine | null;
  /** The budget above it with the least left. */
  tightest: BudgetLine | null;
  /** Every budget in force it falls under. */
  all: BudgetLine[];
  asOf: string | null;
}

/** The budgets an offer, benefit, journey or campaign falls under, as of the data's last day: what agents read. */
export function budgetStatusOf(tenantId: string, itemId: string): ItemBudgetStatus {
  const tenant = resolveTenant(tenantId);
  const empty: ItemBudgetStatus = { status: 'ok', own: null, tightest: null, all: [], asOf: null };
  if (!tenant) return empty;
  const inc = incentivesFor(tenant).find((i) => i.id === itemId);
  let products: string[];
  let own: { name: string; cap: number } | null = null;
  if (inc) {
    products = productsOf(tenant, inc.scope, [inc.line ?? 'credit_card']);
    if (Number(inc.budgetCap) > 0) own = { name: inc.label, cap: Number(inc.budgetCap) };
  } else {
    const c = loadStores(itemId).campaign as { name?: string; scope?: Scope | null; budgetCap?: number | null } | null;
    if (!c) return empty;
    products = productsOf(tenant, c.scope, ['credit_card', 'savings', 'debit_card']);
    if (typeof c.budgetCap === 'number' && c.budgetCap > 0) own = { name: c.name ?? 'This item', cap: c.budgetCap };
  }
  return statusFor(tenant, products, own, itemId);
}

/** The budgets above a journey or campaign's scope (its own cap aside): for the designer's budget pass. */
export function scopeBudgetStatus(tenantId: string, scope: Scope | null | undefined): ItemBudgetStatus {
  const tenant = resolveTenant(tenantId);
  if (!tenant) return { status: 'ok', own: null, tightest: null, all: [], asOf: null };
  return statusFor(tenant, productsOf(tenant, scope, ['credit_card', 'savings', 'debit_card']), null);
}

/** The same for a set of products (e.g. a new item not saved yet), with an optional own cap. */
export function statusFor(tenant: TenantConfig, products: string[], own: { name: string; cap: number } | null, itemId?: string): ItemBudgetStatus {
  const spend = spendOf(tenant.tenantId);
  const all: BudgetLine[] = [];
  for (const b of budgetsFor(tenant.tenantId)) {
    const t = inForce(b);
    if (!t || !covers(t, products) || !spend) continue;
    const v = viewOf(t, spend);
    if (v.phase !== 'active') continue;
    // A budget over only some of its products (an ACE budget, for an offer on every card) stops issuing to those only.
    const partial = t.level !== 'bank' && !products.every((p) => inScope(t.level, t.ref, p));
    all.push({ id: b.id, name: t.name, level: t.level, scope: scopeName(tenant, t.level, t.ref), amount: t.amount, from: t.from, to: t.to, spent: v.spent, remaining: v.remaining, used: v.used, runsOutOn: v.runsOutOn, health: v.health, ...(partial ? { partial: true } : {}) });
  }
  let ownLine: BudgetLine | null = null;
  if (own) {
    const spent = spend && itemId ? Math.round(itemSpend(spend, itemId)) : 0;
    ownLine = { id: itemId ?? 'new', name: `${own.name}'s own cap`, level: 'item', scope: own.name, amount: own.cap, from: null, to: null, spent, remaining: own.cap - spent, used: Math.round((spent / own.cap) * 1000) / 10, runsOutOn: null, health: spent >= own.cap ? 'spent' : spent >= own.cap * 0.8 ? 'at_risk' : 'on_track' };
  }
  const whole = all.filter((l) => !l.partial);
  const tightest = [...whole].sort((a, b) => a.remaining - b.remaining)[0] ?? null;
  const every = [...(ownLine ? [ownLine] : []), ...whole];
  // A spent budget over some of its products: issuing has stopped for those, so it is at risk, not stopped.
  const status = every.some((l) => l.health === 'spent') ? 'spent' : every.some((l) => l.health === 'at_risk') || all.some((l) => l.health === 'spent') ? 'at_risk' : 'ok';
  return { status, own: ownLine, tightest, all, asOf: spend?.asOf ?? null };
}

/** The short form for an agent's list: its own cap and the tightest budget above it. */
export function budgetBrief(s: ItemBudgetStatus): Record<string, unknown> | null {
  if (!s.own && !s.tightest && !s.all.length) return null;
  const line = (l: BudgetLine) => ({ budget: l.name, scope: l.scope, allowed: l.amount, consumed: l.spent, remaining: l.remaining, usedPct: l.used, ...(l.from ? { window: `${l.from} to ${l.to}` } : {}), ...(l.runsOutOn ? { runsOutOn: l.runsOutOn } : {}) });
  return {
    status: s.status === 'spent' ? 'spent: new issuing has stopped, do not use it' : s.status === 'at_risk' ? 'at risk: a budget it falls under runs out before its end at the current rate' : 'ok',
    ...(s.own ? { ownCap: line(s.own) } : {}),
    ...(s.tightest ? { tightestAbove: line(s.tightest) } : {}),
    ...(s.all.some((l) => l.partial && l.health === 'spent') ? { stoppedFor: s.all.filter((l) => l.partial && l.health === 'spent').map((l) => `${l.scope} holders ("${l.name}" is spent)`) } : {}),
    asOf: s.asOf,
  };
}

/** A budget bigger than what the budgets above it have left: worth a warning, never a refusal. */
function nestingWarnings(tenant: TenantConfig, b: BudgetTerms): string[] {
  if (b.level === 'bank') return [];
  const spend = spendOf(tenant.tenantId);
  if (!spend) return [];
  const out: string[] = [];
  for (const o of budgetsFor(tenant.tenantId)) {
    const t = inForce(o);
    if (!t || t.level === b.level || (b.level === 'portfolio' && t.level === 'program')) continue;
    // Above it: the bank, or (for a program) its portfolio.
    if (t.level === 'portfolio' && portfolioOfLine(lineOfId(b.ref)) !== t.ref) continue;
    if (t.to < b.from || t.from > b.to) continue;
    const v = viewOf(t, spend);
    if (b.amount > v.remaining) out.push(`It is more than "${t.name}" has left (₹${v.remaining.toLocaleString('en-IN')} of ₹${t.amount.toLocaleString('en-IN')}).`);
  }
  return out;
}

/**
 * Spend for any slice, for the page agent: within a scope (and/or one item or giver), over dates, grouped by day, week,
 * month, product, portfolio or item. Spent is net of clawbacks; disbursed is what was posted.
 */
export function spendSlice(tenant: TenantConfig, q: { level?: BudgetLevel; ref?: string; item?: string; from?: string; to?: string; by?: 'day' | 'week' | 'month' | 'product' | 'portfolio' | 'item' | 'none' }) {
  const spend = spendOf(tenant.tenantId);
  if (!spend) return { error: "This bank's data isn't connected, so there is no spend to read." };
  const from = q.from && DAY.test(q.from) ? q.from : '0000-01-01';
  const to = q.to && DAY.test(q.to) ? q.to : spend.asOf;
  const level = q.level ?? 'bank';
  const names = new Map(incentivesFor(tenant).map((i) => [i.id, i.label]));
  const products = new Map(logosFor(tenant).map((l) => [l.logo_id, shortLogoName(l.name)]));
  const weekOf = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
  const groups = new Map<string, { spent: number; disbursed: number }>();
  let spent = 0;
  let disbursed = 0;
  for (const r of spend.rows) {
    if (r.day < from || r.day > to || !inScope(level, q.ref ?? '', r.product)) continue;
    if (q.item && r.item !== q.item && r.via !== q.item) continue;
    spent += r.net;
    disbursed += r.posted;
    const k = q.by === 'day' ? r.day : q.by === 'week' ? weekOf(r.day) : q.by === 'month' ? r.day.slice(0, 7) : q.by === 'product' ? (products.get(r.product) ?? r.product) : q.by === 'portfolio' ? PORTFOLIO_LABEL[portfolioOfLine(lineOfId(r.product))] : q.by === 'item' ? `${names.get(r.item) ?? r.item} (${r.kind})` : null;
    if (k == null) continue;
    const g = groups.get(k) ?? { spent: 0, disbursed: 0 };
    g.spent += r.net;
    g.disbursed += r.posted;
    groups.set(k, g);
  }
  const rows = [...groups.entries()].map(([key, g]) => ({ key, spent: Math.round(g.spent), disbursed: Math.round(g.disbursed) }));
  rows.sort((a, b) => (['day', 'week', 'month'].includes(q.by ?? '') ? a.key.localeCompare(b.key) : b.spent - a.spent));
  return { scope: level === 'bank' ? 'the bank' : scopeName(tenant, level, q.ref ?? ''), from: from === '0000-01-01' ? null : from, to, asOf: spend.asOf, spent: Math.round(spent), disbursed: Math.round(disbursed), rows: rows.slice(0, 120) };
}

/** Every budget with how it stands, every item cap, and the alerts: the Budgets page. */
export function budgetsPage(tenant: TenantConfig) {
  const spend = spendOf(tenant.tenantId);
  const budgets = budgetsFor(tenant.tenantId).map((b) => {
    const t = inForce(b);
    return { ...b, scopeName: scopeName(tenant, b.level, b.ref), view: spend ? viewOf(b, spend) : null, inForce: t ? { amount: t.amount, from: t.from, to: t.to, view: spend ? viewOf(t, spend) : null } : null };
  });
  const alerts: { id: string; name: string; scope: string; at: number; on: string; health: Health }[] = [];
  for (const b of budgets) {
    const v = b.inForce?.view;
    if (!v || v.phase !== 'active' || !v.crossed.length) continue;
    const last = v.crossed[v.crossed.length - 1];
    alerts.push({ id: b.id, name: b.name, scope: b.scopeName, at: last.at, on: last.on, health: v.health });
  }
  alerts.sort((a, b) => b.on.localeCompare(a.on));
  return { asOf: spend?.asOf ?? null, budgets, caps: itemCaps(tenant), alerts, products: logosFor(tenant).filter((l) => l.status !== 'retired').map((l) => ({ id: l.logo_id, name: shortLogoName(l.name), line: lineOf(l) })) };
}

export type { Incentive };
