// The Overview of a journey or campaign (Nimit, 2026-12-02): what opening an item shows first. A funnel from joined to
// converted, split by bucket; per-bucket numbers against the control group; weekly trends. Fixed code, the same for
// every item, no model call: instant, and every number exact.
//   - Submitted (live, ended or stopped): actuals from the bank's results tables (server/results/simulate.ts).
//   - A draft shows no stats at all (Nimit, 2026-12-02: "in draft mode we just show the configs"): the app opens it on
//     the canvas, and this returns mode 'none'.
import { loadStores, loadSubmission } from './campaignFiles';
import { resolveTenant } from './tenants';
import { ensureResults, resultsPath, resultsWindow } from './results/simulate';
import { incentivesFor } from './incentives';
import { existsSync } from 'node:fs';
import { runWithResults } from './warehouse';
import type { CampaignObject } from './agent/types';

export interface OverviewBucket {
  id: string;
  name: string;
  joined: number;
  converted: number;
  rate: number | null;
  /** The control group (held back, no messages), when there is one. */
  control?: { joined: number; converted: number; rate: number | null };
}
export interface Overview {
  mode: 'actual' | 'none';
  window?: { from: string; to: string };
  headline: { joined: number; heldBack: number; converted: number; rate: number | null; uplift: number | null; spend: number | null };
  /** Stages top to bottom; each total split by bucket id. */
  funnel: { name: string; total: number; byBucket: Record<string, number> }[];
  buckets: OverviewBucket[];
  /** Rows for the line charts: { week, <series>: number }. */
  /** Two line charts, each { title, unit, rows: { week, <series>: number } }. A journey: joiners a week and the rate of
   *  each week's joiners. A campaign (everyone joins on day one): how conversions build up, against the control group. */
  trends?: { title: string; unit: string; rows: Record<string, string | number>[] }[];
  note?: string;
  /**
   * The offers and benefits its messages carry (2026-12-03): per offer, given → earned and what it cost (pending,
   * posted, clawed back), against the item's budget. Zeros until it is live, so the tracking shows from the start.
   */
  incentives?: { budgetCap: number | null; rows: { id: string; label: string; kind: 'offer' | 'benefit'; given: number; earned: number; pending: number; posted: number; clawback: number }[] };
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((1000 * a) / b) / 10 : null);
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

function bucketNames(c: CampaignObject): Record<string, string> {
  const out: Record<string, string> = Object.fromEntries(c.buckets.map((b) => [b.id, b.name]));
  out.everyone_else = 'Everyone else';
  return out;
}

/** The Overview for one item: actuals when it has run, the designer's expectation when it hasn't. */
export function itemOverview(sessionId: string, tenantId: string): Overview {
  const base = itemOverviewCore(sessionId, tenantId);
  try {
    return { ...base, incentives: incentivesOf(sessionId, tenantId) };
  } catch {
    return base;
  }
}

/** The offers and benefits an item's messages carry, with what each has done and cost through this item. */
function incentivesOf(sessionId: string, tenantId: string): Overview['incentives'] {
  const { campaign } = loadStores(sessionId);
  const tenant = resolveTenant(tenantId);
  if (!campaign || !tenant) return undefined;
  const used = new Set<string>();
  const walk = (list: unknown[] | undefined): void => {
    for (const st of (list ?? []) as Record<string, unknown>[]) {
      if (st.kind === 'send' && typeof st.incentive === 'string') used.add(st.incentive);
      for (const k of ['yes', 'no', 'otherwise']) if (Array.isArray(st[k])) walk(st[k] as unknown[]);
      for (const k of ['paths', 'arms']) if (Array.isArray(st[k])) for (const x of st[k] as { steps?: unknown[] }[]) walk(x.steps);
    }
  };
  for (const b of campaign.buckets) walk(b.journey as unknown[]);
  walk((campaign.everyoneElse as { journey?: unknown[] } | undefined)?.journey);
  if (!used.size) return undefined;
  const menu = incentivesFor(tenant);
  const bank = tenant.warehouse?.bank;
  const file = bank && loadSubmission(sessionId) ? resultsPath(tenantId) : null;
  const ok = !!(bank && file && existsSync(file));
  const run = (sql: string) => (ok ? runWithResults(bank!, sql, file!).rows : []);
  const rows = [...used].map((id) => {
    const inc = menu.find((m) => m.id === id);
    const kind: 'offer' | 'benefit' = inc?.kind === 'cvp' ? 'benefit' : 'offer';
    const ev = run(`SELECT COUNT(DISTINCT CASE WHEN event = 'given' THEN customer_id END) AS g, COUNT(DISTINCT CASE WHEN event = 'earned' THEN customer_id END) AS e FROM offer_events WHERE offer_id = ${q(id)} AND via_item_id = ${q(sessionId)}`)[0] ?? {};
    const to = bank ? (resultsWindow(bank)?.to ?? '9999-12-31') : '9999-12-31';
    const py = run(`SELECT
        COALESCE(SUM(CASE WHEN posted_date IS NULL OR posted_date > ${q(to)} THEN cost - CASE WHEN clawback_date <= ${q(to)} THEN clawback ELSE 0 END END), 0) AS pend,
        COALESCE(SUM(CASE WHEN posted_date <= ${q(to)} THEN cost - CASE WHEN clawback_date <= ${q(to)} THEN clawback ELSE 0 END END), 0) AS post,
        COALESCE(SUM(CASE WHEN clawback_date <= ${q(to)} THEN clawback END), 0) AS claw
      FROM offer_payouts WHERE offer_id = ${q(id)} AND via_item_id = ${q(sessionId)}`)[0] ?? {};
    return { id, label: inc?.label ?? id, kind, given: Number(ev.g ?? 0), earned: Number(ev.e ?? 0), pending: Math.round(Number(py.pend ?? 0)), posted: Math.round(Number(py.post ?? 0)), clawback: Math.round(Number(py.claw ?? 0)) };
  });
  return { budgetCap: typeof campaign.budgetCap === 'number' ? campaign.budgetCap : null, rows };
}

