// Cohorts (Nimit, 2026-12-03): a library of verified customer groups, the core platform's smart tags, that every agent
// can pull from. Ops describe a cohort in English; the app writes its SQL on the bank's data (server/sqlFromEnglish.ts),
// editable; a person approves it before any agent can use it. Each cohort refreshes on its own schedule (every 5
// minutes, day, week or month; a day by default): at a refresh its approved query is run once and who is in it, as of
// that day, is what everything uses until the next refresh. Never just in time (Nimit, 2026-12-03: "that will be very
// expensive"). Editing an approved cohort makes a new draft while the approved version keeps working
// until the new one is approved. Retired, never deleted (items refer to it by id).
//
//   <data>/cohorts/<tenantId>.json
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { campaignDir } from './campaignFiles';
import { createHash } from 'node:crypto';
import { asOf, checkSql, englishToSql } from './sqlFromEnglish';
import { resolveTenant, type TenantConfig } from './tenants';
import { warehouseAvailable, warehousePath, warehouseSchema } from './warehouse';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type CohortStatus = 'draft' | 'pending' | 'approved' | 'retired';
export type RefreshEvery = '5m' | '1d' | '1w' | '1m';
export const REFRESH_EVERY: Record<RefreshEvery, { ms: number; label: string }> = {
  '5m': { ms: 5 * 60_000, label: 'every 5 minutes' },
  '1d': { ms: 86_400_000, label: 'daily' },
  '1w': { ms: 7 * 86_400_000, label: 'weekly' },
  '1m': { ms: 30 * 86_400_000, label: 'monthly' },
};
export const refreshOf = (c: { refreshEvery?: string }): RefreshEvery => (c.refreshEvery && c.refreshEvery in REFRESH_EVERY ? (c.refreshEvery as RefreshEvery) : '1d');

/** The version agents use: what was last approved. */
export interface ApprovedCohort {
  name: string;
  description: string;
  sql: string;
  template?: string;
  count: number;
  countAsOf: string | null;
  notChecked: string[];
  version: number;
  approvedBy: string;
  approvedAt: string;
  refreshEvery?: RefreshEvery;
  lastRefreshedAt?: string;
}

export interface Cohort {
  id: string;
  name: string;
  /** Who is in it, in English: the source the SQL is written from. */
  description: string;
  /** Its query as of the data's last day; `template` is the same with '{{ASOF}}', to run it as of any day (the trend). */
  sql?: string;
  template?: string;
  count?: number;
  total?: number;
  countAsOf?: string | null;
  notChecked?: string[];
  /** Why the SQL couldn't be written or checked, in words. */
  error?: string;
  status: CohortStatus;
  version: number;
  /** The approved version in use while a newer draft or pending version waits (absent once approved again). */
  approved?: ApprovedCohort;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  submittedBy?: string;
  submittedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  /** "Starter set": seeded with the app, not made by the bank. */
  source?: string;
  /** How often it is refreshed (default a day), and when it last was. Changing it needs no re-approval. */
  refreshEvery?: RefreshEvery;
  lastRefreshedAt?: string;
}

export function cohortsDir(): string {
  return process.env.COHORTS_DIR ? resolve(process.env.COHORTS_DIR) : resolve(dirname(campaignDir()), 'cohorts');
}
const fileFor = (tenantId: string, dir = cohortsDir()) => {
  if (!/^[A-Za-z0-9_-]+$/.test(tenantId)) throw new Error('Unknown bank.');
  return join(dir, `${tenantId}.json`);
};

export function cohortsFor(tenantId: string, dir = cohortsDir()): Cohort[] {
  try {
    const f = fileFor(tenantId, dir);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Cohort[]) : [];
  } catch {
    return [];
  }
}

function writeAll(tenantId: string, list: Cohort[], dir = cohortsDir()): void {
  const f = fileFor(tenantId, dir);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(list, null, 1));
  renameSync(`${f}.tmp`, f);
}

