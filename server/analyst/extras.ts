// The tab agents' extra tools (Nimit, 2026-12-02: build every extra on the scope page). Each is worked out in code,
// read-only, so the agent quotes figures rather than computing them.
import { DatabaseSync } from 'node:sqlite';
import { resolveTenant, type TenantConfig } from '../tenants';
import { warehousePath, runWithResults } from '../warehouse';
import { ensureResults, resultsWindow, categoryOf, WINDOW_DAYS } from '../results/simulate';
import { incentivesFor, kindOfIncentive, qualifyingShare, type Incentive, lineOfIncentive } from '../incentives';
import { signalsFor } from '../signals';
import { productEligibility, productsFor } from '../products';
import { isCompiling } from '../productEligibility';
import { linkProblem, listLinks } from '../links';
import { listCampaigns, loadStores } from '../campaignFiles';
import { campaignCost } from '../costModel';
import { walkSteps } from '../agent/stepIds';
import { knowledgeFor } from '../knowledgeOverrides';
import { logosFor, shortLogoName } from '../logos';

const r1 = (n: number) => Math.round(n * 10) / 10;
const pct = (a: number, b: number) => (b ? r1((100 * a) / b) : null);

/**
 * What a share-of-spend benefit costs a month, by card, on the last 12 weeks of real spend, now and with a change
 * (a new rate, monthly cap, spend category or cards). Threshold benefits (a fee waiver, a milestone) are refused:
 * their cost turns on who crosses the line, which the dashboard data already shows.
 */
export function estimateChange(tenantId: string, benefitId: string, change: { ratePct?: number; cap?: number; category?: string | null; cards?: string[] }) {
  const t = resolveTenant(tenantId);
  const bank = t?.warehouse?.bank;
  if (!t || !bank) return { error: "This bank's data isn't connected." };
  const b = incentivesFor(t).find((i) => i.id === benefitId && kindOfIncentive(i) === 'cvp');
  if (!b) return { error: `No benefit "${benefitId}". Use list_items.` };
  if (b.costType !== 'pctOfSpend') return { error: `"${b.label}" is paid when spend crosses a line, not as a share of spend, so a rate change doesn't apply. Its cost by card and month is in the data already.` };
  const win = resultsWindow(bank)!;
  const db = new DatabaseSync(warehousePath(bank), { readOnly: true });
  const logos = logosFor(t);
  const name = (id: string) => shortLogoName(logos.find((l) => l.logo_id === id)?.name ?? id);
  // A debit card benefit earns on debit card purchases (shop and online, from the savings account); UPI and ATM are not
  // card spend (2026-12-02). A credit card benefit earns on card transactions, as before.
  const debit = lineOfIncentive(b) === 'debit_card';
  const run = (rate: number, cap: number, cat: string | null, cards: string[] | null) => {
    const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
    const spend = debit
      ? `SELECT t.customer_id, dc.product_id AS logo, substr(t.txn_date, 1, 7) AS month, SUM(t.amount) AS s
           FROM account_txns t JOIN debit_cards dc ON dc.debit_card_id = t.debit_card_id
           WHERE t.channel IN ('POS', 'ECOM') AND t.direction = 'debit' AND t.txn_date BETWEEN ? AND ?${cat ? ` AND t.category = ${lit(cat)}` : ''}${cards?.length ? ` AND dc.product_id IN (${cards.map(lit).join(',')})` : ''}
           GROUP BY 1, 2, 3`
      : `SELECT t.customer_id, c.logo_id AS logo, substr(t.transaction_date, 1, 7) AS month, SUM(t.amount) AS s
           FROM transactions t JOIN cards c ON c.card_id = t.card_id
           WHERE t.transaction_date BETWEEN ? AND ?${cat ? ` AND t.category = ${lit(cat)}` : ''}${cards?.length ? ` AND c.logo_id IN (${cards.map(lit).join(',')})` : ''}
           GROUP BY 1, 2, 3`;
    const rows = db
      .prepare(`SELECT logo, month, COUNT(*) AS earners, SUM(MIN(s * ? / 100.0, ?)) AS cost FROM (${spend}) GROUP BY 1, 2`)
      .all(rate, cap, win.from, win.to) as { logo: string; month: string; earners: number; cost: number }[];
    const byCard = new Map<string, number>();
    for (const r of rows) byCard.set(r.logo, (byCard.get(r.logo) ?? 0) + Number(r.cost));
    // A month is the 12-week total scaled to 30.4 days: the window starts and ends mid-month, so averaging calendar
    // months would count two part-months as whole ones and understate the monthly cost.
    const n = WINDOW_DAYS / 30.4375;
    return { perMonth: Math.round([...byCard.values()].reduce((a, v) => a + v, 0) / n), byCard: Object.fromEntries([...byCard].map(([k, v]) => [name(k), Math.round(v / n)])) };
  };
  try {
    const curCards = b.scope && 'logos' in b.scope ? b.scope.logos : null;
    const cur = { rate: b.cost.ratePct ?? 0, cap: b.cost.capPerCustomer ?? b.maxCostPerCustomer, cat: categoryOf(b), cards: curCards };
    const next = { rate: change.ratePct ?? cur.rate, cap: change.cap ?? cur.cap, cat: change.category === undefined ? cur.cat : change.category, cards: change.cards?.length ? change.cards : cur.cards };
    const now = run(cur.rate, cur.cap, cur.cat, cur.cards);
    const after = run(next.rate, next.cap, next.cat, next.cards);
    return {
      benefit: b.label,
      period: `a month (30 days), from the 12 weeks ${win.from} to ${win.to}`,
      now: { ratePct: cur.rate, monthlyCapPerCustomer: cur.cap, category: cur.cat ?? 'all spend', cards: cur.cards?.map(name) ?? (debit ? 'all debit cards' : 'all cards'), ...now },
      withChange: { ratePct: next.rate, monthlyCapPerCustomer: next.cap, category: next.cat ?? 'all spend', cards: next.cards?.map(name) ?? (debit ? 'all debit cards' : 'all cards'), ...after },
      differencePerMonth: after.perMonth - now.perMonth,
      note: 'On past spend, assuming customers spend the same after the change (a richer benefit usually lifts spend, so the real cost can be higher).',
    };
  } finally {
    db.close();
  }
}

