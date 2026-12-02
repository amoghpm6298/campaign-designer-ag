// Dashboards made by a tab's agent: saved charts (SQL + chart type) that run again on the latest data whenever the
// dashboard is opened. One file per dashboard, data/dashboards/<tenantId>/<tab>/<id>.json. The last results are kept,
// so a dashboard shows at once and refreshes behind.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHAPE, type ChartResult, type ChartType, shapeRows } from './analytics';
import { checkReadOnly, runWithResults } from './warehouse';
import { ensureResults } from './results/simulate';
import { resolveTenant } from './tenants';
import { callClaude } from './anthropic';
import type { Tab } from './analyst/lenses';

const here = dirname(fileURLToPath(import.meta.url));
export const dashboardsDir = () => process.env.DASHBOARDS_DIR || resolve(here, '../data/dashboards');

export interface TabChart {
  id: string;
  title: string;
  /** The question it answers, in a line. */
  question: string;
  type: ChartType;
  sql: string;
  unit?: '%' | 'count' | '₹';
  /** What the value axis measures, in a few words. */
  yLabel?: string;
}
export interface Dashboard {
  id: string;
  tab: Tab;
  title: string;
  description: string;
  charts: TabChart[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** The last run: each chart's rows, and a short summary written from them (rewritten on every run, so it never goes stale). */
  lastRun?: { at: string; results: Record<string, ChartResult>; summary?: string; insights?: Record<string, string> };
}

const UNITS = ['%', 'count', '₹'];
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A chart as the agent sent it, checked for shape (before it runs). */
export function parseChart(input: unknown, fallbackId: string): TabChart | string {
  const c = (input ?? {}) as Record<string, unknown>;
  const type = str(c.type) as ChartType;
  if (!SHAPE[type]) return 'type must be line, bar, funnel or number';
  for (const k of ['title', 'sql']) if (!str(c[k])) return `the chart needs ${k}`;
  const unit = str(c.unit);
  return { id: str(c.id) || fallbackId, title: str(c.title), question: str(c.question), type, sql: str(c.sql), ...(UNITS.includes(unit) ? { unit: unit as TabChart['unit'] } : {}), ...(str(c.yLabel) ? { yLabel: str(c.yLabel).slice(0, 48) } : {}) };
}

/** Runs one chart on the bank's data and the results tables: read-only, and the right columns for its type. */
export function runTabChart(tenantId: string, c: TabChart): ChartResult {
  const bank = resolveTenant(tenantId)?.warehouse?.bank;
  if (!bank) return { rows: [], error: "This bank's data isn't connected." };
  const ro = checkReadOnly(c.sql);
  if (ro) return { rows: [], error: ro };
  try {
    const r = runWithResults(bank, c.sql, ensureResults(tenantId));
    const s = shapeRows(c.type, r.columns, r.rows);
    if ('error' in s) return { rows: [], error: `It ${s.error}.` };
    return { rows: s.rows };
  } catch (e) {
    return { rows: [], error: `The query failed (${(e as Error).message.split('\n')[0]}).` };
  }
}

const folder = (tenantId: string, tab: Tab) => join(dashboardsDir(), tenantId.replace(/[^\w-]/g, ''), tab);
const fileOf = (tenantId: string, tab: Tab, id: string) => join(folder(tenantId, tab), `${id.replace(/[^\w-]/g, '')}.json`);

function write(tenantId: string, d: Dashboard): void {
  const f = fileOf(tenantId, d.tab, d.id);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(d, null, 1));
  renameSync(`${f}.tmp`, f);
}

export function listDashboards(tenantId: string, tab: Tab): Dashboard[] {
  const dir = folder(tenantId, tab);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .map((n) => {
      try {
        return JSON.parse(readFileSync(join(dir, n), 'utf8')) as Dashboard;
      } catch {
        return null;
      }
    })
    .filter((d): d is Dashboard => !!d)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getDashboard(tenantId: string, tab: Tab, id: string): Dashboard | null {
  const f = fileOf(tenantId, tab, id);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8')) as Dashboard;
  } catch {
    return null;
  }
}

// ---------- the written summary ----------
type SummaryCall = (system: string, user: string) => Promise<string>;
let summaryCall: SummaryCall = async (system, user) => (await callClaude({ system, messages: [{ role: 'user', content: user }], maxTokens: 1200, timeoutMs: 45_000, outputConfig: { effort: 'low' } })).text;
/** Tests replace the model. */
export const setSummaryCall = (fn: SummaryCall | null) => {
  summaryCall = fn ?? (async (system, user) => (await callClaude({ system, messages: [{ role: 'user', content: user }], maxTokens: 1200, timeoutMs: 45_000, outputConfig: { effort: 'low' } })).text);
};

