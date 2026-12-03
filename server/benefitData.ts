// What a benefit is earned on, read the same way by the results build (server/results/simulate.ts) and the benefit
// Overview (server/incentiveOverview.ts), so the two can't disagree (Nimit, 2026-12-03: the benefit Overview as
// Spend impact → Engagement → Cost & payouts → Split by product, from the team's Manage Offers analytics).
import { createHash } from 'node:crypto';
import type { Incentive } from './incentives';

/** How a benefit pays: per transaction, once past a threshold, once a cycle, on a balance, or on an event. */
export type BenefitShape = 'transaction' | 'threshold' | 'milestone' | 'balance' | 'event';

export function benefitShape(i: Pick<Incentive, 'costType' | 'trigger'> & { spec?: unknown }): BenefitShape {
  const t = (i.spec as { offerType?: string } | undefined)?.offerType;
  if (t === 'MILESTONE') return 'milestone';
  if (t === 'BALANCE_BUILDER') return 'balance';
  if (t === 'EVENT_BASED') return 'event';
  if (t === 'TRANSACTION') return 'transaction';
  if (i.costType === 'pctOfBalanceGrowth' || i.costType === 'rateBonus') return 'balance';
  if (i.costType === 'pctOfSpend' || i.costType === 'interest') return 'transaction';
  // Each qualifying EMI conversion earns it (a flat fee waiver too): per transaction.
  if (String(i.trigger?.action ?? '') === 'emi_conversion') return 'transaction';
  if (i.costType === 'cardFee') return 'threshold';
  const a = String(i.trigger?.action ?? '');
  if (/spend/.test(a)) return 'milestone';
  return 'event';
}

/**
 * Earned by everyone eligible on its own (Nimit, 2026-12-03: "journeys and campaigns are a way to BOOST an offer or
 * benefit"): every benefit, and an offer that starts on its own dates (startsOn 'fixed', or not set: the starting
 * menu's offers read "On the offer dates, for every eligible customer"). An opt-in offer or one a journey or campaign
 * gives reaches only those customers.
 */
export const earnedOnItsOwn = (i: { kind?: string; startsOn?: string }) => i.kind === 'cvp' || !i.startsOn || i.startsOn === 'fixed';

/** Whether the demo data can show what earns it: card or debit card purchases, and EMI conversions. Savings events not yet. */
export const measurableOnPurchases = (i: Pick<Incentive, 'trigger' | 'costType'> & { spec?: unknown }) => {
  const a = String(i.trigger?.action ?? '');
  const shape = benefitShape(i);
  return (shape === 'transaction' || shape === 'threshold' || shape === 'milestone') && (a === 'spend' || a === 'debit_spend' || a === 'emi_conversion' || i.costType === 'cardFee');
};

/** Whether a benefit is earned on debit card purchases (else credit card transactions). */
export const onDebit = (i: Pick<Incentive, 'trigger'> & { line?: string }) => i.line === 'debit_card' || String(i.trigger?.action ?? '').startsWith('debit');

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;

/** An offer's cohorts, resolved to their approved queries (`withCohorts` in cohorts.ts); null sql = not approved. */
export type CohortRule = { rule: 'IN' | 'NOT_IN'; sql: string | null };
type WithCohorts = { cohortRules?: CohortRule[] };
/**
 * Cohorts narrow who may earn it (2026-12-03): IN keeps only that cohort's customers, NOT_IN leaves them out. A cohort
 * that isn't approved any more fails closed for IN (nobody) and is ignored for NOT_IN. Its query uses the warehouse's
 * table names; with the warehouse attached they resolve there (the results tables have other names).
 */
export function cohortClause(i: WithCohorts, col: string): string {
  return (i.cohortRules ?? [])
    .map((c) => (c.rule === 'IN' ? (c.sql ? ` AND ${col} IN (SELECT customer_id FROM (${c.sql}))` : ' AND 0') : c.sql ? ` AND ${col} NOT IN (SELECT customer_id FROM (${c.sql}))` : ''))
    .join('');
}

/**
 * Every purchase on the cards a benefit is on, between two days: tid, id (customer), logo (the card product), d (day),
 * amt, cat, eligible (1 when it counts toward the benefit: its category, or every purchase). `p` prefixes the
 * warehouse tables ("wh." when the warehouse is attached).
 */