/** For a segment (SQL selecting customer_id): each live offer with how many of it qualify, its cost, and its past take-up. */
export function suggestFor(tenantId: string, segmentSql: string) {
  const t = resolveTenant(tenantId);
  const bank = t?.warehouse?.bank;
  if (!t || !bank) return { error: "This bank's data isn't connected." };
  const signals = signalsFor(t);
  const results = ensureResults(tenantId);
  const takeUp = new Map<string, { given: number; earned: number; cost: number }>();
  try {
    for (const r of runWithResults(bank, `SELECT offer_id, SUM(event = 'given') AS given, SUM(event = 'earned') AS earned, SUM(COALESCE(cost, 0)) AS cost FROM offer_events GROUP BY 1`, results).rows)
      takeUp.set(String(r.offer_id), { given: Number(r.given), earned: Number(r.earned), cost: Number(r.cost) });
  } catch {
    /* no results yet */
  }
  const offers = incentivesFor(t).filter((i) => kindOfIncentive(i) === 'offer' && i.status === 'live');
  const rows = offers.map((i: Incentive) => {
    const q = qualifyingShare(bank, signals, segmentSql, i, i.scope);
    const tu = takeUp.get(i.id);
    return {
      offer: i.label,
      id: i.id,
      ...('error' in q ? { error: q.error } : { segmentSize: q.size, qualify: q.qualify, qualifyPct: pct(q.qualify, q.size), checkedByTheEngine: q.checkedBy }),
      mostPerCustomer: i.maxCostPerCustomer,
      pastTakeUpPct: tu?.given ? pct(tu.earned, tu.given) : null,
      pastCostPerEarner: tu?.earned ? Math.round(tu.cost / tu.earned) : null,
    };
  });
  return { offers: rows, note: 'qualify = in the segment and meeting the offer’s rules; take-up is from the last 12 weeks, where a live flow gave it.' };
}

