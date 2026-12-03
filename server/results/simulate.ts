// Results for the tab agents to analyse: how each live flow, campaign, offer and benefit did.
//
// Nothing executes yet, so there is no engine to read results from. Until there is, results are made here from
// the bank's real data and each item's own setup, over the 12 weeks that end on the data's last day:
// - flows and campaigns: each bucket's real customers (its sizing query, or the scoped cards' holders), each
//   message sent, delivered, opened and clicked at the designer's own funnel estimates, a control group (the
//   bucket's holdout) converting at a lower rate, so uplift is in the data;
// - offers: given on the messages that attach them, opted into (opt-in offers) and earned by those who converted;
// - benefits: earned on the real transactions of every holder of the scoped cards, at the benefit's rate and cap.
// Every random draw is seeded by the item and the customer, so the same item always gives the same results.
//
// One file per bank (data/results/<tenantId>.db), rebuilt only when the live items change. The warehouse is
// never written: tab agents' queries attach this file read-only (warehouse.ts runWithResults).
import { withCohorts } from '../cohorts';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCampaigns, loadStores } from '../campaignFiles';
import { incentivesFor, kindOfIncentive, type Incentive } from '../incentives';
import { holdersSql, type Scope } from '../logos';
import { resolveTenant } from '../tenants';
import { warehouseAvailable, warehousePath, warehouseSchema } from '../warehouse';
import { bucketContext } from '../../src/designer/v2/contextView';
import { resolveAnalyticsSql } from '../analytics';
import { benefitShape, cycleStart, earnedOnItsOwn, measurableOnPurchases, postingDate, purchasesSql, refundOf, takesBack } from '../benefitData';

const here = dirname(fileURLToPath(import.meta.url));
export const WINDOW_DAYS = 84;
const AUDIENCE_CAP = 4000;
const LIVE_STATES = new Set(['active', 'ended', 'stopped']);

export function resultsDir(): string {
  return process.env.RESULTS_DIR || resolve(here, '../../data/results');
}
export const resultsPath = (tenantId: string) => join(resultsDir(), `${tenantId}.db`);

