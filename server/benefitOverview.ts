// A benefit's Overview (Nimit, 2026-12-03, from the team's Manage Offers analytics): Spend impact → Engagement →
// Cost & payouts → Split by product. Fixed code, no model call: aggregate queries on the bank's purchases (the
// benefit's own cards, server/benefitData.ts) and the results tables (benefit_payouts, server/results/simulate.ts).
// Every definition is one place, so the numbers reconcile: participating ≤ eligible, the bands add up to the eligible
// customers, and on any day earned = pending + posted + clawed back.
import { withCohorts } from './cohorts';
import { existsSync, readFileSync } from 'node:fs';
import { diskCached } from './diskCache';
import { benefitShape, cycleStart, holdersSql, onDebit, purchasesSql, type BenefitShape } from './benefitData';
import { listCampaigns, loadStores } from './campaignFiles';
import type { Incentive } from './incentives';
import { logosFor, shortLogoName } from './logos';
import { categoryOf, resultsWindow } from './results/simulate';
import type { TenantConfig } from './tenants';
import { runWithResults } from './warehouse';

export type Period = '30' | '90' | 'all';
export type Grain = 'day' | 'week';
export const BANDS = ['Not started', '1–49%', '50–89%', '90–99%', 'Achieved'] as const;

export interface BenefitOverviewData {
  shape: BenefitShape;
  /** Every purchase counts toward it (no category): the eligible row would repeat all spend, so it is left out. */
  allPurchases: boolean;
  category: string | null;
  /** What earns it, in words: "spend on dining", "EMI conversions of ₹5,000 or more", "every purchase". */
  earnsOn: string;
  /** An offer (earned on its own; journeys and campaigns boost it) or a benefit: for the page's words. */
  noun: 'offer' | 'benefit';
  threshold: number;
  cycleDays: number | null;
  period: Period;
  grain: Grain;
  from: string;
  to: string;
  products: { id: string; name: string }[];
  spend: {
    total: number;
    txns: number;
    eligible: number;
    eligibleTxns: number;
    days: number;
    series: { at: string; total: number; eligible: number }[];
    /** Before vs after joining: spend a week per customer in the 4 weeks before joining and the 4 after. */
    lift: { measured: number; joined: number; before: number; after: number } | null;
  };
  engagement: {
    eligible: number;
    started: number;
    achieved: number | null;
    nearMiss: number | null;
    /** Per month (partial months flagged): customers per state (Participating / Not started, or the bands). */
    months: { month: string; partial: boolean; values: Record<string, number> }[];
  };
  payouts: {
    postingOff: boolean;
    qualifiers: number;
    pending: number;
    beneficiaries: number;
    posted: number;
    clawback: number;
    series: { at: string; pending: number; posted: number; clawback: number }[];
  };
  /** Days a journey or campaign sent a message carrying this benefit. */
  comms: { at: string; sent: number; by: string }[];
}

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const LIFT_DAYS = 28;

/** The cycle a milestone or threshold resets on (the results build uses the same). */
export const cycleDaysOf = (i: Incentive, shape: BenefitShape) => (shape === 'threshold' ? Math.max(i.trigger?.withinDays ?? 365, 1) : Math.max(i.trigger?.withinDays ?? 90, 1));

/**
 * `table`: where its earnings are, benefit_payouts (a benefit) or offer_payouts (an offer earned on its own by everyone
 * eligible: the same sections as a benefit, since journeys and campaigns only boost it).
 */
export function benefitOverview(tenant: TenantConfig, i0: Incentive, resultsFile: string, opts: { period?: string; grain?: string; product?: string } = {}, table: 'benefit_payouts' | 'offer_payouts' = 'benefit_payouts'): BenefitOverviewData | null {
  const i = withCohorts(tenant.tenantId, i0); // its cohorts narrow who is eligible
  const bank = tenant.warehouse?.bank;
  const win = bank ? resultsWindow(bank) : null;
  if (!bank || !win) return null;
  const period: Period = opts.period === '30' || opts.period === '90' ? opts.period : 'all';
  const grain: Grain = opts.grain === 'day' ? 'day' : 'week';
  const product = opts.product && /^[a-z0-9_]{1,60}$/i.test(opts.product) ? opts.product : null;
  // Cached until the bank's data or the results change (the results file's own key).
  let rk = 'none';
  try {
    rk = existsSync(`${resultsFile}.json`) ? String((JSON.parse(readFileSync(`${resultsFile}.json`, 'utf8')) as { key?: string }).key ?? '').slice(0, 10) : 'none';
  } catch {
    /* uncached key */
  }
  return diskCached(bank, `bo:${i.id}:${period}:${grain}:${product ?? 'all'}:${rk}`, () => compute(tenant, i, resultsFile, bank, win, period, grain, product, table));
}

