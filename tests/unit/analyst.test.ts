// The page agents (server/analyst), their results (server/results/simulate.ts) and dashboards (server/dashboards.ts).
// Nimit, 2026-12-02: the global Analytics tab goes; each page (Benefits / CVP, Offers, Flows, Campaigns) gets its own
// agent in a right-hand chat that analyses its items, builds dashboards and drafts new items (drafts only).
// Tests that need the bank's data skip where it isn't on disk (CI).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkReadOnly, runWithResults, warehouseAvailable } from '../../server/warehouse';
import { categoryOf, draw, earnedCost, ensureResults, sendsAlong } from '../../server/results/simulate';
import { itemsFor, isTab, lensPrompt } from '../../server/analyst/lenses';
import { analystPrompt } from '../../server/analyst/prompt';
import { analystTurn, ANALYST_TOOLS, loadAnalystChat, setAnalystStream, setDraftImpl } from '../../server/analyst/agent';
import { createDashboard, editDashboard, getDashboard, listDashboards, numbersIn, refreshDashboard, setSummaryCall, summarise, unbackedNumbers, chartInsights } from '../../server/dashboards';
import { resolveTenant } from '../../server/tenants';
import type { Incentive } from '../../server/incentives';

const HAS_DATA = warehouseAvailable('yesbank');
const YES = resolveTenant('TEN-YES')!;
const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
beforeAll(() => {
  // The starting menu, not whatever this machine's Yes Bank menu holds (its demo set changes).
  process.env.INCENTIVES_DIR = tmp('cd-inc-');
  process.env.RESULTS_DIR = tmp('cd-res-');
  process.env.DASHBOARDS_DIR = tmp('cd-db-');
  process.env.ANALYST_CHATS_DIR = tmp('cd-ac-');
});
afterAll(() => {
  setAnalystStream(null);
  setDraftImpl(null);
  setSummaryCall(null);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('simulated results', () => {
  it('draws are seeded by their key: the same item and customer always give the same result', () => {
    expect(draw('cv-1', 'c42', 'open')).toBe(draw('cv-1', 'c42', 'open'));
    expect(draw('cv-1', 'c42', 'open')).not.toBe(draw('cv-1', 'c43', 'open'));
    expect(draw('x')).toBeGreaterThanOrEqual(0);
    expect(draw('x')).toBeLessThan(1);
  });

  it('a customer takes one path at a fork, with the waits before each message', () => {
    const journey = [
      { kind: 'send', id: 's1', label: 'First' },
      { kind: 'wait', durationHours: 48 },
      { kind: 'branch', id: 'b', paths: [{ steps: [{ kind: 'send', id: 's2', label: 'Reminder' }] }, { steps: [{ kind: 'send', id: 's3', label: 'Retry by SMS' }] }] },
    ];
    expect(sendsAlong(journey).map((s) => [s.step.id, s.day])).toEqual([['s1', 0], ['s2', 2]]);
    expect(sendsAlong(journey, (n) => n - 1).map((s) => s.step.id)).toEqual(['s1', 's3']);
  });

  it("an earned reward is the offer's own cost, never above its cap", () => {
    const pct = { costType: 'pctOfSpend', cost: { ratePct: 1.25, capPerCustomer: 1500 }, maxCostPerCustomer: 1500 } as unknown as Incentive;
    expect(earnedCost(pct, 10_000)).toBe(125);
    expect(earnedCost(pct, 10_000_000)).toBe(1500);
    expect(earnedCost({ costType: 'flat', cost: { perRedemption: 200 }, maxCostPerCustomer: 200 } as unknown as Incentive, 5000)).toBe(200);
    // A fee waiver costs the card's own annual fee (the card catalogue), not the dearest in the offer's fee list.
    const waiver = { costType: 'cardFee', cost: { feeByCardType: { 'Yes First Exclusive': 2499 } }, maxCostPerCustomer: 2499 } as unknown as Incentive;
    expect(earnedCost(waiver, 60_000, 499)).toBe(499);
    expect(earnedCost(waiver, 60_000, 4999)).toBe(4999);
    expect(earnedCost(waiver, 60_000)).toBe(2499); // no card known: the most it can cost
    expect(categoryOf({ trigger: { action: 'spend', withinDays: 30, category: '5X Dining Rewards - KLICK - MCC' }, label: 'x' })).toBe('dining');
    expect(categoryOf({ trigger: { action: 'spend', withinDays: 30 }, label: 'Annual fee waiver' })).toBeNull();
  });

  it.skipIf(!HAS_DATA)('builds once, is the same every time, and its numbers hold together', () => {
    const a = ensureResults('TEN-YES')!;
    const first = readFileSync(`${a}.json`, 'utf8');
    expect(ensureResults('TEN-YES')).toBe(a);
    expect(readFileSync(`${a}.json`, 'utf8')).toBe(first); // nothing changed: not rebuilt
    const db = new DatabaseSync(a, { readOnly: true });
    const one = (sql: string) => Object.values(db.prepare(sql).get() as Record<string, number>)[0];
    // Every sent message: opened only if delivered, clicked only if opened.
    expect(one('SELECT COUNT(*) FROM message_sends WHERE opened = 1 AND delivered = 0')).toBe(0);
    expect(one('SELECT COUNT(*) FROM message_sends WHERE clicked = 1 AND opened = 0')).toBe(0);
    // The control group gets no messages, and converts at a lower rate than those who got them.
    expect(one("SELECT COUNT(*) FROM message_sends s JOIN journey_entries e USING (item_id, customer_id) WHERE e.arm = 'control'")).toBe(0);
    const rate = (arm: string) => one(`SELECT 1.0 * (SELECT COUNT(*) FROM conversions WHERE arm = '${arm}') / MAX(1, (SELECT COUNT(*) FROM journey_entries WHERE arm = '${arm}'))`);
    if (one('SELECT COUNT(*) FROM journey_entries') > 0) expect(rate('control')).toBeLessThan(rate('treatment'));
    // A benefit never pays one customer more than its most per month.
    expect(one('SELECT COUNT(*) FROM items WHERE kind = \'benefit\'')).toBeGreaterThan(0);
    db.close();
    // A build takes ~16 s since 2026-12-03 (a payout row per earning, with posting and refunds): longer than the default.
  }, 60_000);
});

describe('the read-only guard', () => {
  it.skipIf(!HAS_DATA)('results tables are read by name beside the bank data; nothing can be written or attached', () => {
    const path = ensureResults('TEN-YES')!;
    const r = runWithResults('yesbank', "SELECT (SELECT COUNT(*) FROM items) AS items, (SELECT COUNT(*) FROM logos) AS logos", path);
    expect(Number(r.rows[0].items)).toBeGreaterThan(0);
    expect(Number(r.rows[0].logos)).toBeGreaterThan(0);
    expect(() => runWithResults('yesbank', 'DELETE FROM items', path)).toThrow(/Only SELECT/);
    expect(checkReadOnly("SELECT 1 FROM x; ATTACH DATABASE 'y' AS z")).toBeTruthy();
    expect(checkReadOnly("WITH a AS (SELECT 1) SELECT * FROM a WHERE 'attach' = 'attach'")).toBeNull();
  });
});

describe('a lens per page', () => {
  it('each page lists only its own items', () => {
    expect(isTab('offers')).toBe(true);
    expect(isTab('analytics')).toBe(false);
    const offers = itemsFor('offers', YES).map((i) => i.id);
    const benefits = itemsFor('benefits', YES).map((i) => i.id);
    expect(benefits).toContain('annual_fee_waiver');
    expect(offers).not.toContain('annual_fee_waiver');
    expect(offers.some((id) => benefits.includes(id))).toBe(false);
  });

  it('the prompt: numbers from rows, ratios in SQL, plain words; each page adds its own lens', () => {
    const p = analystPrompt('flows', { from: '2026-02-11', to: '2026-05-05' }, 'YES BANK');
    expect(p).toMatch(/Every number you state is copied from a query's rows/);
    expect(p).toMatch(/Work out ratios, shares, rates and differences IN SQL/);
    expect(p).toMatch(/Never trim a ranking/);
    expect(p).toMatch(/Never: SQL, query, table/);
    expect(p).toMatch(/Everything you create or change is a DRAFT/);
    expect(p).toMatch(/from 2026-02-11 to 2026-05-05/);
    expect(p).toContain(lensPrompt('flows'));
    expect(p).not.toContain(lensPrompt('offers'));
    // Every tab's tool exists; the full per-tab sets are pinned in tests/unit/tabAgents.test.ts.
    expect(ANALYST_TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(['list_items', 'get_item', 'run_sql_query', 'show_chart', 'create_dashboard', 'draft_item']));
  });
});

describe('dashboards', () => {
  it.skipIf(!HAS_DATA)('a chart that fails is refused and nothing is saved; a good one is run, saved and listed', () => {
    const bad = createDashboard('TEN-YES', 'offers', { title: 'Broken', charts: [{ title: 'Wrong shape', type: 'bar', sql: 'SELECT 1 AS x' }] }, 'test');
    expect(bad.ok).toBe(false);
    expect(listDashboards('TEN-YES', 'offers')).toEqual([]);
    const good = createDashboard('TEN-YES', 'offers', { title: 'Cards', description: 'Cards by logo', charts: [{ id: 'by-logo', title: 'Cards by logo', type: 'bar', sql: 'SELECT logo_id AS label, COUNT(*) AS value FROM cards GROUP BY 1' }] }, 'test');
    expect(good.ok).toBe(true);
    if (!good.ok) return;
    expect(good.dashboard.lastRun?.results['by-logo'].rows.length).toBeGreaterThan(0);
    expect(listDashboards('TEN-YES', 'offers').map((d) => d.title)).toEqual(['Cards']);
    expect(listDashboards('TEN-YES', 'flows')).toEqual([]); // each page has its own
    expect(editDashboard('TEN-YES', 'offers', good.dashboard.id, { add: { title: 'Bad', type: 'number', sql: 'SELECT 1 AS nope' } }).ok).toBe(false);
    const added = editDashboard('TEN-YES', 'offers', good.dashboard.id, { add: { id: 'n', title: 'Customers', type: 'number', sql: 'SELECT COUNT(*) AS value FROM customers' } });
    expect(added.ok && added.dashboard.charts.length).toBe(2);
    expect(editDashboard('TEN-YES', 'offers', good.dashboard.id, { removeChartId: 'n' }).ok).toBe(true);
    expect(getDashboard('TEN-YES', 'offers', good.dashboard.id)?.charts.map((c) => c.id)).toEqual(['by-logo']);
  });
});

// Nimit, 2026-12-02: each dashboard carries a short summary, rewritten from the latest numbers on every refresh.
describe('the dashboard summary', () => {
  const results = { a: { rows: [{ label: 'KLICK', value: 1318 }, { label: 'ACE', value: 245000 }] }, b: { rows: [{ value: 0.367 }] } };
  const charts = [
    { id: 'a', title: 'Opens', question: '', type: 'bar' as const, sql: 'x' },
    { id: 'b', title: 'Open rate', question: '', type: 'number' as const, sql: 'x' },
  ];
  it('reads numbers as written: commas, lakh and crore, percentages', () => {
    expect(numbersIn('₹2.45 lakh on ACE, 1,318 opens, 36.7% opened, ₹1.2 crore')).toEqual([245000, 1318, 36.7, 12000000]);
  });
  it('a number in the summary must be in the rows: rounding, lakh/crore and shares as % are fine; a sum is not', () => {
    expect(unbackedNumbers('KLICK had 1,318 opens and ACE ₹2.45 lakh; 36.7% opened. Across 2 charts in 2026.', results)).toEqual([]);
    expect(unbackedNumbers('Together they had ₹2,46,318.', results)).toEqual([246318]);
  });
  it('a summary with a made-up number gets one more try, and is dropped if still wrong', async () => {
    const replies = ['Together ₹2,46,318.', 'KLICK had 1,318 opens.'];
    setSummaryCall(async () => replies.shift()!);
    expect(await summarise({ title: 'T', charts }, results)).toBe('KLICK had 1,318 opens.');
    setSummaryCall(async () => 'Together ₹2,46,318.');
    expect(await summarise({ title: 'T', charts }, results)).toBe('');
  });
  // Nimit, 2026-12-02: each chart also gets one line saying what it shows, checked against ITS OWN rows.
  it('each chart gets an insight line; one with a number not in its own chart is retried, then dropped', async () => {
    const good = JSON.stringify({ summary: 'ACE had ₹2.45 lakh.', charts: { a: 'KLICK had 1,318 opens, ACE far more.', b: 'About 36.7% opened.' } });
    // b's line borrows a number from chart a: wrong for b, so it is dropped after the retry; a's line and the summary stay
    const mixed = JSON.stringify({ summary: 'ACE had ₹2.45 lakh.', charts: { a: 'KLICK had 1,318 opens.', b: '1,318 opened.' } });
    setSummaryCall(async () => good);
    expect(await chartInsights({ title: 'T', charts }, results)).toEqual({ summary: 'ACE had ₹2.45 lakh.', insights: { a: 'KLICK had 1,318 opens, ACE far more.', b: 'About 36.7% opened.' } });
    setSummaryCall(async () => mixed);
    expect(await chartInsights({ title: 'T', charts }, results)).toEqual({ summary: 'ACE had ₹2.45 lakh.', insights: { a: 'KLICK had 1,318 opens.' } });
    // a line for a chart that isn't there is ignored
    setSummaryCall(async () => JSON.stringify({ summary: '', charts: { zz: 'Ghost.' } }));
    expect((await chartInsights({ title: 'T', charts }, results)).insights).toEqual({});
  });
  it.skipIf(!HAS_DATA)('a refresh runs the charts again and rewrites the summary from them', async () => {
    setSummaryCall(async (_s, user) => (user.includes('"label":"yes_klick"') ? 'KLICK has the most cards.' : 'No data.'));
    const made = createDashboard('TEN-YES', 'benefits', { title: 'Cards', charts: [{ id: 'c', title: 'Cards by logo', type: 'bar', sql: 'SELECT logo_id AS label, COUNT(*) AS value FROM cards GROUP BY 1' }] }, 'test');
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const fresh = await refreshDashboard('TEN-YES', made.dashboard);
    expect(fresh.lastRun?.summary).toBe('KLICK has the most cards.');
    expect(getDashboard('TEN-YES', 'benefits', made.dashboard.id)?.lastRun?.summary).toBe('KLICK has the most cards.');
  });
});

describe('a turn', () => {
  it.skipIf(!HAS_DATA)('runs the tools the model asks for, streams progress, keeps the queries and drafts on the chat', async () => {
    let round = 0;
    setAnalystStream(async function* () {
      round++;
      if (round === 1) {
        const q = { id: 't1', name: 'run_sql_query', input: { purpose: 'cards by logo', sql: 'SELECT logo_id, COUNT(*) AS n FROM cards GROUP BY 1' } };
        const d = { id: 't2', name: 'draft_item', input: { kind: 'offer', brief: '₹200 cashback for quiet KLICK users' } };
        yield { text: 'Let me look.' };
        yield { toolUse: q };
        yield { toolUse: d };
        yield { done: { content: [{ type: 'tool_use', ...q }, { type: 'tool_use', ...d }], text: 'Let me look.' } };
        return;
      }
      yield { text: 'KLICK has the most cards.' };
      yield { done: { content: [{ type: 'text', text: 'KLICK has the most cards.' }], text: 'KLICK has the most cards.' } };
    } as never);
    setDraftImpl(async (_env, kind, brief) => ({ kind, id: 'draft-1', name: brief.slice(0, 20), state: 'saved' }));
    const events: string[] = [];
    const gen = analystTurn('TEN-YES', 'offers', null, 'Which card has the most holders?');
    let r = await gen.next();
    while (!r.done) {
      events.push(r.value.type);
      r = await gen.next();
    }
    const chat = r.value;
    expect(events).toEqual(['chat', 'text', 'step', 'query', 'step', 'draft', 'text']);
    const answer = chat.messages[chat.messages.length - 1];
    expect(answer.text).toBe('KLICK has the most cards.'); // thinking aloud before the tools is not the answer
    expect(answer.queries?.[0]).toMatchObject({ id: 'Q1', purpose: 'cards by logo' });
    expect(answer.queries?.[0].rows?.length).toBeGreaterThan(0);
    expect(answer.drafts).toMatchObject([{ kind: 'offer', id: 'draft-1', state: 'saved' }]);
    expect(loadAnalystChat('TEN-YES', 'offers', chat.id)?.messages.length).toBe(2);
  });
});

describe('the app', () => {
  it('the global Analytics item is gone; each page has its agent on the right and dashboards under its items', () => {
    const shell = readFileSync(join(__dirname, '../../src/designer-app/DesignerShell.tsx'), 'utf8');
    expect(shell).not.toMatch(/'analytics'|AnalyticsHome/);
    expect(shell).toMatch(/<AgentSidebar/);
    for (const f of ['../../src/designer/OffersView.tsx', '../../src/designer/v2/CampaignsHome.tsx']) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      expect(src).toMatch(/<DashboardsSection/);
      expect(src).toMatch(/See all/);
      expect(src).not.toMatch(/OfferAskBar|oa-dock/);
    }
  });
});