/** Planned (the designer's estimates) against actual (results), per message and per bucket, as rates. */
export function compareToPlan(tenantId: string, itemId: string) {
  const t = resolveTenant(tenantId);
  const bank = t?.warehouse?.bank;
  if (!t || !bank) return { error: "This bank's data isn't connected." };
  const { campaign, context } = loadStores(itemId);
  if (!campaign) return { error: 'That item has no design.' };
  const cost = campaignCost(campaign, context, t);
  const results = ensureResults(tenantId);
  const q = (sql: string) => {
    try {
      return runWithResults(bank, sql, results).rows;
    } catch {
      return [];
    }
  };
  const id = itemId.replace(/'/g, "''");
  const sends = new Map(q(`SELECT step_id, COUNT(*) AS sent, SUM(delivered) AS delivered, SUM(opened) AS opened, SUM(opened IS NULL) AS sms FROM message_sends WHERE item_id = '${id}' GROUP BY 1`).map((r) => [String(r.step_id), r]));
  const buckets = new Map(
    q(`SELECT e.bucket_id, SUM(e.arm = 'treatment') AS entered, (SELECT COUNT(*) FROM conversions c WHERE c.item_id = e.item_id AND c.bucket_id = e.bucket_id AND c.arm = 'treatment') AS converted FROM journey_entries e WHERE e.item_id = '${id}' GROUP BY 1`).map((r) => [String(r.bucket_id), r]),
  );
  if (!sends.size) return { error: 'No results for this one yet: only live flows and campaigns have results.' };
  const messages = cost.messages.map((m) => {
    const a = sends.get(m.stepId);
    const sms = a && Number(a.sms) > 0;
    return {
      bucket: campaign.buckets.find((b) => b.id === m.bucketId)?.name ?? m.bucketId,
      message: m.name,
      plannedOpenRatePct: m.delivered && m.opened != null && !sms ? pct(m.opened, m.delivered) : null,
      actualOpenRatePct: a && !sms ? pct(Number(a.opened), Number(a.delivered)) : null,
      plannedDeliveryPct: m.arrivingCount && m.delivered != null ? pct(m.delivered, m.arrivingCount) : null,
      actualDeliveryPct: a ? pct(Number(a.delivered), Number(a.sent)) : null,
      sent: a ? Number(a.sent) : 0,
    };
  });
  const perBucket = campaign.buckets.map((b) => {
    const planned = cost.messages.filter((m) => m.bucketId === b.id);
    const first = planned[0]?.arrivingCount ?? null;
    const conv = planned.reduce((s, m) => s + (m.converted ?? 0), 0);
    const a = buckets.get(b.id);
    return { bucket: b.name, plannedConversionPct: first ? pct(conv, first) : null, actualConversionPct: a ? pct(Number(a.converted), Number(a.entered)) : null };
  });
  return { item: campaign.name, messages, buckets: perBucket, note: 'Rates, so a sampled audience compares fairly. SMS has no opens.' };
}

/** Campaigns that have run, with uplift against control and whether it is clear (a two-proportion z-test). */
export function suggestConvert(tenantId: string) {
  const t = resolveTenant(tenantId);
  const bank = t?.warehouse?.bank;
  if (!t || !bank) return { error: "This bank's data isn't connected." };
  const results = ensureResults(tenantId);
  const campaigns = listCampaigns(tenantId).filter((c) => c.kind === 'campaign' && c.state !== 'draft');
  const out = campaigns.map((c) => {
    let rows: Record<string, unknown>[] = [];
    try {
      rows = runWithResults(bank, `SELECT e.arm, COUNT(*) AS n, (SELECT COUNT(*) FROM conversions x WHERE x.item_id = e.item_id AND x.arm = e.arm) AS conv FROM journey_entries e WHERE e.item_id = '${c.sessionId.replace(/'/g, "''")}' GROUP BY 1`, results).rows;
    } catch {
      /* no results */
    }
    const arm = (k: string) => rows.find((r) => r.arm === k);
    const tr = arm('treatment');
    const co = arm('control');
    if (!tr || !co) return { campaign: c.name, id: c.sessionId, verdict: 'No results yet.' };
    const n1 = Number(tr.n), x1 = Number(tr.conv), n2 = Number(co.n), x2 = Number(co.conv);
    const p1 = x1 / n1, p2 = x2 / n2, p = (x1 + x2) / (n1 + n2);
    const z = (p1 - p2) / Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2) || 1);
    const clear = z > 1.96 && p1 > p2;
    return {
      campaign: c.name,
      id: c.sessionId,
      alreadyAFlow: !!c.convertedTo?.length,
      gotMessagesPct: r1(100 * p1),
      controlPct: r1(100 * p2),
      upliftPoints: r1(100 * (p1 - p2)),
      clearlyAhead: clear,
      verdict: c.convertedTo?.length ? 'Already a flow.' : clear ? 'Clearly beats its control group: a good flow. Convert it with the ⋯ menu on the campaign.' : 'Not clearly ahead of its control group yet.',
    };
  });
  return { campaigns: out, note: 'Clearly ahead = the gap is too big to be chance (95% confidence).' };
}