export function purchasesSql(i: Pick<Incentive, 'trigger'> & { line?: string; scope?: unknown } & WithCohorts, cat: string | null, from: string, to: string, p = ''): string {
  const logos = (i.scope as { logos?: string[] } | null | undefined)?.logos;
  // What counts: its category (if any), and for an EMI offer only EMI conversions of at least its minimum.
  const conds = [cat ? `x.cat = ${lit(cat)}` : '', String(i.trigger?.action ?? '') === 'emi_conversion' ? `x.is_emi = 1 AND x.amt >= ${Number((i.trigger as { minAmount?: number }).minAmount) || 0}` : ''].filter(Boolean);
  const elig = conds.length ? `CASE WHEN ${conds.join(' AND ')} THEN 1 ELSE 0 END` : '1';
  const inner = onDebit(i)
    ? `SELECT 'D' || a.rowid AS tid, a.customer_id AS id, dc.product_id AS logo, a.txn_date AS d, a.amount AS amt, a.category AS cat, 0 AS is_emi
       FROM ${p}account_txns a JOIN ${p}debit_cards dc ON dc.debit_card_id = a.debit_card_id
       WHERE a.direction = 'debit' AND a.channel IN ('POS', 'ECOM') AND a.txn_date BETWEEN ${lit(from)} AND ${lit(to)}${logos?.length ? ` AND dc.product_id IN (${logos.map(lit).join(',')})` : ''}`
    : `SELECT t.transaction_id AS tid, t.customer_id AS id, c.logo_id AS logo, t.transaction_date AS d, t.amount AS amt, t.category AS cat, t.is_emi AS is_emi
       FROM ${p}transactions t JOIN ${p}cards c ON c.card_id = t.card_id
       WHERE t.transaction_date BETWEEN ${lit(from)} AND ${lit(to)}${logos?.length ? ` AND c.logo_id IN (${logos.map(lit).join(',')})` : ''}`;
  return `SELECT x.*, ${elig} AS eligible FROM (${inner}) x WHERE 1 = 1${cohortClause(i, 'x.id')}`;
}

/** The customers who hold a card the benefit is on (its eligible customers), optionally one card product. */
export function holdersSql(i: Pick<Incentive, 'trigger'> & { line?: string; scope?: unknown } & WithCohorts, logo: string | null = null, p = ''): string {
  const logos = logo ? [logo] : (i.scope as { logos?: string[] } | null | undefined)?.logos;
  return onDebit(i)
    ? `SELECT DISTINCT customer_id FROM ${p}debit_cards WHERE 1 = 1${logos?.length ? ` AND product_id IN (${logos.map(lit).join(',')})` : ''}${cohortClause(i, 'customer_id')}`
    : `SELECT DISTINCT customer_id FROM ${p}cards WHERE 1 = 1${logos?.length ? ` AND logo_id IN (${logos.map(lit).join(',')})` : ''}${cohortClause(i, 'customer_id')}`;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * When an earned reward is credited, from the benefit's posting rule (spec.posting): immediately, N days after the
 * transaction, or with the next statement (+ N days). Starting-menu benefits: with the next statement (the 5th of
 * next month). Null when posting is off (a display-only benefit: nothing is credited).
 */
export function postingDate(i: { spec?: unknown }, earned: string): string | null {
  const p = (i.spec as { posting?: { enabled?: boolean; mode?: string; daysAfter?: number; trigger?: string } } | undefined)?.posting;
  if (p?.enabled === false) return null;
  if (p?.mode === 'IMMEDIATELY') return earned;
  const after = Number(p?.daysAfter) || 0;
  if (p?.trigger === 'TRANSACTION') return addDays(earned, after);
  const t = new Date(`${earned}T00:00:00Z`);
  return addDays(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 5)).toISOString().slice(0, 10), after);
}

/** Whether a refund takes the reward back (spec.allowReversal; starting-menu benefits: yes). */
export const takesBack = (i: { spec?: unknown }) => (i.spec as { allowReversal?: boolean } | undefined)?.allowReversal !== false;

/**
 * Refunds, for the demo (the warehouse has none): about 2.5% of purchases, more for shopping and travel than fuel or
 * bills, refunded in full (most) or half, 2–20 days later, never after the data's last day. Seeded by the
 * transaction, so the same purchase is always refunded the same way.
 */
const REFUND_RATE: Record<string, number> = { online_shopping: 0.05, travel: 0.045, electronics: 0.04, others: 0.02, dining: 0.012, grocery: 0.01, fuel: 0.004, utilities: 0.003 };
const unit = (...k: string[]) => createHash('sha1').update(k.join('|')).digest().readUInt32BE(0) / 2 ** 32;
export function refundOf(tid: string, day: string, amount: number, cat: string | null, lastDay: string): { day: string; amount: number } | null {
  if (unit('refund', tid) >= (REFUND_RATE[cat ?? ''] ?? 0.02)) return null;
  const d = addDays(day, 2 + Math.floor(unit('refund-day', tid) * 19));
  if (d > lastDay) return null;
  return { day: d, amount: Math.round(amount * (unit('refund-full', tid) < 0.8 ? 1 : 0.5) * 100) / 100 };
}

/** The cycle a day falls in, for a milestone or threshold: cycles of `days` from the window's first day. */
export function cycleStart(from: string, day: string, days: number): string {
  const k = Math.floor((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 / Math.max(1, days));
  return addDays(from, k * Math.max(1, days));
}