/** Puts one cohort exactly into the given state (null: gone): for undo and restore, which put back a valid state. */
export function putCohort(tenantId: string, id: string, state: Cohort | null, dir = cohortsDir()): void {
  const list = cohortsFor(tenantId, dir).filter((c) => c.id !== id);
  writeAll(tenantId, state ? [...list, state] : list, dir);
}

/** What agents see: approved cohorts only, each in its approved version. */
export function liveCohorts(tenantId: string, dir = cohortsDir()): (ApprovedCohort & { id: string })[] {
  const out: (ApprovedCohort & { id: string })[] = [];
  for (const c of cohortsFor(tenantId, dir)) {
    if (c.status === 'retired') continue;
    if (c.status === 'approved' && c.sql) out.push({ id: c.id, name: c.name, description: c.description, sql: c.sql, template: c.template, count: c.count ?? 0, countAsOf: c.countAsOf ?? null, notChecked: c.notChecked ?? [], version: c.version, approvedBy: c.approvedBy ?? '', approvedAt: c.approvedAt ?? '', refreshEvery: refreshOf(c), lastRefreshedAt: c.lastRefreshedAt });
    else if (c.approved) out.push({ id: c.id, ...c.approved, refreshEvery: refreshOf(c) });
  }
  return out;
}
export const liveCohort = (tenantId: string, id: string) => liveCohorts(tenantId).find((c) => c.id === id) ?? null;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'cohort';
const bankOf = (tenantId: string) => {
  const t = resolveTenant(tenantId);
  const b = t?.warehouse?.bank;
  return b && warehouseAvailable(b) ? b : null;
};

export interface SaveResult {
  ok: boolean;
  error?: string;
  cohort?: Cohort;
}

/**
 * Adds or changes a cohort (as a draft). A hand-edited query is checked at once (read-only, its count); a new or
 * changed description gets its query written in the background (`checking` until it lands). An approved cohort being
 * changed keeps its approved version in use until the new one is approved.
 */