/**
 * How many customers an offering's eligibility picks, out of all the bank's customers: from the SQL generated from its
 * English (server/productEligibility.ts), checked when it was saved. Says so when it isn't generated yet or failed.
 */
export function sizeEligibility(tenantId: string, productId: string) {
  const t = resolveTenant(tenantId);
  if (!t) return { error: 'Unknown bank.' };
  const p = productsFor(t).find((x) => x.product_id === productId);
  if (!p) return { error: `No offering "${productId}".` };
  const c = productEligibility(t, p);
  if (!c) return { eligibility: p.eligibility_text, status: isCompiling(t.tenantId, p.product_id) ? 'Being checked on the data now; ask again in a minute.' : 'Not checked on the data yet.' };
  if (c.error || c.count == null) return { eligibility: p.eligibility_text, error: c.error ?? 'Not checked.' };
  return { eligibility: p.eligibility_text, customers: c.total, qualify: c.count, qualifyPct: pct(c.count, c.total ?? 0), ...(c.notChecked?.length ? { notCheckedOnData: c.notChecked } : {}), sql: c.sql };
}

/** Links that would block a send: used where they can't be (no short link for SMS, retired, wrong channel). */
export function checkLinks(tenant: TenantConfig) {
  const links = listLinks(tenant.tenantId);
  const problems: { link: string; problem: string; where: string }[] = [];
  for (const c of listCampaigns(tenant.tenantId)) {
    const camp = loadStores(c.sessionId).campaign;
    for (const j of [...(camp?.buckets ?? []).map((b) => b.journey), camp?.everyoneElse?.journey])
      walkSteps(j as never, (st) => {
        if (st.kind !== 'send' || typeof st.link !== 'string') return;
        const ch = (st.channelPreference as string[] | undefined)?.[0];
        const p = linkProblem(links, st.link, ch);
        if (p) problems.push({ link: st.link, problem: p, where: `${c.kind === 'flow' ? 'Flow' : 'Campaign'} "${c.name}" (${c.state}), message "${String(st.label ?? st.name ?? '')}"` });
      });
  }
  for (const p of productsFor(tenant)) {
    const l = links.find((x) => x.ref === p.link);
    if (p.status !== 'retired' && (!l || l.status === 'retired')) problems.push({ link: p.link, problem: !l ? 'the link does not exist' : 'the link was retired', where: `Offering "${p.product_name}"` });
  }
  const noShort = links.filter((l) => l.status === 'active' && !l.shortUrl).map((l) => l.label);
  return { problems, linksWithoutShortLink: noShort, note: 'A link needs a short link (from the bank’s whitelisted shortener) to be used in SMS.' };
}

/** The Knowledge Base grouped by topic, for the agent to judge which entries contradict each other. */
export function knowledgeByTopic(tenantId: string) {
  const kb = knowledgeFor(tenantId);
  const groups: Record<string, { id: string; label: string; value: string; changedByTeam: boolean }[]> = {};
  for (const e of kb.entries) (groups[e.category] ??= []).push({ id: e.id, label: e.label, value: e.value.slice(0, 400), changedByTeam: e.source === 'your team' });
  return { groups, note: 'Read each group: two entries conflict when they say different things about the same rule (two quiet-hours windows, two caps on messages).' };
}