function compute(tenant: TenantConfig, i: Incentive, file: string, bank: string, win: { from: string; to: string }, period: Period, grain: Grain, product: string | null, table: 'benefit_payouts' | 'offer_payouts'): BenefitOverviewData {
  const run = (sql: string) => {
    const t0 = Date.now();
    const rows = runWithResults(bank, sql, file).rows;
    // BENEFIT_TIMING=1: each query's time, to find a slow one.
    if (process.env.BENEFIT_TIMING) console.log(`[benefit] ${Date.now() - t0}ms ${sql.replace(/\s+/g, ' ').slice(0, 90)}`);
    return rows;
  };
  const one = (sql: string) => run(sql)[0] ?? {};
  const shape = benefitShape(i);
  const cat = categoryOf(i);
  const to = win.to;
  const from = period === 'all' ? win.from : [addDays(to, -(Number(period) - 1)), win.from].sort()[1];
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  const ofProduct = product ? ` AND logo = ${lit(product)}` : '';
  const P = (a: string, b: string) => `SELECT * FROM (${purchasesSql(i, cat, a, b)}) WHERE 1 = 1${ofProduct}`;
  // The Monday of its week ('-6 days' then 'weekday 1': a Monday stays in its own week).
  const bucket = grain === 'day' ? 'd' : `date(d, '-6 days', 'weekday 1')`;
  const min = i.trigger?.minAmount ?? 0;
  const emi = String(i.trigger?.action ?? '') === 'emi_conversion';
  const cycleDays = shape === 'milestone' || shape === 'threshold' ? cycleDaysOf(i, shape) : null;
  const logos = logosFor(tenant);
  const scoped = (i.scope as { logos?: string[] } | undefined)?.logos;
  const products = (scoped?.length ? scoped : logos.filter((l) => (onDebit(i) ? l.line === 'debit_card' : !l.line || l.line === 'credit_card')).map((l) => l.logo_id)).map((id) => ({ id, name: shortLogoName(logos.find((l) => l.logo_id === id)?.name ?? id) }));

  // ---- Spend impact
  const tot = one(`SELECT COUNT(*) AS n, COALESCE(SUM(amt), 0) AS s, COALESCE(SUM(eligible), 0) AS en, COALESCE(SUM(CASE WHEN eligible = 1 THEN amt ELSE 0 END), 0) AS es FROM (${P(from, to)})`);
  const series = run(`SELECT ${bucket} AS at, SUM(amt) AS total, SUM(CASE WHEN eligible = 1 THEN amt ELSE 0 END) AS eligible FROM (${P(from, to)}) GROUP BY 1 ORDER BY 1`).map((r) => ({ at: String(r.at), total: Math.round(Number(r.total)), eligible: Math.round(Number(r.eligible)) }));
  // Before vs after joining: joining = the first eligible purchase in the period (for a milestone, the first of its
  // cycle: never the day it is reached, which over-states the lift). Customers with 4 weeks of data on both sides.
  const firstDay = String(one(onDebit(i) ? `SELECT MIN(txn_date) AS d FROM account_txns WHERE debit_card_id IS NOT NULL` : `SELECT MIN(transaction_date) AS d FROM transactions`).d ?? from);
  const lo = [addDays(firstDay, LIFT_DAYS), from].sort()[1];
  const hi = addDays(to, -LIFT_DAYS);
  let lift: BenefitOverviewData['spend']['lift'] = null;
  if (lo <= hi) {
    const p = P(addDays(lo, -LIFT_DAYS), to);
    // One pass, no self-join (that timed out on a product filter): each row carries its customer's joining day.
    const r = one(`WITH w AS (SELECT id, d, amt, MIN(CASE WHEN eligible = 1 AND d BETWEEN ${lit(from)} AND ${lit(to)} THEN d END) OVER (PARTITION BY id) AS jd FROM (${p}))
      SELECT COUNT(DISTINCT CASE WHEN jd IS NOT NULL THEN id END) AS joined,
        COUNT(DISTINCT CASE WHEN jd BETWEEN ${lit(lo)} AND ${lit(hi)} THEN id END) AS n,
        COALESCE(SUM(CASE WHEN jd BETWEEN ${lit(lo)} AND ${lit(hi)} AND d >= date(jd, '-${LIFT_DAYS} days') AND d < jd THEN amt END), 0) AS b,
        COALESCE(SUM(CASE WHEN jd BETWEEN ${lit(lo)} AND ${lit(hi)} AND d > jd AND d <= date(jd, '+${LIFT_DAYS} days') THEN amt END), 0) AS a
      FROM w`);
    const n = Number(r.n);
    if (n > 0) lift = { measured: n, joined: Number(r.joined), before: Math.round(Number(r.b) / n / 4), after: Math.round(Number(r.a) / n / 4) };
  }

  // ---- Engagement
  const eligible = Number(one(`SELECT COUNT(*) AS n FROM (${holdersSql(i, product)})`).n);
  const started = Number(one(`SELECT COUNT(DISTINCT id) AS n FROM (${P(from, to)}) WHERE eligible = 1`).n);
  const monthsIn = [...new Set(Array.from({ length: days }, (_, k) => addDays(from, k).slice(0, 7)))];
  const months: BenefitOverviewData['engagement']['months'] = [];
  let achieved: number | null = null;
  let nearMiss: number | null = null;
  if (shape === 'milestone' || shape === 'threshold') {
    for (const m of monthsIn) {
      const end = [monthEnd(m), to].sort()[0];
      const c = cycleStart(win.from, end, cycleDays!);
      const rows = run(`SELECT CASE WHEN s >= ${min} THEN 'Achieved' WHEN s >= ${0.9 * min} THEN '90–99%' WHEN s >= ${0.5 * min} THEN '50–89%' ELSE '1–49%' END AS band, COUNT(*) AS n
        FROM (SELECT id, SUM(amt) AS s FROM (${P(c, end)}) WHERE eligible = 1 GROUP BY id) GROUP BY 1`);
      const values: Record<string, number> = Object.fromEntries(BANDS.map((b) => [b, 0]));
      for (const r of rows) values[String(r.band)] = Number(r.n);
      values['Not started'] = Math.max(0, eligible - rows.reduce((s, r) => s + Number(r.n), 0));
      months.push({ month: m, partial: end !== monthEnd(m) || (m === from.slice(0, 7) && from.slice(8) !== '01'), values });
    }
    const last = months[months.length - 1]?.values;
    achieved = last?.Achieved ?? 0;
    nearMiss = last?.['90–99%'] ?? 0;
  } else {
    const rows = run(`SELECT substr(d, 1, 7) AS m, COUNT(DISTINCT id) AS n FROM (${P(from, to)}) WHERE eligible = 1 GROUP BY 1`);
    for (const m of monthsIn) {
      const n = Number(rows.find((r) => String(r.m) === m)?.n ?? 0);
      months.push({ month: m, partial: [monthEnd(m), to].sort()[0] !== monthEnd(m) || (m === from.slice(0, 7) && from.slice(8) !== '01'), values: { Participating: n, 'Not started': Math.max(0, eligible - n) } });
    }
  }

  // ---- Cost & payouts (benefit_payouts)
  const postingOff = (i.spec as { posting?: { enabled?: boolean } } | undefined)?.posting?.enabled === false;
  const pay = payoutSummary(run, `SELECT * FROM ${table} WHERE ${table === 'offer_payouts' ? 'offer_id' : 'benefit_id'} = ${lit(i.id)}${product ? ` AND logo_id = ${lit(product)}` : ''}`, from, to, grain);
  const comms = commsFor(tenant.tenantId, i.id, from, to, run);

  return {
    shape,
    allPurchases: !cat && !emi,
    category: cat,
    earnsOn: emi ? `EMI conversions of ₹${min.toLocaleString('en-IN')} or more${cat ? ` on ${cat.replace(/_/g, ' ')}` : ''}` : cat ? `spend on ${cat.replace(/_/g, ' ')}` : 'every purchase',
    noun: i.kind === 'cvp' ? 'benefit' : 'offer',
    threshold: min,
    cycleDays,
    period,
    grain,
    from,
    to,
    products,
    spend: { total: Math.round(Number(tot.s)), txns: Number(tot.n), eligible: Math.round(Number(tot.es)), eligibleTxns: Number(tot.en), days, series, lift },
    engagement: { eligible, started, achieved, nearMiss, months },
    payouts: { postingOff, ...pay },
    comms,
  };
}