function itemOverviewCore(sessionId: string, tenantId: string): Overview {
  const { campaign } = loadStores(sessionId);
  const empty: Overview = { mode: 'none', headline: { joined: 0, heldBack: 0, converted: 0, rate: null, uplift: null, spend: null }, funnel: [], buckets: [] };
  if (!campaign) return empty;
  const tenant = resolveTenant(tenantId);
  const bank = tenant?.warehouse?.bank;
  // Only a submitted item has results. A draft never touches the results file (rebuilding it after any live change can
  // take a minute), so it opens at once on its expected funnel.
  const file = bank && loadSubmission(sessionId) ? ensureResults(tenantId) : null;
  if (bank && file) {
    const has = runWithResults(bank, `SELECT COUNT(*) AS n FROM journey_entries WHERE item_id = ${q(sessionId)}`, file).rows[0];
    if (Number(has?.n) > 0) return actual(sessionId, campaign, bank, file);
  }
  return { ...empty, note: 'Results start once it is live.' };
}

function actual(id: string, c: CampaignObject, bank: string, file: string): Overview {
  const names = bucketNames(c);
  const run = (sql: string) => runWithResults(bank, sql, file).rows;
  const item = q(id);
  const entries = run(`SELECT bucket_id AS b, arm, COUNT(DISTINCT customer_id) AS n FROM journey_entries WHERE item_id = ${item} GROUP BY 1, 2`);
  const sends = run(
    `SELECT bucket_id AS b, COUNT(DISTINCT CASE WHEN delivered = 1 THEN customer_id END) AS reached, COUNT(DISTINCT CASE WHEN opened = 1 THEN customer_id END) AS opened, COUNT(DISTINCT CASE WHEN clicked = 1 THEN customer_id END) AS clicked FROM message_sends WHERE item_id = ${item} GROUP BY 1`,
  );
  const convs = run(`SELECT bucket_id AS b, arm, COUNT(DISTINCT customer_id) AS n FROM conversions WHERE item_id = ${item} GROUP BY 1, 2`);
  const spend = Number(run(`SELECT COALESCE(SUM(cost), 0) AS s FROM offer_events WHERE via_item_id = ${item}`)[0]?.s ?? 0);
  const ids = [...new Set(entries.map((r) => String(r.b)))].sort((a, b) => (c.buckets.findIndex((x) => x.id === a) + 1 || 99) - (c.buckets.findIndex((x) => x.id === b) + 1 || 99));
  const get = (rows: Record<string, unknown>[], b: string, arm: string | null, col = 'n') => Number(rows.find((r) => String(r.b) === b && (arm === null || r.arm === arm))?.[col] ?? 0);

  const buckets: OverviewBucket[] = ids.map((b) => {
    const joined = get(entries, b, 'treatment');
    const converted = get(convs, b, 'treatment');
    const cj = get(entries, b, 'control');
    const cc = get(convs, b, 'control');
    return { id: b, name: names[b] ?? b, joined, converted, rate: pct(converted, joined), ...(cj ? { control: { joined: cj, converted: cc, rate: pct(cc, cj) } } : {}) };
  });
  // The funnel follows the people who were messaged (the control group gets none; it is in the table).
  const stage = (name: string, f: (b: string) => number) => {
    const byBucket = Object.fromEntries(ids.map((b) => [b, f(b)]));
    return { name, total: Object.values(byBucket).reduce((s, n) => s + n, 0), byBucket };
  };
  const funnel = [
    stage('Joined', (b) => get(entries, b, 'treatment')),
    stage('Reached', (b) => get(sends, b, null, 'reached')),
    stage('Opened', (b) => get(sends, b, null, 'opened')),
    stage('Clicked', (b) => get(sends, b, null, 'clicked')),
    stage('Converted', (b) => get(convs, b, 'treatment')),
  ];
  const joined = buckets.reduce((s, x) => s + x.joined, 0);
  const converted = buckets.reduce((s, x) => s + x.converted, 0);
  const cj = buckets.reduce((s, x) => s + (x.control?.joined ?? 0), 0);
  const cc = buckets.reduce((s, x) => s + (x.control?.converted ?? 0), 0);
  const rate = pct(converted, joined);
  const crate = pct(cc, cj);

  // Weekly: joiners by bucket (the largest four; the rest as "Other"), and the conversion rate of each week's joiners.
  const week = `date(entered_date, 'weekday 1', '-7 days')`;
  const wk = run(`SELECT ${week} AS w, bucket_id AS b, COUNT(DISTINCT customer_id) AS n FROM journey_entries WHERE item_id = ${item} AND arm = 'treatment' GROUP BY 1, 2 ORDER BY 1`);
  const top = [...buckets].sort((a, b) => b.joined - a.joined).slice(0, 4).map((x) => x.id);
  const weeks = [...new Set(wk.map((r) => String(r.w)))].sort();
  const joiners = weeks.map((w) => {
    const row: Record<string, string | number> = { week: w };
    for (const r of wk.filter((x) => String(x.w) === w)) {
      const key = top.includes(String(r.b)) ? names[String(r.b)] ?? String(r.b) : 'Other';
      row[key] = Number(row[key] ?? 0) + Number(r.n);
    }
    return row;
  });
  const cohorts = run(
    `SELECT ${week} AS w, e.arm AS arm, COUNT(DISTINCT e.customer_id) AS joined, COUNT(DISTINCT cv.customer_id) AS conv FROM journey_entries e LEFT JOIN conversions cv ON cv.item_id = e.item_id AND cv.customer_id = e.customer_id AND cv.bucket_id = e.bucket_id WHERE e.item_id = ${item} GROUP BY 1, 2 ORDER BY 1`,
  );
  const rateRows = weeks.map((w) => {
    const t = cohorts.find((r) => String(r.w) === w && r.arm === 'treatment');
    const k = cohorts.find((r) => String(r.w) === w && r.arm === 'control');
    return { week: w, Messaged: pct(Number(t?.conv ?? 0), Number(t?.joined ?? 0)) ?? 0, ...(cj ? { 'Control group': pct(Number(k?.conv ?? 0), Number(k?.joined ?? 0)) ?? 0 } : {}) };
  });

  const isJourney = c.kind === 'flow' || (!c.kind && c.membership?.type === 'open');
  let trends: Overview['trends'];
  if (isJourney) {
    trends = [
      { title: 'Joiners a week, by group', unit: 'customers', rows: joiners },
      { title: "Conversion rate of each week's joiners", unit: '%', rows: rateRows },
    ];
  } else {
    // Cumulative: by the end of each week, the share converted so far (messaged vs control), and conversions a week.
    const cw = run(`SELECT date(converted_date, 'weekday 1', '-7 days') AS w, arm, COUNT(DISTINCT customer_id) AS n FROM conversions WHERE item_id = ${item} GROUP BY 1, 2 ORDER BY 1`);
    const cweeks = [...new Set(cw.map((r) => String(r.w)))].sort();
    let t = 0;
    let k = 0;
    const cum = cweeks.map((w) => {
      t += Number(cw.find((r) => String(r.w) === w && r.arm === 'treatment')?.n ?? 0);
      k += Number(cw.find((r) => String(r.w) === w && r.arm === 'control')?.n ?? 0);
      return { week: w, Messaged: pct(t, joined) ?? 0, ...(cj ? { 'Control group': pct(k, cj) ?? 0 } : {}) };
    });
    const perWeek = cweeks.map((w) => ({ week: w, Converted: Number(cw.find((r) => String(r.w) === w && r.arm === 'treatment')?.n ?? 0) }));
    trends = [
      { title: 'Converted so far, against the control group', unit: '%', rows: cum },
      { title: 'Conversions a week', unit: 'customers', rows: perWeek },
    ];
  }

  return {
    mode: 'actual',
    window: resultsWindow(bank) ?? undefined,
    headline: { joined: joined + cj, heldBack: cj, converted, rate, uplift: rate != null && crate != null && cj ? Math.round((rate - crate) * 10) / 10 : null, spend },
    funnel,
    buckets,
    trends,
  };
}