export function saveCohort(tenant: Pick<TenantConfig, 'tenantId'>, input: { id?: string; name?: string; description?: string; sql?: string; refreshEvery?: string }, by: string, dir = cohortsDir()): SaveResult {
  const list = cohortsFor(tenant.tenantId, dir);
  const before = input.id ? list.find((c) => c.id === input.id) ?? null : null;
  if (input.id && !before) return { ok: false, error: `No cohort "${input.id}".` };
  if (before?.status === 'retired') return { ok: false, error: 'It is retired. Bring it back before changing it.' };
  if (input.refreshEvery != null && !(input.refreshEvery in REFRESH_EVERY)) return { ok: false, error: 'Refresh every 5m, 1d, 1w or 1m.' };
  const same = (a: unknown, b: unknown) => a == null || String(a).trim() === String(b ?? '').trim();
  // Only the refresh rate changed: kept as it is (who is in it doesn't change, so no new approval).
  if (before && same(input.name, before.name) && same(input.description, before.description) && (input.sql == null || same(input.sql, before.template ?? before.sql))) {
    const next: Cohort = { ...before, refreshEvery: (input.refreshEvery as RefreshEvery | undefined) ?? refreshOf(before), updatedBy: by, updatedAt: new Date().toISOString() };
    putCohort(tenant.tenantId, before.id, next, dir);
    return { ok: true, cohort: next };
  }
  const name = String(input.name ?? before?.name ?? '').trim();
  const description = String(input.description ?? before?.description ?? '').trim();
  if (!name) return { ok: false, error: 'Give the cohort a name.' };
  if (description.length < 12) return { ok: false, error: 'Say who is in it, in a sentence: the description is what its query is written from.' };
  if (list.some((c) => c.id !== before?.id && c.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `There is already a cohort called "${name}".` };
  const now = new Date().toISOString();
  let id = before?.id ?? slug(name);
  while (!before && list.some((c) => c.id === id)) id = `${id}_2`;
  const bank = bankOf(tenant.tenantId);
  const descChanged = !before || description !== before.description;
  const sqlGiven = typeof input.sql === 'string' && input.sql.trim() && input.sql.trim() !== (before?.template ?? before?.sql ?? '').trim();
  const c: Cohort = {
    ...(before ?? { createdBy: by, createdAt: now, version: 0 }),
    id,
    name,
    description,
    status: 'draft',
    refreshEvery: (input.refreshEvery as RefreshEvery | undefined) ?? (before ? refreshOf(before) : '1d'),
    version: (before?.version ?? 0) + (before && before.status !== 'draft' ? 1 : before ? 0 : 1),
    updatedBy: by,
    updatedAt: now,
  } as Cohort;
  // An approved cohort being changed: its approved version stays in use until this one is approved.
  if (before?.status === 'approved' && before.sql) c.approved = { name: before.name, description: before.description, sql: before.sql, template: before.template, count: before.count ?? 0, countAsOf: before.countAsOf ?? null, notChecked: before.notChecked ?? [], version: before.version, approvedBy: before.approvedBy ?? '', approvedAt: before.approvedAt ?? '' };
  delete c.submittedBy;
  delete c.submittedAt;
  delete c.approvedBy;
  delete c.approvedAt;
  if (sqlGiven) {
    if (!bank) return { ok: false, error: "This bank's data isn't connected, so a query can't be checked." };
    const r = checkSql(bank, String(input.sql));
    if ('error' in r) return { ok: false, error: r.error };
    Object.assign(c, { sql: r.sql, template: r.template, count: r.count, total: r.total, countAsOf: warehouseSchema(bank).dataAsOf, notChecked: descChanged ? [] : (before?.notChecked ?? []) });
    delete c.error;
  } else if (descChanged) {
    delete c.sql;
    delete c.template;
    delete c.count;
    delete c.notChecked;
    c.error = bank ? undefined : "This bank's data isn't connected, so the cohort can't be checked on it.";
  }
  putCohort(tenant.tenantId, id, c, dir);
  if (!sqlGiven && descChanged && bank) scheduleCohortSql(tenant.tenantId, id, dir);
  return { ok: true, cohort: c };
}

const writing = new Set<string>();
export const isWritingSql = (tenantId: string, id: string) => writing.has(`${tenantId}:${id}`);

/** Writes a cohort's query from its description, in the background (one or two model calls). */
export function scheduleCohortSql(tenantId: string, id: string, dir = cohortsDir()): void {
  if (process.env.VITEST) return; // never from the test suite
  const key = `${tenantId}:${id}`;
  if (writing.has(key)) return;
  writing.add(key);
  void writeCohortSql(tenantId, id, dir)
    .catch(() => undefined)
    .finally(() => writing.delete(key));
}

export async function writeCohortSql(tenantId: string, id: string, dir = cohortsDir()): Promise<Cohort | null> {
  const bank = bankOf(tenantId);
  const c = cohortsFor(tenantId, dir).find((x) => x.id === id);
  if (!bank || !c) return null;
  const r = await englishToSql(bank, 'Cohort', c.name, c.description);
  // Only if the description is still the one it was written from.
  const now = cohortsFor(tenantId, dir).find((x) => x.id === id);
  if (!now || now.description !== c.description) return now ?? null;
  const next: Cohort = { ...now };
  if ('sql' in r) {
    Object.assign(next, { sql: r.sql, template: r.template, count: r.count, total: r.total, notChecked: r.notChecked, countAsOf: warehouseSchema(bank).dataAsOf });
    delete next.error;
  } else next.error = `Couldn't write a query for it: ${r.error}`;
  putCohort(tenantId, id, next, dir);
  return next;
}

/** Draft → pending: needs a checked query. */
export function submitCohort(tenantId: string, id: string, by: string, dir = cohortsDir()): SaveResult {
  const c = cohortsFor(tenantId, dir).find((x) => x.id === id);
  if (!c) return { ok: false, error: `No cohort "${id}".` };
  if (c.status !== 'draft') return { ok: false, error: c.status === 'pending' ? 'It is already waiting for approval.' : `It is ${c.status}.` };
  if (!c.sql) return { ok: false, error: c.error ?? 'Its query is still being written. Send it once the count shows.' };
  const next: Cohort = { ...c, status: 'pending', submittedBy: by, submittedAt: new Date().toISOString() };
  putCohort(tenantId, id, next, dir);
  return { ok: true, cohort: next };
}

/** Pending → approved (anyone with access, recorded): from now on agents use this version. */
export function approveCohort(tenantId: string, id: string, by: string, dir = cohortsDir()): SaveResult {
  const c = cohortsFor(tenantId, dir).find((x) => x.id === id);
  if (!c) return { ok: false, error: `No cohort "${id}".` };
  if (c.status !== 'pending') return { ok: false, error: 'Only a cohort waiting for approval can be approved.' };
  const next: Cohort = { ...c, status: 'approved', approvedBy: by, approvedAt: new Date().toISOString() };
  delete next.approved;
  putCohort(tenantId, id, next, dir);
  return { ok: true, cohort: next };
}

/** Retire (no agent can use it any more; what already uses it is listed) or bring it back as a draft. */
export function retireCohort(tenantId: string, id: string, by: string, back = false, dir = cohortsDir()): SaveResult {
  const c = cohortsFor(tenantId, dir).find((x) => x.id === id);
  if (!c) return { ok: false, error: `No cohort "${id}".` };
  const next: Cohort = { ...c, status: back ? 'draft' : 'retired', updatedBy: by, updatedAt: new Date().toISOString() };
  if (back) delete next.approved;
  putCohort(tenantId, id, next, dir);
  return { ok: true, cohort: next };
}

/** A cohort's query for sizing, rules and offer eligibility: its approved version only (null: none, fail closed). */
export const cohortSql = (tenantId: string, id: string): string | null => liveCohort(tenantId, id)?.sql ?? null;

/**
 * Refreshes and the trend (Nimit, 2026-12-03: a refresh rate per cohort; "a graph showing day level data"). Every run
 * of a cohort's query happens in a separate process (cohortTrendWorker.mjs), one at a time, so the server never waits
 * on it (the first trend ran in-process and stalled production). Each run records the cohort's size as of a data day
 * in its history (<data>/cohorts/history/<tenant>/<id>-<query hash>.json, one point per day, the latest run wins).
 * A newly approved cohort's history is filled in for the last 91 days once (about 1 s a day for the heavier ones),
 * so its chart is there from the start; after that each refresh adds or updates today's point.
 */
type Point = { day: string; count: number };
const historyFile = (tenantId: string, id: string, template: string) => join(cohortsDir(), 'history', tenantId, `${id.replace(/[^a-z0-9_-]/gi, '_')}-${createHash('sha1').update(template).digest('hex').slice(0, 12)}.json`);
function readHistory(file: string): Point[] {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Point[]) : [];
  } catch {
    return [];
  }
}
function mergeHistory(file: string, points: Point[], keepExisting: boolean): void {
  const by = new Map(readHistory(file).map((p) => [p.day, p.count]));
  for (const p of points) if (!keepExisting || !by.has(p.day)) by.set(p.day, p.count);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify([...by].map(([day, count]) => ({ day, count })).sort((x, y) => x.day.localeCompare(y.day))));
  renameSync(`${file}.tmp`, file);
}

