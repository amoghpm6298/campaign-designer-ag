// The Overview of an offer or a benefit (Nimit, 2026-12-02: "same for offers and benefits"). The same shapes as a
// journey's: headline numbers, a funnel split by group, a by-group table, trends. Fixed code from the results tables
// (server/results/simulate.ts), no model call.
//   - Offer: given → opted in (opt-in offers) → earned, split by the journey or campaign that gave it (offer_events).
//   - Benefit: holders of the cards it is on → earned in the latest month, split by card (benefit_earnings).
import { incentivesFor } from './incentives';
import { listCampaigns } from './campaignFiles';
import { logosFor, shortLogoName } from './logos';
import { resolveTenant } from './tenants';
import { ensureResults, resultsWindow } from './results/simulate';
import { runWithResults } from './warehouse';
import { benefitOverview, type BenefitOverviewData } from './benefitOverview';
import { giversOf, offerOverview, type OfferOverviewData } from './offerOverview';
import { earnedOnItsOwn, measurableOnPurchases } from './benefitData';

export interface IncentiveOverview {
  mode: 'actual' | 'none';
  kind: 'offer' | 'benefit';
  window?: { from: string; to: string };
  tiles: { label: string; value: number | null; unit: 'count' | '%' | '₹' }[];
  funnel: { name: string; total: number; byBucket: Record<string, number> }[];
  groups: { id: string; name: string; cells: (number | null)[] }[];
  groupHead: string[];
  /** Units of each column of `groups` (after the name), for formatting. */
  groupUnits: ('count' | '%' | '₹')[];
  trends?: { title: string; unit: string; rows: Record<string, string | number>[] }[];
  note?: string;
  /** A benefit's Spend impact, Engagement and Cost & payouts (server/benefitOverview.ts); the funnel and groups above are its Split by product. */
  benefit?: BenefitOverviewData | null;
  /** An offer's sections (server/offerOverview.ts), drawn even before anyone is given it. */
  offer?: OfferOverviewData | null;
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const pct = (a: number, b: number) => (b > 0 ? Math.round((1000 * a) / b) / 10 : null);

export function incentiveOverview(id: string, tenantId: string, opts: { period?: string; grain?: string; product?: string } = {}): IncentiveOverview {
  const tenant = resolveTenant(tenantId);
  const inc = tenant ? incentivesFor(tenant).find((i) => i.id === id) : undefined;
  const kind: 'offer' | 'benefit' = inc?.kind === 'cvp' ? 'benefit' : 'offer';
  const none = (note: string): IncentiveOverview => ({ mode: 'none', kind, tiles: [], funnel: [], groups: [], groupHead: [], groupUnits: [], note });
  if (!tenant || !inc) return none('Not found.');
  const bank = tenant.warehouse?.bank;
  if (!bank) return none('Results need the bank\'s data, which this bank has not connected.');
  if (inc.status !== 'live') return none(kind === 'offer' ? 'Results start once it is live and a journey or campaign gives it.' : 'Results start once it is live.');
  const file = ensureResults(tenantId);
  if (!file) return none('No results yet.');
  const run = (sql: string) => runWithResults(bank, sql, file).rows;
  const window = resultsWindow(bank) ?? undefined;
  const week = (col: string) => `date(${col}, 'weekday 1', '-7 days')`;

  if (kind === 'offer') {
    // An offer earned on its own by everyone eligible: the benefit's sections, on its own earnings. Journeys and
    // campaigns only boost it, so its split shows each one's boost: customers it messaged, and how many of them earned
    // the offer after (2026-12-03).
    if (earnedOnItsOwn(inc) && measurableOnPurchases(inc)) {
      const benefit = benefitOverview(tenant, inc, file, opts, 'offer_payouts');
      const names = Object.fromEntries(listCampaigns(tenantId).map((c) => [c.sessionId, c.name]));
      const boost = run(`WITH g AS (SELECT via_item_id AS v, customer_id AS id, MIN(event_date) AS gd FROM offer_events WHERE offer_id = ${q(id)} AND event = 'given' GROUP BY 1, 2)
        SELECT g.v AS v, COUNT(DISTINCT g.id) AS given, COUNT(DISTINCT p.customer_id) AS earned, COALESCE(SUM(p.cost - p.clawback), 0) AS cost
        FROM g LEFT JOIN offer_payouts p ON p.offer_id = ${q(id)} AND p.customer_id = g.id AND p.earned_date >= g.gd GROUP BY 1`);
      // Every journey and campaign that uses it, live or not (a draft at zero), then any that messaged and no longer do.
      const users = giversOf(tenantId, id);
      const ids = [...new Set([...users.map((u) => u.id), ...boost.map((r) => String(r.v))])];
      const label = (v: string) => {
        const u = users.find((x) => x.id === v);
        return u ? `${u.name} (${u.kind}, ${u.state})` : (names[v] ?? 'A journey or campaign no longer here');
      };
      const cell = (v: string, col: string) => Number(boost.find((r) => String(r.v) === v)?.[col] ?? 0);
      return {
        mode: 'actual',
        kind,
        window: resultsWindow(bank) ?? undefined,
        tiles: [],
        funnel: [
          { name: 'Messaged about it', total: ids.reduce((t, v) => t + cell(v, 'given'), 0), byBucket: Object.fromEntries(ids.map((v) => [v, cell(v, 'given')])) },
          { name: 'Earned it after', total: ids.reduce((t, v) => t + cell(v, 'earned'), 0), byBucket: Object.fromEntries(ids.map((v) => [v, cell(v, 'earned')])) },
        ],
        groups: ids.map((v) => ({ id: v, name: label(v), cells: [cell(v, 'given'), cell(v, 'earned'), pct(cell(v, 'earned'), cell(v, 'given')), Math.round(cell(v, 'cost'))] })),
        groupHead: ['Journey or campaign', 'Messaged', 'Earned after', 'Take-up', 'Cost'],
        groupUnits: ['count', 'count', '%', '₹'],
        benefit,
      };
    }
    const rows = run(`SELECT via_item_id AS g, event, COUNT(DISTINCT customer_id) AS n, COALESCE(SUM(cost), 0) AS cost FROM offer_events WHERE offer_id = ${q(id)} GROUP BY 1, 2`);
    const offer = offerOverview(tenant, inc, file, { period: opts.period, grain: opts.grain, via: opts.product });
    if (!rows.length) return { ...none('Results start once a journey or campaign gives it.'), offer };
    const names = Object.fromEntries(listCampaigns(tenantId).map((c) => [c.sessionId, c.name]));
    const ids = [...new Set(rows.map((r) => String(r.g)))];
    const n = (g: string, ev: string) => Number(rows.find((r) => String(r.g) === g && r.event === ev)?.n ?? 0);
    const costOf = (g: string) => rows.filter((r) => String(r.g) === g).reduce((s, r) => s + Number(r.cost), 0);
    const optIn = rows.some((r) => r.event === 'opted_in');
    const stage = (name: string, ev: string) => {
      const byBucket = Object.fromEntries(ids.map((g) => [g, n(g, ev)]));
      return { name, total: Object.values(byBucket).reduce((s, x) => s + x, 0), byBucket };
    };
    const funnel = [stage('Given', 'given'), ...(optIn ? [stage('Opted in', 'opted_in')] : []), stage('Earned', 'earned')];
    const given = funnel[0].total;
    const earned = funnel[funnel.length - 1].total;
    const cost = ids.reduce((s, g) => s + costOf(g), 0);
    const wk = run(`SELECT ${week('event_date')} AS w, event, COUNT(*) AS n, COALESCE(SUM(cost), 0) AS cost FROM offer_events WHERE offer_id = ${q(id)} GROUP BY 1, 2 ORDER BY 1`);
    const weeks = [...new Set(wk.map((r) => String(r.w)))].sort();
    const at = (w: string, ev: string, col = 'n') => Number(wk.find((r) => String(r.w) === w && r.event === ev)?.[col] ?? 0);
    return {
      mode: 'actual',
      kind,
      window,
      tiles: [
        { label: 'given', value: given, unit: 'count' },
        ...(optIn ? [{ label: 'opted in', value: funnel[1].total, unit: 'count' as const }] : []),
        { label: 'earned', value: earned, unit: 'count' },
        { label: 'take-up', value: pct(earned, given), unit: '%' },
        { label: 'cost', value: cost, unit: '₹' },
        { label: 'per earner', value: earned ? Math.round(cost / earned) : null, unit: '₹' },
      ],
      funnel,
      groups: ids.map((g) => ({ id: g, name: names[g] ?? 'A journey or campaign no longer here', cells: [n(g, 'given'), n(g, 'earned'), pct(n(g, 'earned'), n(g, 'given')), Math.round(costOf(g))] })),
      offer,
      groupHead: ['Given by', 'Given', 'Earned', 'Take-up', 'Cost'],
      groupUnits: ['count', 'count', '%', '₹'],
      trends: [
        { title: 'Given and earned a week', unit: 'customers', rows: weeks.map((w) => ({ week: w, Given: at(w, 'given'), Earned: at(w, 'earned') })) },
        { title: 'Cost a week', unit: '₹', rows: weeks.map((w) => ({ week: w, Cost: Math.round(wk.filter((r) => String(r.w) === w).reduce((s, r) => s + Number(r.cost), 0)) })) },
      ],
    };
  }

  // A benefit: per card, holders and the customers who earned it in the latest month; monthly trends.
  const rows = run(`SELECT logo_id AS g, month, COUNT(DISTINCT customer_id) AS n, COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(reward), 0) AS reward FROM benefit_earnings WHERE benefit_id = ${q(id)} GROUP BY 1, 2 ORDER BY 2`);
  // No one has earned it yet: its sections still draw (empty charts show the tracking is in place).
  if (!rows.length) return { ...none('No one has earned it yet in the results window.'), benefit: benefitOverview(tenant, inc, file, opts) };
  // Whole months only: the data's last month is cut short (it ends on the data's last day), so it would read as a
  // collapse in cost. It is left out of the numbers and the trends.
  const lastDay = window?.to ?? '';
  const partial = lastDay && Number(lastDay.slice(8, 10)) < 28 ? lastDay.slice(0, 7) : null;
  // The same at the start: a window that begins mid-month has a short first month.
  const firstDay = window?.from ?? '';
  const partialStart = firstDay && Number(firstDay.slice(8, 10)) > 1 ? firstDay.slice(0, 7) : null;
  const months = [...new Set(rows.map((r) => String(r.month)))].filter((m) => m !== partial && m !== partialStart).sort();
  if (!months.length) return { ...none('No whole month of results yet.'), benefit: benefitOverview(tenant, inc, file, opts) };
  const latest = months[months.length - 1];
  const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const logos = logosFor(tenant);
  const ids = [...new Set(rows.map((r) => String(r.g)))].sort((a, b) => logos.findIndex((l) => l.logo_id === a) - logos.findIndex((l) => l.logo_id === b));
  const name = (g: string) => shortLogoName(logos.find((l) => l.logo_id === g)?.name ?? g);
  const holders = (g: string) => Number(logos.find((l) => l.logo_id === g)?.cards ?? 0);
  const cell = (g: string, m: string, col: string) => Number(rows.find((r) => String(r.g) === g && String(r.month) === m)?.[col] ?? 0);
  const funnel = [
    { name: 'Hold the card', total: ids.reduce((s, g) => s + holders(g), 0), byBucket: Object.fromEntries(ids.map((g) => [g, holders(g)])) },
    { name: `Earned in ${monthName(latest).split(' ')[0]}`, total: ids.reduce((s, g) => s + cell(g, latest, 'n'), 0), byBucket: Object.fromEntries(ids.map((g) => [g, cell(g, latest, 'n')])) },
  ];
  const costLatest = ids.reduce((s, g) => s + cell(g, latest, 'cost'), 0);
  const rewardLatest = ids.reduce((s, g) => s + cell(g, latest, 'reward'), 0);
  const earners = funnel[1].total;
  const last3 = months.slice(-3);
  const avg3 = last3.reduce((s, m) => s + ids.reduce((t, g) => t + cell(g, m, 'cost'), 0), 0) / Math.max(1, last3.length);
  return {
    mode: 'actual',
    kind,
    window,
    tiles: [
      { label: `earned it in ${monthName(latest)}`, value: earners, unit: 'count' },
      { label: `cost in ${monthName(latest)}`, value: Math.round(costLatest), unit: '₹' },
      { label: 'average reward', value: earners ? Math.round(rewardLatest / earners) : null, unit: '₹' },
      { label: `cost a month, last ${last3.length}`, value: Math.round(avg3), unit: '₹' },
    ],
    funnel,
    groups: ids.map((g) => ({ id: g, name: name(g), cells: [holders(g), cell(g, latest, 'n'), pct(cell(g, latest, 'n'), holders(g)), Math.round(cell(g, latest, 'cost'))] })),
    groupHead: ['Product', 'Holders', `Earned (${monthName(latest).split(' ')[0]})`, 'Share', 'Cost'],
    groupUnits: ['count', 'count', '%', '₹'],
    benefit: benefitOverview(tenant, inc, file, opts),
    trends: [
      { title: 'Customers earning it a month', unit: 'customers', rows: months.map((m) => ({ week: `${m}-01`, ...Object.fromEntries(ids.slice(0, 5).map((g) => [name(g), cell(g, m, 'n')])) })) },
      { title: 'Cost a month', unit: '₹', rows: months.map((m) => ({ week: `${m}-01`, Cost: Math.round(ids.reduce((s, g) => s + cell(g, m, 'cost'), 0)) })) },
    ],
  };
}