/** A number in [0, 1) from a key: the same key always gives the same number. */
export function draw(...key: (string | number)[]): number {
  const h = createHash('sha1').update(key.join('|')).digest();
  return h.readUInt32BE(0) / 2 ** 32;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The results window: 12 weeks ending on the bank data's last day. */
export function resultsWindow(bank: string): { from: string; to: string } | null {
  const to = warehouseSchema(bank).dataAsOf;
  return to ? { from: addDays(to, -(WINDOW_DAYS - 1)), to } : null;
}

/** What each results table holds, for the agent's schema. */
export const RESULTS_TABLES: Record<string, string> = {
  items: 'every live flow, campaign, offer and benefit that has results: item_id, kind (flow | campaign | offer | benefit), name, status',
  message_sends: 'one row per message sent by a flow or campaign: item_id, bucket_id, step_id, message (its name), channel, link (the ref of the page it sends customers to, from Links), customer_id, sent_date, delivered (0/1), opened (0/1, NULL for SMS: no read receipts), clicked (0/1). Control-group customers get no messages.',
  conversions: "one row per customer who reached the flow's or campaign's goal: item_id, bucket_id, customer_id, converted_date, value (₹ spent on converting), arm (treatment | control). Treatment = got messages; control = the bucket's holdout.",
  journey_entries: 'one row per customer who entered a flow or campaign: item_id, bucket_id, customer_id, entered_date, arm (treatment | control). The denominator for conversion rates.',
  offer_events: "offers given, opted into and earned: offer_id, via_item_id (the flow or campaign that gave it), customer_id, event (given | opted_in | earned), event_date, reward (₹ to the customer, earned rows only), cost (₹ to the bank, earned rows only)",
  offer_payouts: "each reward an offer earned, one row per earning: offer_id, via_item_id (the journey or campaign that gave it; NULL for an offer earned on its own by everyone eligible, which journeys and campaigns only boost), customer_id, logo_id (the card it was earned on; NULL when given by a journey or campaign), earned_date, posted_date (from the offer's posting rule; NULL = never), reward, cost (₹ to the bank), clawback (₹ taken back on a refunded purchase), clawback_date. Pending, posted and clawed back read as for benefit_payouts.",
  benefit_payouts: "each reward a benefit earned, one row per earning: benefit_id, customer_id, logo_id (the card or account product), earned_date, posted_date (when it is credited, from the benefit's posting rule; NULL = never: a display-only benefit), reward (₹ to the customer), cost (₹ to the bank), clawback (₹ taken back on refunded purchases), clawback_date. On a day D: pending = cost − clawback (if clawed by D) of rows earned by D and not posted by D; posted = the same of rows posted by D; earned to D = pending + posted + clawed back.",
  benefit_earnings: "what each benefit paid out, per customer, per card logo, per month: benefit_id, customer_id, logo_id (the card it was earned on: split by card with this, never by joining cards, which counts a customer with two cards twice), month (YYYY-MM), eligible_spend (₹ on the benefit's spend), reward (₹), cost (₹ to the bank)",
};

interface Step {
  kind?: string;
  id?: string;
  label?: string;
  name?: string;
  durationHours?: number;
  channelPreference?: string[];
  incentive?: string;
  link?: string;
  funnel?: { opens?: { rate?: number }; converts?: { rate?: number } };
  paths?: { steps?: Step[] }[];
  arms?: { steps?: Step[] }[];
  yes?: Step[];
  no?: Step[];
}

/**
 * The messages one customer gets along a journey, each with the day it goes out (days after entry). At a fork the
 * customer takes one path: `pick(n)` chooses which of n (by default the first, as most customers would).
 */
export function sendsAlong(journey: Step[] | null | undefined, pick: (n: number, at: string) => number = () => 0): { step: Step; day: number }[] {
  const out: { step: Step; day: number }[] = [];
  let hours = 0;
  const walk = (steps: Step[] | null | undefined) => {
    for (const s of steps ?? []) {
      if (s.kind === 'send') out.push({ step: s, day: Math.floor(hours / 24) });
      else if (s.kind === 'wait') hours += Number(s.durationHours) || 24;
      const forks = (s.paths ?? s.arms)?.map((x) => x.steps ?? []) ?? (s.yes || s.no ? [s.yes ?? [], s.no ?? []] : null);
      if (forks?.length) {
        walk(forks[Math.min(forks.length - 1, Math.max(0, pick(forks.length, s.id ?? '')))]);
        return;
      }
    }
  };
  walk(journey);
  return out;
}

/** The transaction category a benefit or offer earns on, from its trigger (null: all spend). */
export function categoryOf(i: Pick<Incentive, 'trigger' | 'label'>): string | null {
  const text = `${i.trigger?.category ?? ''} ${i.label}`.toLowerCase();
  for (const [c, words] of Object.entries({ dining: ['dining', 'restaurant', 'food'], travel: ['travel', 'flight', 'hotel'], fuel: ['fuel'], grocery: ['grocery', 'groceries'], online_shopping: ['online', 'e-commerce', 'ecommerce'], electronics: ['electronics'], utilities: ['utilit', 'bill'] })) {
    if (words.some((w) => text.includes(w))) return c;
  }
  return null;
}

/** What one earned offer costs the bank on a spend of `value`. */
export function earnedCost(i: Incentive, value: number, cardFee?: number): number {
  const c = i.cost ?? {};
  // A fee waiver costs the customer's own card's annual fee (from the card catalogue), when it is known.
  if (i.costType === 'cardFee' && cardFee != null) return Math.round(cardFee);
  let v = 0;
  if (i.costType === 'flat') v = c.perRedemption ?? i.maxCostPerCustomer;
  else if (i.costType === 'pctOfSpend') v = (value * (c.ratePct ?? 1)) / 100;
  else if (i.costType === 'interest') v = (value * (c.interestDiscountPctPa ?? 3)) / 100 / 4;
  else v = i.maxCostPerCustomer;
  return Math.round(Math.min(v, c.capPerCustomer ?? i.maxCostPerCustomer ?? v));
}

interface Fingerprint {
  key: string;
}

function liveItems(tenantId: string) {
  const t = resolveTenant(tenantId);
  const flows = listCampaigns(tenantId).filter((c) => LIVE_STATES.has(c.state));
  const incentives = t ? incentivesFor(t).filter((i) => i.status === 'live') : [];
  return { flows, incentives };
}

function fingerprint(tenantId: string, bank: string): string {
  const { flows, incentives } = liveItems(tenantId);
  return createHash('sha1')
    // An offer's cohorts count too: an approved new version of a cohort changes who earns it.
    .update(JSON.stringify([11, bank, warehouseSchema(bank).dataAsOf, flows.map((f) => [f.sessionId, f.updatedAt, f.state]), incentives.map((i) => { const c = withCohorts(tenantId, i).cohortRules; return [i.id, i.updatedAt ?? i.approvedAt ?? '', i.kind ?? '', ...(c ? [c] : [])]; })]))
    .digest('hex');
}

/**
 * The results file for a bank, built or rebuilt if the live items changed. Null when the bank has no data.
 * Cheap when nothing changed: one fingerprint check.
 */
export function ensureResults(tenantId: string): string | null {
  const t = resolveTenant(tenantId);
  const bank = t?.warehouse?.bank;
  if (!bank || !warehouseAvailable(bank)) return null;
  const path = resultsPath(tenantId);
  const metaPath = `${path}.json`;
  const key = fingerprint(tenantId, bank);
  if (existsSync(path) && existsSync(metaPath)) {
    try {
      if ((JSON.parse(readFileSync(metaPath, 'utf8')) as Fingerprint).key === key) return path;
    } catch {
      /* rebuild */
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  build(tenantId, bank, tmp);
  renameSync(tmp, path);
  writeFileSync(metaPath, JSON.stringify({ key, builtAt: new Date().toISOString() }));
  return path;
}

/**
 * For an item started by an event: each customer who had it in the window (matching its filters), with the day of
 * their first one. Null for an audience entry, or a warehouse with no events table.
 */
function eventJoins(db: DatabaseSync, entry: unknown, win: { from: string; to: string }): Map<string, string> | null {
  const e = entry as { kind?: string; eventType?: string; where?: { attribute: string; operator: string; value: unknown }[] } | null;
  if (e?.kind !== 'event' || !e.eventType) return null;
  const q = (v: unknown) => `'${String(v).replace(/'/g, "''")}'`;
  const conds = (e.where ?? []).map((w) => {
    const col = `json_extract(attributes, ${q(`$."${w.attribute.replace(/"/g, '')}"`)})`;
    if (w.operator === 'at least') return `${col} >= ${Number(w.value) || 0}`;
    if (w.operator === 'at most') return `${col} <= ${Number(w.value) || 0}`;
    // yes/no attributes are JSON true/false in the events table (json_extract gives 1/0).
    if (w.value === 'yes' || w.value === 'no') return `${col} ${w.operator === 'is not' ? '<>' : '='} ${w.value === 'yes' ? 1 : 0}`;
    const vals = (Array.isArray(w.value) ? w.value : [w.value]).map(q).join(', ');
    return w.operator === 'is not' ? `COALESCE(${col}, '') NOT IN (${vals})` : `${col} IN (${vals})`;
  });
  try {
    const rows = db
      .prepare(`SELECT customer_id AS id, MIN(occurred_at) AS d FROM wh.events WHERE event = ? AND occurred_at BETWEEN ? AND ?${conds.map((c) => ` AND ${c}`).join('')} GROUP BY customer_id`)
      .all(e.eventType, win.from, win.to) as { id: string; d: string }[];
    return new Map(rows.map((r) => [String(r.id), String(r.d).slice(0, 10)]));
  } catch {
    return null;
  }
}

function build(tenantId: string, bank: string, file: string): void {
  const win = resultsWindow(bank)!;
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE items (item_id TEXT PRIMARY KEY, kind TEXT, name TEXT, status TEXT);
    CREATE TABLE journey_entries (item_id TEXT, bucket_id TEXT, customer_id TEXT, entered_date TEXT, arm TEXT);
    CREATE TABLE message_sends (item_id TEXT, bucket_id TEXT, step_id TEXT, message TEXT, channel TEXT, link TEXT, customer_id TEXT, sent_date TEXT, delivered INTEGER, opened INTEGER, clicked INTEGER);
    CREATE TABLE conversions (item_id TEXT, bucket_id TEXT, customer_id TEXT, converted_date TEXT, value REAL, arm TEXT);
    CREATE TABLE offer_events (offer_id TEXT, via_item_id TEXT, customer_id TEXT, event TEXT, event_date TEXT, reward REAL, cost REAL);
    CREATE TABLE benefit_earnings (benefit_id TEXT, customer_id TEXT, logo_id TEXT, month TEXT, eligible_spend REAL, reward REAL, cost REAL);
    CREATE TABLE offer_payouts (offer_id TEXT, via_item_id TEXT, customer_id TEXT, logo_id TEXT, earned_date TEXT, posted_date TEXT, reward REAL, cost REAL, clawback REAL, clawback_date TEXT);
    CREATE TABLE benefit_payouts (benefit_id TEXT, customer_id TEXT, logo_id TEXT, earned_date TEXT, posted_date TEXT, reward REAL, cost REAL, clawback REAL, clawback_date TEXT);
  `);
  db.prepare('ATTACH DATABASE ? AS wh').run(warehousePath(bank));
  const { flows, incentives } = liveItems(tenantId);
  const byId = new Map(incentives.map((i) => [i.id, i]));
  // Each card's annual fee (the card catalogue), and each customer's dearest card: what a fee waiver costs.
  const feeOfLogo = new Map((db.prepare('SELECT logo_id, annual_fee FROM wh.logos').all() as { logo_id: string; annual_fee: number }[]).map((r) => [r.logo_id, Number(r.annual_fee) || 0]));
  let feeOfCustomer: Map<string, number> | null = null;
  const customerFee = (id: string) => {
    feeOfCustomer ??= new Map((db.prepare('SELECT cd.customer_id AS id, MAX(l.annual_fee) AS fee FROM wh.cards cd JOIN wh.logos l ON l.logo_id = cd.logo_id GROUP BY 1').all() as { id: unknown; fee: number }[]).map((r) => [String(r.id), Number(r.fee) || 0]));
    return feeOfCustomer.get(id) ?? 0;
  };
  const item = db.prepare('INSERT OR REPLACE INTO items VALUES (?, ?, ?, ?)');
  const entry = db.prepare('INSERT INTO journey_entries VALUES (?, ?, ?, ?, ?)');
  const send = db.prepare('INSERT INTO message_sends VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const conv = db.prepare('INSERT INTO conversions VALUES (?, ?, ?, ?, ?, ?)');
  const offer = db.prepare('INSERT INTO offer_events VALUES (?, ?, ?, ?, ?, ?, ?)');
  const offerPay = db.prepare('INSERT INTO offer_payouts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');

  for (const f of flows) {
    const { campaign, context } = loadStores(f.sessionId);
    if (!campaign) continue;
    item.run(f.sessionId, f.kind, f.name, f.state);
    const views = bucketContext((context?.entries ?? []) as Parameters<typeof bucketContext>[0]);
    const scope = (campaign.scope ?? null) as Scope | null;
    const taken = new Set<string>();
    // Started by an event (2026-12-02): only customers who had it in the window join, on the day it happened.
    const joinedOn = eventJoins(db, campaign.entry, win);
    for (const b of [...campaign.buckets].sort((x, y) => x.priority - y.priority)) {
      // Who: the bucket's own sizing query, else the scoped cards' holders (a sample).
      let ids: string[] = [];
      const sizing = views[b.id]?.sql;
      try {
        const sql = sizing ? resolveAnalyticsSql(sizing, scope) : holdersSql(scope);
        ids = (db.prepare(`SELECT DISTINCT customer_id AS id FROM (${sql.replace(/\bFROM\s+(customers|cards|transactions|emi_eligibility|logos)\b/gi, 'FROM wh.$1').replace(/\bJOIN\s+(customers|cards|transactions|emi_eligibility|logos)\b/gi, 'JOIN wh.$1')})`).all() as { id: unknown }[]).map((r) => String(r.id));
      } catch {
        ids = (db.prepare(`SELECT DISTINCT customer_id AS id FROM wh.cards${scope && 'logos' in scope ? ` WHERE logo_id IN (${scope.logos.map((l) => `'${l.replace(/'/g, "''")}'`).join(',')})` : ''}`).all() as { id: unknown }[]).map((r) => String(r.id));
      }
      ids = ids.filter((id) => !taken.has(id));
      if (joinedOn) ids = ids.filter((id) => joinedOn.has(id));
      if (!sizing) ids = ids.filter((id) => draw(f.sessionId, b.id, id, 'pick') < 0.15);
      ids = ids.sort((a, z) => draw(f.sessionId, a) - draw(f.sessionId, z)).slice(0, AUDIENCE_CAP);
      ids.forEach((id) => taken.add(id));
      // A journey has no control group (2026-12-02), unless it was made with one before that.
      const pct = Number((b as { holdoutPct?: number }).holdoutPct) || 0;
      const holdout = f.kind === 'flow' && !pct ? 0 : Math.min(0.5, Math.max(0.05, (pct || 10) / 100));
      const main = sendsAlong(b.journey as Step[]);
      for (const id of ids) {
        const sends = sendsAlong(b.journey as Step[], (n, at) => Math.floor(draw(f.sessionId, id, at, 'path') * n));
        const arm = draw(f.sessionId, b.id, id, 'arm') < holdout ? 'control' : 'treatment';
        // A flow takes people in all through the window; a campaign starts everyone on day one.
        const entered = joinedOn?.get(id) ?? (f.kind === 'flow' ? addDays(win.from, Math.floor(draw(f.sessionId, id, 'enter') * (WINDOW_DAYS - 14))) : win.from);
        entry.run(f.sessionId, b.id, id, entered, arm);
        let p = 0;
        let lastDay = 0;
        const given: { offer: Incentive; day: number; opened: boolean }[] = [];
        if (arm === 'treatment') {
          for (const { step, day } of sends) {
            const sentDate = addDays(entered, day);
            if (sentDate > win.to) break;
            const channel = step.channelPreference?.[0] ?? 'SMS';
            const sms = /sms/i.test(channel);
            const delivered = draw(f.sessionId, id, step.id ?? '', 'dl') < (sms ? 0.97 : 0.93);
            const openRate = step.funnel?.opens?.rate ?? 0.35;
            const opened = delivered && (sms || draw(f.sessionId, id, step.id ?? '', 'op') < openRate * (0.85 + 0.3 * draw(f.sessionId, step.id ?? '', 'noise')));
            // An SMS has no read receipt ("opened" is everyone it reached), so its clicks are a share of all who got it.
            const clicked = opened && draw(f.sessionId, id, step.id ?? '', 'ck') < (sms ? 0.08 : 0.3);
            send.run(f.sessionId, b.id, step.id ?? '', step.label ?? step.name ?? 'Message', channel, step.link ?? null, id, sentDate, delivered ? 1 : 0, sms ? null : opened ? 1 : 0, clicked ? 1 : 0);
            if (opened) p = 1 - (1 - p) * (1 - (step.funnel?.converts?.rate ?? 0.08));
            if (delivered && step.incentive && byId.has(step.incentive)) given.push({ offer: byId.get(step.incentive)!, day, opened });
            lastDay = day;
          }
        } else {
          p = 0.4 * main.reduce((acc, s) => 1 - (1 - acc) * (1 - (s.step.funnel?.converts?.rate ?? 0.08) * (s.step.funnel?.opens?.rate ?? 0.35)), 0);
        }
        const converts = draw(f.sessionId, id, 'conv') < p;
        const value = Math.round(500 + 14_500 * draw(f.sessionId, id, 'val') ** 2);
        const convDay = lastDay + 1 + Math.floor(draw(f.sessionId, id, 'cday') * 6);
        const convDate = addDays(entered, convDay);
        if (converts && convDate <= win.to) conv.run(f.sessionId, b.id, id, convDate, value, arm);
        for (const g of given) {
          const gDate = addDays(entered, g.day);
          offer.run(g.offer.id, f.sessionId, id, 'given', gDate, null, null);
          const optIn = g.offer.startsOn === 'opt_in';
          const joined = !optIn || (g.opened && draw(g.offer.id, id, 'optin') < 0.35);
          if (optIn && joined) offer.run(g.offer.id, f.sessionId, id, 'opted_in', addDays(gDate, Math.floor(draw(g.offer.id, id, 'od') * 3)), null, null);
          // An offer earned on its own (its own dates, everyone eligible) is earned on real purchases below: a
          // journey or campaign only boosts it, so its message is recorded (given) but the earning isn't made here.
          if (!earnedOnItsOwn(g.offer) && joined && converts && convDate <= win.to && value >= (g.offer.trigger?.minAmount ?? 0) && draw(g.offer.id, id, 'earn') < 0.8) {
            const cost = earnedCost(g.offer, value, g.offer.costType === 'cardFee' ? customerFee(id) : undefined);
            if (cost > 0) {
              offer.run(g.offer.id, f.sessionId, id, 'earned', convDate, cost, cost);
              // Its payout (2026-12-03, offer Overview): credited on the offer's posting rule; a refunded purchase takes
              // the reward back (the demo's seeded refunds, as for benefits).
              const refund = takesBack(g.offer) ? refundOf(`${g.offer.id}|${id}|${convDate}`, convDate, value, categoryOf(g.offer), win.to) : null;
              const claw = refund ? Math.min(cost, Math.round((cost * refund.amount) / Math.max(1, value))) : 0;
              offerPay.run(g.offer.id, f.sessionId, id, null, convDate, postingDate(g.offer, convDate), cost, cost, claw, claw > 0 ? refund!.day : null);
            }
          }
        }
      }
    }
  }

  // Offers are listed even when no live flow gives them, so "not used yet" shows in the data.
  for (const i of incentives) item.run(i.id, kindOfIncentive(i) === 'cvp' ? 'benefit' : 'offer', i.label, i.status);

  // Benefits: earned on every holder's real purchases (debit benefits on debit card purchases, since 2026-12-03: they
  // were read off credit card spend before), each earning with the day it was earned, the day it is credited (the
  // benefit's posting rule) and any clawback on refunded purchases (server/benefitData.ts). The monthly
  // benefit_earnings rows are the same earnings, summed by month.
  const payIns = db.prepare('INSERT INTO benefit_payouts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const earnIns = db.prepare('INSERT INTO benefit_earnings VALUES (?, ?, ?, ?, ?, ?, ?)');
  // Since 2026-12-03 offers earned on their own (startsOn fixed or unset) too, into offer_payouts with no giver.
  for (const i of incentives.filter((x) => (kindOfIncentive(x) === 'cvp' || earnedOnItsOwn(x)) && measurableOnPurchases(x))) {
    const shape = benefitShape(i);
    const isBenefit = kindOfIncentive(i) === 'cvp';
    const cat = categoryOf(i);
    // Read one customer and card at a time (ordered), never every purchase at once: holding them all pushed the
    // hosted server past its memory limit (pm2 restarts it at 1 GB) once offers were earned on their own too.
    type Row = { tid: unknown; id: unknown; logo: string; d: string; amt: number; cat: string | null };
    const stream = db.prepare(`SELECT * FROM (${purchasesSql(withCohorts(tenantId, i), cat, win.from, win.to, 'wh.')}) WHERE eligible = 1 ORDER BY id, logo, d`).iterate() as Iterable<Row>;
    const back = takesBack(i);
    const min = i.trigger?.minAmount ?? 0;
    const monthly = new Map<string, { id: string; logo: string; month: string; spend: number; reward: number; cost: number }>();
    const earn = (id: string, logo: string, earned: string, reward: number, cost: number, spend: number, claw: number, clawDay: string | null) => {
      if (isBenefit) payIns.run(i.id, id, logo, earned, postingDate(i, earned), reward, cost, claw, claw > 0 ? clawDay : null);
      else offerPay.run(i.id, null, id, logo, earned, postingDate(i, earned), reward, cost, claw, claw > 0 ? clawDay : null);
      const mk = `${id}|${logo}|${earned.slice(0, 7)}`;
      const m = monthly.get(mk) ?? { id, logo, month: earned.slice(0, 7), spend: 0, reward: 0, cost: 0 };
      m.spend += spend;
      m.reward += reward;
      m.cost += cost;
      monthly.set(mk, m);
    };
    const handle = (id: string, logo: string, list: Row[]) => {
      if (shape === 'transaction') {
        // Per purchase, capped by the month: one earning per customer and card a month, on its last eligible day. An
        // EMI offer earns on each qualifying conversion.
        const perTxn = String(i.trigger?.action ?? '') === 'emi_conversion';
        const byMonth = new Map<string, typeof list>();
        for (const r of list) {
          const k = perTxn ? String(r.tid) : r.d.slice(0, 7);
          (byMonth.get(k) ?? byMonth.set(k, []).get(k)!).push(r);
        }
        for (const ms of byMonth.values()) {
          const spend = ms.reduce((a, r) => a + Number(r.amt), 0);
          const reward = earnedCost(i, spend);
          if (reward <= 0 || spend < min) continue;
          const refunds = back ? ms.map((r) => refundOf(String(r.tid), r.d, Number(r.amt), r.cat, win.to)).filter((x): x is { day: string; amount: number } => !!x) : [];
          const refunded = refunds.reduce((a, x) => a + x.amount, 0);
          const claw = refunded ? Math.min(reward, Math.round((reward * refunded) / spend)) : 0;
          earn(id, logo, ms[ms.length - 1].d, reward, reward, Math.round(spend), claw, refunds.map((x) => x.day).sort().pop() ?? null);
        }
      } else {
        // Once a cycle (a milestone) or once in its window (a threshold): earned the day spend in the cycle crosses it.
        const len = shape === 'threshold' ? Math.max(i.trigger?.withinDays ?? 365, 1) : Math.max(i.trigger?.withinDays ?? 90, 1);
        const byCycle = new Map<string, typeof list>();
        for (const r of list) {
          const c = cycleStart(win.from, r.d, len);
          (byCycle.get(c) ?? byCycle.set(c, []).get(c)!).push(r);
        }
        for (const cl of byCycle.values()) {
          let cum = 0;
          const upTo: typeof list = [];
          let crossed: (typeof list)[number] | null = null;
          for (const r of cl) {
            cum += Number(r.amt);
            upTo.push(r);
            if (cum >= min) {
              crossed = r;
              break;
            }
          }
          if (!crossed) continue;
          // A waiver costs the card's own annual fee; a fee-less card costs nothing: no earning.
          const cost = earnedCost(i, cum, i.costType === 'cardFee' ? (feeOfLogo.get(logo) ?? 0) : undefined);
          if (cost <= 0) continue;
          // Taken back when refunds bring the spend that reached it back under the threshold.
          const refunds = back ? upTo.map((r) => refundOf(String(r.tid), r.d, Number(r.amt), r.cat, win.to)).filter((x): x is { day: string; amount: number } => !!x) : [];
          const under = cum - refunds.reduce((a, x) => a + x.amount, 0) < min;
          earn(id, logo, crossed.d, cost, cost, Math.round(cum), under ? cost : 0, under ? (refunds.map((x) => x.day).sort().pop() ?? null) : null);
        }
      }
    };
    let key = '';
    let buf: Row[] = [];
    for (const r of stream) {
      const k = `${String(r.id)}|${r.logo}`;
      if (k !== key && buf.length) handle(String(buf[0].id), buf[0].logo, buf);
      if (k !== key) {
        key = k;
        buf = [];
      }
      buf.push(r);
    }
    if (buf.length) handle(String(buf[0].id), buf[0].logo, buf);
    if (isBenefit) for (const m of monthly.values()) earnIns.run(i.id, m.id, m.logo, m.month, m.spend, m.reward, m.cost);
  }
  db.exec('COMMIT');
  db.exec('DETACH DATABASE wh');
  db.close();
}

/** The results tables with their columns and row counts, for the agent's schema. */
export function resultsSchema(path: string): { table: string; rows: number; columns: string[]; about: string }[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return Object.keys(RESULTS_TABLES).map((t) => ({
      table: t,
      rows: Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n),
      columns: (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name),
      about: RESULTS_TABLES[t],
    }));
  } finally {
    db.close();
  }
}
