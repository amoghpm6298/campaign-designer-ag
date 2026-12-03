// An offer's Overview (Nimit, 2026-12-03, phase 2 of the benefit Overview; the team's "Campaign – Milestone" screen):
// Spend impact → Engagement → Cost & payouts → Budget → Split by journey or campaign. Like a benefit's, fixed queries
// and no model call, but counted from the customers a journey or campaign GAVE the offer (offer_events), from the day
// they got it, not from every holder. With nobody given it yet, every section is still drawn, empty, saying when it
// starts.
import { withCohorts } from './cohorts';
import { existsSync, readFileSync } from 'node:fs';
import { diskCached } from './diskCache';
import { benefitShape, earnedOnItsOwn, onDebit, purchasesSql } from './benefitData';
import { BANDS, commsFor, payoutSummary, type BenefitOverviewData, type Grain, type Period } from './benefitOverview';
import { listCampaigns, loadStores } from './campaignFiles';
import type { Incentive } from './incentives';
import { categoryOf, resultsWindow } from './results/simulate';
import type { TenantConfig } from './tenants';
import { runWithResults } from './warehouse';

export interface OfferOverviewData extends Omit<BenefitOverviewData, 'products' | 'engagement'> {
  base: 'given';
  /** The journeys and campaigns that give it (any state), for the filter, the budget and the empty state. */
  givers: { id: string; name: string; kind: string; state: string }[];
  /** Nobody has been given it yet: what has to happen first. */
  waiting: string | null;
  engagement: {
    given: number;
    optedIn: number | null;
    started: number;
    achieved: number | null;
    nearMiss: number | null;
    months: { month: string; partial: boolean; values: Record<string, number> }[];
  };
  budget: { id: string; name: string; state: string; cap: number | null; usedByThisOffer: number; usedByAllOffers: number }[];
}

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const LIFT_DAYS = 28;
const STATE_WORD: Record<string, string> = { draft: 'draft', scheduled: 'scheduled', active: 'live', ended: 'ended', stopped: 'stopped' };

/** Which journeys and campaigns give this offer (a send step carrying it), in any state. */
export function giversOf(tenantId: string, offerId: string): OfferOverviewData['givers'] {
  const out: OfferOverviewData['givers'] = [];
  for (const c of listCampaigns(tenantId)) {
    let uses = false;
    try {
      const camp = loadStores(c.sessionId).campaign as { buckets?: { journey?: unknown[] }[]; everyoneElse?: { journey?: unknown[] } } | null;
      const walk = (list: unknown[] | undefined): void => {
        for (const s of (list ?? []) as Record<string, unknown>[]) {
          if (s.kind === 'send' && s.incentive === offerId) uses = true;
          for (const k of ['yes', 'no', 'otherwise']) if (Array.isArray(s[k])) walk(s[k] as unknown[]);
          for (const k of ['paths', 'arms']) if (Array.isArray(s[k])) for (const q of s[k] as { steps?: unknown[] }[]) walk(q.steps);
        }
      };
      for (const b of camp?.buckets ?? []) walk(b.journey);
      walk(camp?.everyoneElse?.journey);
    } catch {
      /* unreadable: not counted */
    }
    if (uses) out.push({ id: c.sessionId, name: c.name ?? 'A journey or campaign', kind: c.kind === 'flow' ? 'journey' : 'campaign', state: STATE_WORD[c.state] ?? c.state });
  }
  return out;
}