const SUMMARY_SYSTEM = `You write the summary at the top of a dashboard and one insight line under each chart, for a bank's team. You get the dashboard's title and each chart's id, title, the question it answers and its latest rows.
- summary: two or three short sentences on what stands out now across the charts (the biggest, the smallest, a clear trend or gap).
- charts: for each chart id, ONE sentence (at most 30 words) that tells a manager what the chart shows, so they understand it without reading the axes: the latest value and how it compares (with the other group on the chart, with earlier weeks, or between the bars).
- Every number you write must appear in that chart's rows exactly (you may round to a whole number or one decimal, or write lakh/crore). Never calculate a new number: no sums, differences or percentages that aren't in the rows.
- Plain words: never table or column names, never "rows" or "query". Indian money format (₹1,23,456; ₹4.5 lakh). Weeks as "the week of 20 Apr".
- A chart with no data or only zeros: say so plainly ("No first spends in the control group yet").
- Reply with JSON only: {"summary": "...", "charts": {"<chart id>": "..."}}`;

/**
 * Numbers written in a summary ("₹4.5 lakh", "1,318", "36.7%"), each with how far it may be from the true value given
 * how it is written: half its last digit ("₹4.5 lakh" covers ₹4,45,000 to ₹4,55,000; "1,318" only 1,317.5 to 1,318.5).
 */
function readNumbers(text: string): { value: number; tol: number }[] {
  const out: { value: number; tol: number }[] = [];
  for (const m of text.matchAll(/(\d[\d,]*(?:\.(\d+))?)\s*(lakh|crore|L\b|Cr\b|k\b)?/gi)) {
    const u = (m[3] ?? '').toLowerCase();
    const mult = u === 'lakh' || u === 'l' ? 1e5 : u === 'crore' || u === 'cr' ? 1e7 : u === 'k' ? 1e3 : 1;
    const decimals = m[2]?.length ?? 0;
    const value = Math.round(Number(m[1].replace(/,/g, '')) * mult * 1e6) / 1e6;
    if (Number.isFinite(value)) out.push({ value, tol: 0.5 * 10 ** -decimals * mult + 1e-9 });
  }
  return out;
}
export const numbersIn = (text: string): number[] => readNumbers(text).map((n) => n.value);

/**
 * The numbers in a summary that aren't in the rows. Allowed: a row's value rounded the way it is written, or a share
 * stored as a fraction (0.367) written as a percentage (36.7%). Small whole numbers (up to 12: "two charts", "3 cards",
 * months) and years are not checked.
 */
export function unbackedNumbers(text: string, results: Record<string, ChartResult>): number[] {
  const values: number[] = [];
  for (const r of Object.values(results)) for (const row of r.rows ?? []) for (const v of Object.values(row)) if (typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))) values.push(Number(v));
  return readNumbers(text)
    .filter(({ value }) => !(Number.isInteger(value) && value <= 12) && !(Number.isInteger(value) && value >= 2000 && value <= 2100))
    .filter(({ value, tol }) => !values.some((v) => Math.abs(value - v) <= tol || (Math.abs(v) <= 1 && Math.abs(value - v * 100) <= tol)))
    .map((n) => n.value);
}

/**
 * What the charts show now, written from their latest rows: a short summary for the top of a dashboard, and one insight
 * line per chart (Nimit, 2026-12-02: a chart must say what it shows). Every number is checked against the rows (an
 * insight against its own chart's rows); a text that fails gets one more try with the reason, and if it still fails it
 * is left out (better none than a wrong one). Empty when nothing can be written.
 */
export async function chartInsights(d: Pick<Dashboard, 'title' | 'charts'>, results: Record<string, ChartResult>): Promise<{ summary: string; insights: Record<string, string> }> {
  const charts = d.charts.filter((c) => !results[c.id]?.error);
  const parts = charts.map((c) => `## [${c.id}] ${c.title}${c.unit ? ` (${c.unit})` : ''}${c.question ? `\nQuestion: ${c.question}` : ''}\n${JSON.stringify((results[c.id]?.rows ?? []).slice(0, 26))}`);
  if (!parts.length) return { summary: '', insights: {} };
  const user = `# ${d.title}\n\n${parts.join('\n\n')}`;
  const read = (text: string): { summary: string; charts: Record<string, string> } => {
    const t = text.trim();
    const j = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
    try {
      const o = JSON.parse(j) as { summary?: unknown; charts?: Record<string, unknown> };
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(o.charts ?? {})) if (typeof v === 'string' && v.trim() && charts.some((c) => c.id === k)) out[k] = v.trim();
      return { summary: typeof o.summary === 'string' ? o.summary.trim() : '', charts: out };
    } catch {
      return { summary: t.startsWith('{') ? '' : t, charts: {} }; // a plain-text reply is the summary alone
    }
  };
  const problems = (r: { summary: string; charts: Record<string, string> }) => {
    const bad: string[] = [];
    const s = unbackedNumbers(r.summary, results);
    if (s.length) bad.push(`summary: ${s.join(', ')}`);
    for (const [id, line] of Object.entries(r.charts)) {
      const b = unbackedNumbers(line, { [id]: results[id] });
      if (b.length) bad.push(`${id}: ${b.join(', ')}`);
    }
    return bad;
  };
  try {
    let r = read(await summaryCall(SUMMARY_SYSTEM, user));
    let bad = problems(r);
    if (bad.length) {
      r = read(await summaryCall(SUMMARY_SYSTEM, `${user}\n\nYour last reply had numbers that are not in the rows (${bad.join('; ')}). Write it again using only numbers that appear in each chart's own rows.`));
      bad = problems(r);
    }
    const summary = unbackedNumbers(r.summary, results).length ? '' : r.summary;
    const insights = Object.fromEntries(Object.entries(r.charts).filter(([id, line]) => !unbackedNumbers(line, { [id]: results[id] }).length));
    return { summary, insights };
  } catch {
    return { summary: '', insights: {} };
  }
}