const jobs: { key: string; run: () => Promise<void> }[] = [];
const queued = new Set<string>();
let running = false;
function enqueue(key: string, run: () => Promise<void>): void {
  if (process.env.VITEST || queued.has(key)) return;
  queued.add(key);
  jobs.push({ key, run });
  pump();
}
function pump(): void {
  if (running) return;
  const next = jobs.shift();
  if (!next) return;
  running = true;
  void next
    .run()
    .catch((e) => console.warn('[cohorts]', (e as Error).message))
    .finally(() => {
      queued.delete(next.key);
      running = false;
      pump();
    });
}
/** Counts a query as of each of the given days, in its own process. */
function countDays(bank: string, template: string, days: string[]): Promise<Point[]> {
  return new Promise((done, fail) => {
    const p = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('./cohortTrendWorker.mjs', import.meta.url)), JSON.stringify({ path: warehousePath(bank), template, days })], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const kill = setTimeout(() => p.kill('SIGKILL'), 10 * 60_000);
    p.on('close', (code) => {
      clearTimeout(kill);
      if (code === 0) done(JSON.parse(out) as Point[]);
      else fail(new Error(err.trim() || `stopped (${code})`));
    });
  });
}
const lastDays = (last: string, n: number) => Array.from({ length: n }, (_, k) => new Date(Date.parse(`${last}T00:00:00Z`) - (n - 1 - k) * 86_400_000).toISOString().slice(0, 10));