export function offerOverview(tenant: TenantConfig, i0: Incentive, resultsFile: string | null, opts: { period?: string; grain?: string; via?: string } = {}): OfferOverviewData | null {
  const i = withCohorts(tenant.tenantId, i0); // its cohorts narrow who may earn it
  const bank = tenant.warehouse?.bank;
  const win = bank ? resultsWindow(bank) : null;
  if (!bank || !win) return null;
  const period: Period = opts.period === '30' || opts.period === '90' ? opts.period : 'all';
  const grain: Grain = opts.grain === 'day' ? 'day' : 'week';
  const via = opts.via && /^[a-z0-9_-]{1,60}$/i.test(opts.via) ? opts.via : null;
  let rk = 'none';
  try {
    rk = resultsFile && existsSync(`${resultsFile}.json`) ? String((JSON.parse(readFileSync(`${resultsFile}.json`, 'utf8')) as { key?: string }).key ?? '').slice(0, 10) : 'none';
  } catch {
    /* uncached key */
  }
  // The givers change with the journeys and campaigns, not with the results: read fresh, outside the cache.
  const givers = giversOf(tenant.tenantId, i.id);
  const data = diskCached(bank, `oo:${i.id}:${period}:${grain}:${via ?? 'all'}:${rk}`, () => compute(tenant, i, resultsFile, bank, win, period, grain, via));
  const live = givers.filter((g) => g.state === 'live' || g.state === 'ended' || g.state === 'stopped');
  const waiting =
    data.engagement.given > 0
      ? null
      : earnedOnItsOwn(i)
        ? 'It is open to everyone eligible on its own dates. Results for this kind of offer (savings and account events) show once that data is connected.'
      : givers.length
        ? live.length
          ? `Nobody has been given it yet in this period: ${live.map((g) => g.name).join(', ')} hasn't reached anyone with it.`
          : givers.length === 1
            ? `Starts when ${givers[0].name} (${givers[0].kind}, now ${givers[0].state}) goes live.`
            : `Starts when one of its ${givers.length} journeys and campaigns goes live (all ${[...new Set(givers.map((g) => g.state))].join(' or ')} now).`
        : 'Starts once a journey or campaign gives it. None does yet.';
  // Budget: the cap of each journey or campaign that gives it, against what its offers have cost.
  const budget = givers.map((g) => {
    let cap: number | null = null;
    try {
      const c = loadStores(g.id).campaign as { budgetCap?: number | null } | null;
      cap = typeof c?.budgetCap === 'number' ? c.budgetCap : null;
    } catch {
      cap = null;
    }
    const used = data.usedByItem[g.id] ?? { thisOffer: 0, allOffers: 0 };
    return { id: g.id, name: g.name, state: g.state, cap, usedByThisOffer: used.thisOffer, usedByAllOffers: used.allOffers };
  });
  const { usedByItem: _drop, ...rest } = data;
  void _drop;
  return { ...rest, givers, waiting, budget };
}

type Computed = Omit<OfferOverviewData, 'givers' | 'waiting' | 'budget'> & { usedByItem: Record<string, { thisOffer: number; allOffers: number }> };