type Run = (sql: string) => Record<string, unknown>[];

/**
 * Pending, posted and clawed back from a payouts table (benefit_payouts or offer_payouts, filtered by `rowsSql`): the
 * tiles for the period and a series. Pending is a balance on each day; posted and clawed back add up from `from`.
 * On any day, what was earned = pending + posted + clawed back.
 */
export function payoutSummary(run: Run, rowsSql: string, from: string, to: string, grain: Grain) {
  const pt = run(`SELECT
      COUNT(DISTINCT CASE WHEN earned_date BETWEEN ${lit(from)} AND ${lit(to)} THEN customer_id END) AS q,
      COUNT(DISTINCT CASE WHEN posted_date BETWEEN ${lit(from)} AND ${lit(to)} THEN customer_id END) AS b,
      COALESCE(SUM(CASE WHEN earned_date <= ${lit(to)} AND (posted_date IS NULL OR posted_date > ${lit(to)}) THEN cost - CASE WHEN clawback_date <= ${lit(to)} THEN clawback ELSE 0 END END), 0) AS pend,
      COALESCE(SUM(CASE WHEN posted_date BETWEEN ${lit(from)} AND ${lit(to)} THEN cost - CASE WHEN clawback_date <= ${lit(to)} THEN clawback ELSE 0 END END), 0) AS post,
      COALESCE(SUM(CASE WHEN clawback_date BETWEEN ${lit(from)} AND ${lit(to)} THEN clawback END), 0) AS claw
    FROM (${rowsSql})`)[0] ?? {};
  const series = run(`WITH RECURSIVE days(d) AS (SELECT ${lit(from)} UNION ALL SELECT date(d, '+1 day') FROM days WHERE d < ${lit(to)}),
      pick AS (SELECT d FROM days WHERE ${grain === 'day' ? '1' : `strftime('%w', d) = '0' OR d = ${lit(to)}`})
    SELECT pick.d AS at,
      COALESCE(SUM(CASE WHEN p.earned_date <= pick.d AND (p.posted_date IS NULL OR p.posted_date > pick.d) THEN p.cost - CASE WHEN p.clawback_date <= pick.d THEN p.clawback ELSE 0 END END), 0) AS pending,
      COALESCE(SUM(CASE WHEN p.posted_date BETWEEN ${lit(from)} AND pick.d THEN p.cost - CASE WHEN p.clawback_date <= pick.d THEN p.clawback ELSE 0 END END), 0) AS posted,
      COALESCE(SUM(CASE WHEN p.clawback_date BETWEEN ${lit(from)} AND pick.d THEN p.clawback END), 0) AS clawback
    FROM pick LEFT JOIN (${rowsSql}) p ON p.earned_date <= pick.d GROUP BY pick.d ORDER BY pick.d`).map((r) => ({ at: String(r.at), pending: Math.round(Number(r.pending)), posted: Math.round(Number(r.posted)), clawback: Math.round(Number(r.clawback)) }));
  return { qualifiers: Number(pt.q ?? 0), pending: Math.round(Number(pt.pend ?? 0)), beneficiaries: Number(pt.b ?? 0), posted: Math.round(Number(pt.post ?? 0)), clawback: Math.round(Number(pt.claw ?? 0)), series };
}