/** A cohort's size on each of the last 91 data days, or null while its history is being filled in (started here). */
export function cohortTrend(tenantId: string, c: Pick<Cohort, 'id' | 'template' | 'sql'>): Point[] | null {
  const bank = bankOf(tenantId);
  const template = c.template ?? c.sql;
  if (!bank || !template) return [];
  const last = warehouseSchema(bank).dataAsOf;
  if (!last) return [];
  const file = historyFile(tenantId, c.id, template);
  const days = lastDays(last, 91);
  const have = readHistory(file).filter((p) => p.day >= days[0] && p.day <= last);
  if (have.length >= days.length - 1) return have;
  enqueue(`fill:${file}`, async () => mergeHistory(file, await countDays(bank, template, days.filter((d) => !have.some((p) => p.day === d))), true));
  return null;
}

/**
 * Runs one cohort's approved query now: its size as of the data's last day, recorded in its history, and its query as
 * of that day is what sizing, offers and the engine use until the next refresh. No schedule runs these yet (Nimit,
 * 2026-12-03: "we are still in demo state"): refresh runs are seeded by hand with scripts/refresh-cohorts.ts. The
 * refresh rate is a setting carried to the engine.
 */
export async function refreshCohort(tenantId: string, id: string): Promise<{ id: string; count: number; asOf: string } | null> {
  const bank = bankOf(tenantId);
  const c = cohortsFor(tenantId).find((x) => x.id === id);
  const template = c?.status === 'approved' ? c.template ?? c.sql : c?.approved?.template ?? c?.approved?.sql;
  if (!bank || !c || !template) return null;
  const last = warehouseSchema(bank).dataAsOf;
  if (!last) return null;
  const [p] = await countDays(bank, template, [last]);
  mergeHistory(historyFile(tenantId, id, template), [p], false);
  const now = cohortsFor(tenantId).find((x) => x.id === id);
  if (!now) return null;
  const at = new Date().toISOString();
  const sql = asOf(template, last);
  if (now.status === 'approved') putCohort(tenantId, id, { ...now, sql, count: p.count, countAsOf: last, lastRefreshedAt: at });
  else if (now.approved) putCohort(tenantId, id, { ...now, approved: { ...now.approved, sql, count: p.count, countAsOf: last }, lastRefreshedAt: at });
  return { id, count: p.count, asOf: last };
}

/** Approved cohorts (or the ones named) of a bank with data, refreshed one after another. */
export async function refreshCohorts(tenantId: string, only?: string[]): Promise<{ id: string; count: number; asOf: string }[]> {
  if (!bankOf(tenantId)) return [];
  const out: { id: string; count: number; asOf: string }[] = [];
  for (const c of cohortsFor(tenantId)) {
    if (c.status === 'retired' || !(c.status === 'approved' || c.approved) || (only && !only.includes(c.id))) continue;
    const r = await refreshCohort(tenantId, c.id);
    if (r) out.push(r);
  }
  return out;
}

