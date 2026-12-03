// Cohorts (Nimit, 2026-12-03): a library of verified customer groups, the core platform's smart tags, that every agent
// can pull from. Ops describe a cohort in English; the app writes its SQL on the bank's data (server/sqlFromEnglish.ts),
// editable; a person approves it before any agent can use it. A cohort is a live rule: its query is the cohort, so
// membership follows the data. Editing an approved cohort makes a new draft while the approved version keeps working
// until the new one is approved. Retired, never deleted (items refer to it by id).
//
//   <data>/cohorts/<tenantId>.json
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { campaignDir } from './campaignFiles';
import { createHash } from 'node:crypto';
import { asOf, checkSql, englishToSql } from './sqlFromEnglish';
import { diskCached } from './diskCache';
import { resolveTenant, type TenantConfig } from './tenants';
import { countCustomers, warehouseAvailable, warehouseSchema } from './warehouse';

export type CohortStatus = 'draft' | 'pending' | 'approved' | 'retired';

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
    if (c.status === 'approved' && c.sql) out.push({ id: c.id, name: c.name, description: c.description, sql: c.sql, template: c.template, count: c.count ?? 0, countAsOf: c.countAsOf ?? null, notChecked: c.notChecked ?? [], version: c.version, approvedBy: c.approvedBy ?? '', approvedAt: c.approvedAt ?? '' });
    else if (c.approved) out.push({ id: c.id, ...c.approved });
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
export function saveCohort(tenant: Pick<TenantConfig, 'tenantId'>, input: { id?: string; name?: string; description?: string; sql?: string }, by: string, dir = cohortsDir()): SaveResult {
  const list = cohortsFor(tenant.tenantId, dir);
  const before = input.id ? list.find((c) => c.id === input.id) ?? null : null;
  if (input.id && !before) return { ok: false, error: `No cohort "${input.id}".` };
  if (before?.status === 'retired') return { ok: false, error: 'It is retired. Bring it back before changing it.' };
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
  const sqlGiven = typeof input.sql === 'string' && input.sql.trim() && input.sql.trim() !== (before?.sql ?? '').trim();
  const c: Cohort = {
    ...(before ?? { createdBy: by, createdAt: now, version: 0 }),
    id,
    name,
    description,
    status: 'draft',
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
 * A cohort's size over the last 90 days, a point a week (Nimit, 2026-12-03: "a trend chart, so I can keep an eye on
 * the sizing"): its query run as of each day. Cached until the bank's data or the query changes.
 */
export function cohortTrend(tenantId: string, c: Pick<Cohort, 'id' | 'template' | 'sql'>): { day: string; count: number }[] {
  const bank = bankOf(tenantId);
  const template = c.template ?? c.sql;
  if (!bank || !template) return [];
  const last = warehouseSchema(bank).dataAsOf;
  if (!last) return [];
  const key = createHash('sha1').update(template).digest('hex').slice(0, 10);
  return diskCached(bank, `ct:${c.id}:${key}`, () => {
    const out: { day: string; count: number }[] = [];
    for (let k = 12; k >= 0; k--) {
      const day = new Date(Date.parse(`${last}T00:00:00Z`) - k * 7 * 86_400_000).toISOString().slice(0, 10);
      try {
        out.push({ day, count: countCustomers(bank, asOf(template, day)) });
      } catch {
        out.push({ day, count: 0 });
      }
    }
    return out;
  });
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
export const cohortBrief = (c: { id: string; name: string; description: string }) => ({ id: c.id, name: c.name, description: c.description });

/** One approved cohort in full, for an agent weighing it up (get_cohort_detail). Null when it isn't approved. */
export function cohortDetail(tenantId: string, id: string) {
  const c = liveCohort(tenantId, id);
  if (!c) return null;
  let trend: { day: string; count: number }[] = [];
  try {
    trend = cohortTrend(tenantId, { id: c.id, sql: c.sql, template: c.template });
  } catch {
    /* the rest still answers */
  }
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    customers: c.count,
    asOf: c.countAsOf,
    last90DaysWeekly: trend,
    notCheckedOnData: c.notChecked,
    query: c.template ?? c.sql,
    version: c.version,
    approvedBy: c.approvedBy,
    approvedAt: c.approvedAt,
  };
}