/** Days a journey or campaign sent a message carrying this offer or benefit (its step's `incentive`). */
export function commsFor(tenantId: string, incentiveId: string, from: string, to: string, run: Run): BenefitOverviewData['comms'] {
  const comms: BenefitOverviewData['comms'] = [];
  for (const c of listCampaigns(tenantId)) {
    const steps: string[] = [];
    try {
      const camp = loadStores(c.sessionId).campaign as { buckets?: { journey?: unknown[] }[]; everyoneElse?: { journey?: unknown[] } } | null;
      const walk = (list: unknown[] | undefined): void => {
        for (const s of (list ?? []) as Record<string, unknown>[]) {
          if (s.kind === 'send' && s.incentive === incentiveId && typeof s.id === 'string') steps.push(s.id);
          for (const k of ['yes', 'no', 'otherwise']) if (Array.isArray(s[k])) walk(s[k] as unknown[]);
          for (const k of ['paths', 'arms']) if (Array.isArray(s[k])) for (const q of s[k] as { steps?: unknown[] }[]) walk(q.steps);
        }
      };
      for (const b of camp?.buckets ?? []) walk(b.journey);
      walk(camp?.everyoneElse?.journey);
    } catch {
      /* an item that can't be read promoted nothing */
    }
    if (!steps.length) continue;
    for (const r of run(`SELECT sent_date AS at, COUNT(*) AS n FROM message_sends WHERE item_id = ${lit(c.sessionId)} AND step_id IN (${steps.map(lit).join(',')}) AND sent_date BETWEEN ${lit(from)} AND ${lit(to)} GROUP BY 1 ORDER BY 1`))
      comms.push({ at: String(r.at), sent: Number(r.n), by: c.name ?? 'A journey or campaign' });
  }
  return comms;
}