/** An offer or benefit with its cohorts resolved to their approved queries, for counting who may earn it. */
export function withCohorts<T extends { spec?: unknown }>(tenantId: string, i: T): T & { cohortRules?: { rule: 'IN' | 'NOT_IN'; sql: string | null }[] } {
  const list = (i.spec as { customerEligibility?: { cohorts?: { id: string; rule: string }[] } } | undefined)?.customerEligibility?.cohorts ?? [];
  if (!list.length) return i;
  return { ...i, cohortRules: list.map((c) => ({ rule: c.rule === 'NOT_IN' ? 'NOT_IN' : 'IN', sql: cohortSql(tenantId, c.id) })) };
}

/**
 * The approved cohorts that best match what an agent is looking for (find_cohorts), best first, at most 3: Claude Haiku
 * reads the query and every approved cohort's name and description and picks (Nimit, 2026-12-03: the free keyword and
 * meaning search couldn't tell "stopped using their card" from "new cardholders" on short, similar descriptions).
 * None when nothing fits. If the call fails (or in tests), the Knowledge Base's free search stands in.
 */
const FIND_MODEL = 'claude-haiku-5-5';
export async function findCohorts(tenantId: string, query: string, topK = 3) {
  const live = liveCohorts(tenantId);
  const q = String(query ?? '').trim();
  if (!live.length || !q) return [];
  if (!process.env.VITEST) {
    try {
      const { callClaude } = await import('./anthropic');
      const list = live.map((c) => `${c.id}: ${c.name}. ${c.description}`).join('\n');
      const r = await callClaude({
        model: FIND_MODEL,
        maxTokens: 1_000,
        timeoutMs: 20_000,
        system: `You match a request for a group of bank customers to the bank's approved cohorts. Return the ids of up to ${topK} cohorts that fit the request, best first. A cohort fits only if its customers are the group asked for, or clearly most of it. Return none rather than a weak match.`,
        messages: [{ role: 'user', content: `Request: ${q}\n\nCohorts (id: name. who is in it):\n${list}` }],
        outputConfig: { effort: 'low', format: { type: 'json_schema', schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'], additionalProperties: false } } },
      });
      const ids = (JSON.parse(r.text) as { ids: string[] }).ids;
      return [...new Set(ids)].map((id) => live.find((c) => c.id === id)).filter((c): c is (typeof live)[number] => !!c).slice(0, topK);
    } catch (e) {
      console.warn('[findCohorts] Haiku failed, using search:', (e as Error).message);
    }
  }
  const { searchList } = await import('./knowledgeSearch');
  const hits = await searchList(`cohorts:${tenantId}`, live.map((c) => ({ id: c.id, title: c.name, from: 'Cohort', text: c.description })), q, topK);
  return hits.map((h) => live.find((c) => c.id === h.id)!).filter(Boolean);
}

/** What a search or list shows an agent: just enough to choose (Nimit, 2026-12-03). The rest is cohortDetail. */
export const cohortBrief = (c: { id: string; name: string; description: string; refreshEvery?: string }) => ({ id: c.id, name: c.name, description: c.description, refreshes: REFRESH_EVERY[refreshOf(c)].label });

/** One approved cohort in full, for an agent weighing it up (get_cohort_detail). Null when it isn't approved. */
export function cohortDetail(tenantId: string, id: string) {
  const c = liveCohort(tenantId, id);
  if (!c) return null;
  // A point a week for the agent (the page draws every day): enough to see the direction, few tokens.
  const daily = cohortTrend(tenantId, { id: c.id, sql: c.sql, template: c.template });
  const trend = daily ? daily.filter((_, k) => (daily.length - 1 - k) % 7 === 0) : 'Being worked out now; ask again in a couple of minutes.';
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    customers: c.count,
    asOf: c.countAsOf,
    refreshes: REFRESH_EVERY[refreshOf(c)].label,
    lastRefreshedAt: c.lastRefreshedAt ?? null,
    last90DaysWeekly: trend,
    notCheckedOnData: c.notChecked,
    query: c.template ?? c.sql,
    version: c.version,
    approvedBy: c.approvedBy,
    approvedAt: c.approvedAt,
  };
}