function compute(tenant: TenantConfig, i: Incentive, file: string | null, bank: string, win: { from: string; to: string }, period: Period, grain: Grain, via: string | null): Computed {
  const shape = benefitShape(i);
  const cat = categoryOf(i);
  const to = win.to;
  const from = period === 'all' ? win.from : [addDays(to, -(Number(period) - 1)), win.from].sort()[1];
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  const min = i.trigger?.minAmount ?? 0;
  const within = Math.max(i.trigger?.withinDays ?? 30, 1);
  const cycleDays = shape === 'milestone' || shape === 'threshold' ? within : null;
  const empty: Computed = {
    base: 'given',
    shape,
    allPurchases: !cat,
    category: cat,
    earnsOn: cat ? `spend on ${cat.replace(/_/g, ' ')}` : 'every purchase',
    noun: 'offer',
    threshold: min,
    cycleDays,
    period,
    grain,
    from,
    to,
    spend: { total: 0, txns: 0, eligible: 0, eligibleTxns: 0, days, series: [], lift: null },
    engagement: { given: 0, optedIn: null, started: 0, achieved: null, nearMiss: null, months: [] },
    payouts: { postingOff: (i.spec as { posting?: { enabled?: boolean } } | undefined)?.posting?.enabled === false, qualifiers: 0, pending: 0, beneficiaries: 0, posted: 0, clawback: 0, series: [] },
    comms: [],
    usedByItem: {},
  };
  if (!file) return empty;
  const run = (sql: string) => runWithResults(bank, sql, file).rows;
  const one = (sql: string) => run(sql)[0] ?? {};
  const byVia = via ? ` AND via_item_id = ${lit(via)}` : '';
  // Each customer given it (first time), with the day: the base for every number here.
  const G = `SELECT customer_id AS id, MIN(event_date) AS gd FROM offer_events WHERE offer_id = ${lit(i.id)} AND event = 'given'${byVia} GROUP BY customer_id`;
  const given = Number(one(`SELECT COUNT(*) AS n FROM (${G}) WHERE gd <= ${lit(to)}`).n ?? 0);
  if (!given) return { ...empty, comms: commsFor(tenant.tenantId, i.id, from, to, run) };
  const optIn = i.startsOn === 'opt_in';
  const optedIn = optIn ? Number(one(`SELECT COUNT(DISTINCT customer_id) AS n FROM offer_events WHERE offer_id = ${lit(i.id)} AND event = 'opted_in'${byVia} AND event_date <= ${lit(to)}`).n ?? 0) : null;
  const bucket = grain === 'day' ? 'p.d' : `date(p.d, '-6 days', 'weekday 1')`;
  // Purchases of those given it, on the offer's cards, from the day they got it (spend before it is the "before").
  const P = (a: string, b: string) => `SELECT p.*, g.gd FROM (${purchasesSql(i, cat, a, b)}) p JOIN (${G}) g ON g.id = p.id`;

  // ---- Spend impact: spend after being given it, in the period
  const tot = one(`SELECT COUNT(*) AS n, COALESCE(SUM(amt), 0) AS s, COALESCE(SUM(eligible), 0) AS en, COALESCE(SUM(CASE WHEN eligible = 1 THEN amt ELSE 0 END), 0) AS es FROM (${P(from, to)}) WHERE d >= gd`);
  const series = run(`SELECT ${bucket} AS at, SUM(p.amt) AS total, SUM(CASE WHEN p.eligible = 1 THEN p.amt ELSE 0 END) AS eligible FROM (${P(from, to)}) p WHERE p.d >= p.gd GROUP BY 1 ORDER BY 1`).map((r) => ({ at: String(r.at), total: Math.round(Number(r.total)), eligible: Math.round(Number(r.eligible)) }));
  // Before vs after being given it: spend a week in the 4 weeks before and after, for those with 4 weeks each side.
  const firstDay = String(one(onDebit(i) ? `SELECT MIN(txn_date) AS d FROM account_txns WHERE debit_card_id IS NOT NULL` : `SELECT MIN(transaction_date) AS d FROM transactions`).d ?? from);
  const lo = [addDays(firstDay, LIFT_DAYS), from].sort()[1];
  const hi = addDays(to, -LIFT_DAYS);
  let lift: OfferOverviewData['spend']['lift'] = null;
  if (lo <= hi) {
    const r = one(`SELECT COUNT(DISTINCT CASE WHEN gd BETWEEN ${lit(lo)} AND ${lit(hi)} THEN id END) AS n,
        COALESCE(SUM(CASE WHEN gd BETWEEN ${lit(lo)} AND ${lit(hi)} AND d >= date(gd, '-${LIFT_DAYS} days') AND d < gd THEN amt END), 0) AS b,
        COALESCE(SUM(CASE WHEN gd BETWEEN ${lit(lo)} AND ${lit(hi)} AND d > gd AND d <= date(gd, '+${LIFT_DAYS} days') THEN amt END), 0) AS a
      FROM (${P(addDays(lo, -LIFT_DAYS), to)})`);
    const n = Number(r.n);
    if (n > 0) lift = { measured: n, joined: given, before: Math.round(Number(r.b) / n / 4), after: Math.round(Number(r.a) / n / 4) };
  }

  // ---- Engagement: given → (opted in) → started → earned; a milestone offer by progress toward its target
  const started = Number(one(`SELECT COUNT(DISTINCT id) AS n FROM (${P(from, to)}) WHERE eligible = 1 AND d >= gd`).n ?? 0);
  const payRows = `SELECT * FROM offer_payouts WHERE offer_id = ${lit(i.id)}${byVia}`;
  const earnedBy = (d: string) => Number(one(`SELECT COUNT(DISTINCT customer_id) AS n FROM (${payRows}) WHERE earned_date <= ${lit(d)}`).n ?? 0);
  const monthsIn = [...new Set(Array.from({ length: days }, (_, k) => addDays(from, k).slice(0, 7)))];
  const months: OfferOverviewData['engagement']['months'] = [];
  for (const m of monthsIn) {
    const end = [monthEnd(m), to].sort()[0];
    const base = Number(one(`SELECT COUNT(*) AS n FROM (${G}) WHERE gd <= ${lit(end)}`).n ?? 0);
    if (!base) continue;
    const partial = end !== monthEnd(m) || (m === from.slice(0, 7) && from.slice(8) !== '01');
    if (shape === 'milestone' || shape === 'threshold') {
      // Progress at the month's end: eligible spend from the day given, within its window, against the target.
      const rows = run(`SELECT CASE WHEN s >= ${min} THEN 'Achieved' WHEN s >= ${0.9 * min} THEN '90–99%' WHEN s >= ${0.5 * min} THEN '50–89%' ELSE '1–49%' END AS band, COUNT(*) AS n
        FROM (SELECT id, SUM(amt) AS s FROM (${P(addDays(from, -within), end)}) WHERE eligible = 1 AND d >= gd AND d <= date(gd, '+${within} days') AND gd <= ${lit(end)} GROUP BY id) GROUP BY 1`);
      const values: Record<string, number> = Object.fromEntries(BANDS.map((b) => [b, 0]));
      for (const r of rows) values[String(r.band)] = Number(r.n);
      values['Not started'] = Math.max(0, base - rows.reduce((s, r) => s + Number(r.n), 0));
      months.push({ month: m, partial, values });
    } else {
      const st = Number(one(`SELECT COUNT(DISTINCT id) AS n FROM (${P(addDays(from, -within), end)}) WHERE eligible = 1 AND d >= gd AND gd <= ${lit(end)}`).n ?? 0);
      const ea = earnedBy(end);
      months.push({ month: m, partial, values: { Earned: ea, 'Started, not earned': Math.max(0, st - ea), 'Not started': Math.max(0, base - Math.max(st, ea)) } });
    }
  }
  const last = months[months.length - 1]?.values;
  const achieved = shape === 'milestone' || shape === 'threshold' ? (last?.Achieved ?? 0) : earnedBy(to);
  const nearMiss = shape === 'milestone' || shape === 'threshold' ? (last?.['90–99%'] ?? 0) : null;

  // ---- Cost & payouts, and what each giver's offers have cost (for the budget)
  const pay = payoutSummary(run, payRows, from, to, grain);
  const usedByItem: Computed['usedByItem'] = {};
  for (const r of run(`SELECT via_item_id AS v, SUM(CASE WHEN offer_id = ${lit(i.id)} THEN cost - clawback ELSE 0 END) AS mine, SUM(cost - clawback) AS alls FROM offer_payouts GROUP BY 1`))
    usedByItem[String(r.v)] = { thisOffer: Math.round(Number(r.mine)), allOffers: Math.round(Number(r.alls)) };

  return {
    ...empty,
    spend: { total: Math.round(Number(tot.s)), txns: Number(tot.n), eligible: Math.round(Number(tot.es)), eligibleTxns: Number(tot.en), days, series, lift },
    engagement: { given, optedIn, started, achieved, nearMiss, months },
    payouts: { postingOff: empty.payouts.postingOff, ...pay },
    comms: commsFor(tenant.tenantId, i.id, from, to, run),
    usedByItem,
  };
}