/** The dashboard's summary alone. */
export async function summarise(d: Pick<Dashboard, 'title' | 'charts'>, results: Record<string, ChartResult>): Promise<string> {
  return (await chartInsights(d, results)).summary;
}

/** Writes the summary onto a dashboard's last run and saves it. */
export async function withSummary(tenantId: string, d: Dashboard): Promise<Dashboard> {
  if (!d.lastRun) return d;
  const { summary, insights } = await chartInsights(d, d.lastRun.results);
  const out = { ...d, lastRun: { ...d.lastRun, ...(summary ? { summary } : {}), insights } };
  write(tenantId, out);
  return out;
}

/** Runs every chart again, keeps the results, and rewrites the summary from them. */
export async function refreshDashboard(tenantId: string, d: Dashboard): Promise<Dashboard> {
  const results: Record<string, ChartResult> = {};
  for (const c of d.charts) results[c.id] = runTabChart(tenantId, c);
  const { summary, insights } = await chartInsights(d, results);
  const out = { ...d, lastRun: { at: new Date().toISOString(), results, ...(summary ? { summary } : {}), insights } };
  write(tenantId, out);
  return out;
}

/**
 * Saves a new dashboard. Every chart is run first: one that fails comes back with the reason and nothing is saved,
 * so a dashboard is never saved broken.
 */
export function createDashboard(tenantId: string, tab: Tab, input: { title?: unknown; description?: unknown; charts?: unknown }, by: string): { ok: true; dashboard: Dashboard } | { ok: false; error: string } {
  const title = str(input.title);
  if (!title) return { ok: false, error: 'The dashboard needs a title.' };
  const raw = Array.isArray(input.charts) ? input.charts : [];
  if (raw.length < 1 || raw.length > 8) return { ok: false, error: `Give 1 to 8 charts (you gave ${raw.length}).` };
  const charts: TabChart[] = [];
  for (const [i, c] of raw.entries()) {
    const p = parseChart(c, `c${i + 1}`);
    if (typeof p === 'string') return { ok: false, error: `Chart ${i + 1}: ${p}.` };
    if (charts.some((x) => x.id === p.id)) p.id = `${p.id}-${i + 1}`;
    charts.push(p);
  }
  const results: Record<string, ChartResult> = {};
  for (const c of charts) {
    const r = runTabChart(tenantId, c);
    if (r.error) return { ok: false, error: `"${c.title}": ${r.error} Fix it or leave it out; nothing was saved.` };
    results[c.id] = r;
  }
  const now = new Date().toISOString();
  const d: Dashboard = { id: `db-${randomBytes(4).toString('hex')}`, tab, title, description: str(input.description), charts, createdBy: by, createdAt: now, updatedAt: now, lastRun: { at: now, results } };
  write(tenantId, d);
  return { ok: true, dashboard: d };
}

/** Adds a chart (run first; a failing one is refused) or removes one, by id. */
export function editDashboard(tenantId: string, tab: Tab, id: string, change: { add?: unknown; removeChartId?: string; title?: string }): { ok: true; dashboard: Dashboard } | { ok: false; error: string } {
  const d = getDashboard(tenantId, tab, id);
  if (!d) return { ok: false, error: 'No such dashboard on this tab.' };
  const results = { ...(d.lastRun?.results ?? {}) };
  if (change.add) {
    const p = parseChart(change.add, `c${d.charts.length + 1}`);
    if (typeof p === 'string') return { ok: false, error: p };
    if (d.charts.some((x) => x.id === p.id)) p.id = `${p.id}-${d.charts.length + 1}`;
    const r = runTabChart(tenantId, p);
    if (r.error) return { ok: false, error: `"${p.title}": ${r.error} Nothing was added.` };
    d.charts.push(p);
    results[p.id] = r;
  }
  if (change.removeChartId) {
    if (!d.charts.some((c) => c.id === change.removeChartId)) return { ok: false, error: `No chart "${change.removeChartId}" on this dashboard.` };
    d.charts = d.charts.filter((c) => c.id !== change.removeChartId);
    delete results[change.removeChartId];
  }
  if (change.title?.trim()) d.title = change.title.trim();
  const out = { ...d, updatedAt: new Date().toISOString(), lastRun: { at: d.lastRun?.at ?? new Date().toISOString(), results } };
  write(tenantId, out);
  return { ok: true, dashboard: out };
}

export function deleteDashboard(tenantId: string, tab: Tab, id: string): boolean {
  const f = fileOf(tenantId, tab, id);
  if (!existsSync(f)) return false;
  rmSync(f);
  return true;
}
