// The two stores on disk. One chat is one campaign, so both are keyed by the
// chat's session id and nobody ever handles a campaign id.
//
//   <CAMPAIGN_DIR>/<sessionId>/campaign.json  — the CAMPAIGN OBJECT: what the
//                                               core engine executes, nothing else
//   <CAMPAIGN_DIR>/<sessionId>/context.json   — the CAMPAIGN CONTEXT: answers,
//                                               brief, reasoning, sizing, research,
//                                               later metrics; append-only
//
// They are linked by the folder (and context entries by bucket id), never
// mixed. The conversation itself stays with the chat.
import { submittedStage } from '../src/designer/v2/lifecycle';
import { kindOf, type CampaignKind } from '../src/designer/v2/kind';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BpAudienceGroup, BpStep } from './blueprint';
import { ensureIds } from './agent/stepIds';
import type { CampaignBucket, CampaignContext, CampaignObject, ContextEntry } from './agent/types';

const here = dirname(fileURLToPath(import.meta.url));

interface Stamped<T> {
  sessionId: string;
  tenantId: string;
  updatedAt: string;
  body: T;
}

export interface Stores {
  campaign: CampaignObject | null;
  context: CampaignContext | null;
}

export function campaignDir(): string {
  return process.env.CAMPAIGN_DIR ? resolve(process.env.CAMPAIGN_DIR) : resolve(here, '../data/campaigns');
}

const SESSION_ID = /^[a-z0-9-]{1,64}$/i;

/** The folder for a session. Throws for anything that is not a plain session id, so no path can escape. */
export function sessionFolder(sessionId: string, dir = campaignDir()): string {
  if (!SESSION_ID.test(sessionId)) throw new Error('Not a valid session id.');
  return join(dir, sessionId);
}

function readStamped<T>(path: string): Stamped<T> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Stamped<T>;
  } catch {
    return null;
  }
}

/** Temp file, then rename over the old one: a crash never leaves half a file. */
function writeStamped<T>(path: string, sessionId: string, tenantId: string, body: T): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ sessionId, tenantId, updatedAt: new Date().toISOString(), body } satisfies Stamped<T>, null, 1));
  renameSync(tmp, path);
}

export function loadStores(sessionId: string, dir = campaignDir()): Stores {
  migrateLegacy(sessionId, dir);
  const folder = sessionFolder(sessionId, dir);
  const stamped = readStamped<CampaignObject>(join(folder, 'campaign.json'));
  let campaign = stamped?.body ?? null;
  // Every step carries a stable id; campaigns saved before ids existed get them now.
  if (campaign) {
    const used = new Set<string>();
    let changed = false;
    const buckets = campaign.buckets.map((b) => {
      const r = ensureIds(b.journey, used);
      changed ||= r.changed;
      return { ...b, journey: r.steps };
    });
    const ee = campaign.everyoneElse?.journey ? ensureIds(campaign.everyoneElse.journey, used) : null;
    if (ee?.changed) changed = true;
    if (changed) {
      campaign = { ...campaign, buckets, everyoneElse: campaign.everyoneElse ? { ...campaign.everyoneElse, ...(ee ? { journey: ee.steps ?? undefined } : {}) } : null };
      saveCampaignObject(sessionId, stamped?.tenantId ?? '', campaign, dir);
    }
  }
  return { campaign, context: readStamped<CampaignContext>(join(folder, 'context.json'))?.body ?? null };
}

/**
 * In experiment mode: a control group in any bucket, or an A/B test anywhere in a path (Nimit, 2026-12-02: "if it is
 * in experiment mode it should be saved as a flag against it", so all experiments can be filtered in one go). Worked
 * out from the item itself on every save, so it can never disagree with it: rolling out to everyone removes the
 * control groups and keeps each test's winner, and the flag clears with that save.
 */
export function isTesting(c: Pick<CampaignObject, 'buckets' | 'everyoneElse'> | null | undefined): boolean {
  if (!c) return false;
  let found = false;
  const walk = (steps: unknown) =>
    ((steps as Record<string, unknown>[] | null | undefined) ?? []).forEach((s) => {
      if (!s || found) return;
      if (s.kind === 'experiment' && (s.tests as string | undefined) !== 'holdout') found = true;
      for (const a of (s.arms as { steps?: unknown }[] | undefined) ?? []) walk(a.steps);
      for (const p of (s.paths as { steps?: unknown }[] | undefined) ?? []) walk(p.steps);
      walk(s.otherwise);
      walk(s.yes);
      walk(s.no);
    });
  for (const b of c.buckets ?? []) {
    if ((b.holdoutPct ?? 0) > 0) return true;
    walk(b.journey);
  }
  walk(c.everyoneElse?.journey);
  return found;
}

export function saveCampaignObject(sessionId: string, tenantId: string, campaign: CampaignObject, dir = campaignDir()): void {
  const testing = isTesting(campaign);
  const { testing: _was, ...rest } = campaign;
  void _was;
  writeStamped(join(sessionFolder(sessionId, dir), 'campaign.json'), sessionId, tenantId, testing ? { ...rest, testing: true } : rest);
}

export function saveContext(sessionId: string, tenantId: string, context: CampaignContext, dir = campaignDir()): void {
  writeStamped(join(sessionFolder(sessionId, dir), 'context.json'), sessionId, tenantId, context);
}

// --- one-time migration from the single mixed file ------------------------------

interface LegacyFile {
  tenantId?: string;
  updatedAt?: string;
  campaign?: {
    brief?: { findings?: { aspect: string; text: string; source: string }[]; summary?: string };
    campaign?: (Partial<CampaignObject> & { segmentationLogic?: string; guardrails?: string; measurement?: string; everyoneElse?: { approach: 'journey' | 'none'; why?: string; journey?: BpStep[] } | null }) | null;
    buckets?: {
      id: string;
      name: string;
      priority: number;
      rule: BpAudienceGroup[];
      holdoutPct?: number;
      journey: BpStep[] | null;
      behaviour?: string;
      thesis?: string;
      evidence?: string;
      evidenceNotes?: string;
      metric?: string;
      sql?: string;
      size?: number;
      sizeError?: string;
    }[];
  };
}

/** Splits an old mixed plan file into the two stores. Pure, exported for tests. */
export function splitLegacy(file: LegacyFile): { campaign: CampaignObject; context: CampaignContext } {
  const pf = file.campaign ?? {};
  const shell = pf.campaign ?? null;
  const at = file.updatedAt ?? new Date().toISOString();
  const entries: ContextEntry[] = [];
  const add = (e: Omit<ContextEntry, 'id' | 'at'>) => entries.push({ id: `c${entries.length + 1}`, at, ...e });
  const src = (s: string): ContextEntry['source'] => (s === 'manager' || s === 'data' || s === 'assumption' ? s : 'agent');
  for (const f of pf.brief?.findings ?? []) add({ kind: 'brief', topic: f.aspect, text: f.text, source: src(f.source) });
  if (pf.brief?.summary) add({ kind: 'brief', topic: 'Summary', text: pf.brief.summary, source: 'agent' });
  if (shell?.segmentationLogic) add({ kind: 'note', topic: 'segmentation', text: shell.segmentationLogic, source: 'agent' });
  if (shell?.measurement) add({ kind: 'note', topic: 'measurement', text: shell.measurement, source: 'agent' });
  if (shell?.guardrails) add({ kind: 'note', topic: 'guardrails', text: shell.guardrails, source: 'agent' });
  if (shell?.everyoneElse?.why) add({ kind: 'note', topic: 'everyone_else', text: shell.everyoneElse.why, source: 'agent' });
  const buckets: CampaignBucket[] = (pf.buckets ?? []).map((b) => {
    if (b.behaviour) add({ kind: 'bucket', bucketId: b.id, topic: 'behaviour', text: b.behaviour, source: 'agent' });
    if (b.thesis) add({ kind: 'bucket', bucketId: b.id, topic: 'rationale', text: b.thesis, source: 'agent' });
    if (b.evidence || b.evidenceNotes) add({ kind: 'bucket', bucketId: b.id, topic: 'evidence', text: b.evidenceNotes ?? '', source: 'agent', data: { level: b.evidence ?? 'hypothesis' } });
    if (b.metric) add({ kind: 'bucket', bucketId: b.id, topic: 'metric', text: b.metric, source: 'agent' });
    if (b.sql || b.size !== undefined || b.sizeError)
      add({ kind: 'sizing', bucketId: b.id, topic: 'size', text: '', source: 'data', data: { ...(b.sql ? { sql: b.sql } : {}), ...(b.size !== undefined ? { size: b.size } : {}), ...(b.sizeError ? { error: b.sizeError } : {}) } });
    return { id: b.id, name: b.name, priority: b.priority, rule: b.rule ?? [], ...(b.holdoutPct !== undefined ? { holdoutPct: b.holdoutPct } : {}), journey: b.journey ?? null };
  });
  return {
    campaign: {
      ...(shell?.name ? { name: shell.name } : {}),
      ...(shell?.description ? { description: shell.description } : {}),
      goal: shell?.goal ?? null,
      entry: shell?.entry ?? null,
      membership: shell?.membership ?? null,
      buckets,
      everyoneElse: shell?.everyoneElse ? { approach: shell.everyoneElse.approach, ...(shell.everyoneElse.journey ? { journey: shell.everyoneElse.journey } : {}) } : null,
    },
    context: { entries },
  };
}

function migrateLegacy(sessionId: string, dir: string): void {
  const folder = sessionFolder(sessionId, dir);
  const legacy = join(dir, `${sessionId}.json`);
  if (existsSync(folder) || !existsSync(legacy)) return;
  try {
    const file = JSON.parse(readFileSync(legacy, 'utf8')) as LegacyFile;
    const { campaign, context } = splitLegacy(file);
    const tenantId = file.tenantId ?? '';
    saveCampaignObject(sessionId, tenantId, campaign, dir);
    saveContext(sessionId, tenantId, context, dir);
    unlinkSync(legacy);
  } catch (e) {
    console.error(`[campaign] could not migrate ${sessionId}: ${(e as Error).message}`);
  }
}

// --- the conversation, per campaign -----------------------------------------------
//
// <CAMPAIGN_DIR>/<sessionId>/chat.json — the chat that built the campaign
// (messages, questions, flags, timeline, last-change markers), so a campaign
// reopens from the Campaigns page exactly as it was left. Separate from the
// campaign object and the context; never read by the engine.

export function loadChat(sessionId: string, dir = campaignDir()): unknown | null {
  return readStamped<unknown>(join(sessionFolder(sessionId, dir), 'chat.json'))?.body ?? null;
}

/**
 * Clears an item's chat (2026-12-03): the conversation is archived beside it (chat-archive-<time>.json), never deleted,
 * and the chat starts empty. The campaign and its context are untouched: the agent rebuilds from them every turn.
 */
export function clearChat(sessionId: string, tenantId: string, dir = campaignDir()): void {
  const f = join(sessionFolder(sessionId, dir), 'chat.json');
  if (existsSync(f)) renameSync(f, join(sessionFolder(sessionId, dir), `chat-archive-${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
  writeStamped(f, sessionId, tenantId, null);
}

export function saveChat(sessionId: string, tenantId: string, chat: unknown, dir = campaignDir()): void {
  writeStamped(join(sessionFolder(sessionId, dir), 'chat.json'), sessionId, tenantId, chat);
}

/** Who submitted a campaign for execution, and when. Once present, the campaign is locked. */
export interface Submission {
  at: string;
  by: string;
  /** The dates it was submitted to run between (YYYY-MM-DD). */
  startDate?: string;
  endDate?: string;
}

export function loadSubmission(sessionId: string, dir = campaignDir()): Submission | null {
  try {
    return readStamped<Submission>(join(sessionFolder(sessionId, dir), 'submission.json'))?.body ?? null;
  } catch {
    return null;
  }
}

/** Marks a campaign "Submitted for execution". From then on nothing may change it. */
export function submitCampaign(sessionId: string, tenantId: string, by: string, dates?: { startDate: string; endDate?: string }, dir = campaignDir()): Submission {
  if (loadSubmission(sessionId, dir)) throw new Error('This campaign was already submitted for execution.');
  const sub: Submission = { at: new Date().toISOString(), by, ...(dates ? { startDate: dates.startDate, ...(dates.endDate ? { endDate: dates.endDate } : {}) } : {}) };
  writeStamped(join(sessionFolder(sessionId, dir), 'submission.json'), sessionId, tenantId, sub);
  return sub;
}

/** What the engine runs (engine.json), frozen at submit. */
export function saveEngineCampaign(sessionId: string, tenantId: string, engine: unknown, dir = campaignDir()): void {
  writeStamped(join(sessionFolder(sessionId, dir), 'engine.json'), sessionId, tenantId, engine);
}

export function loadEngineCampaign(sessionId: string, dir = campaignDir()): unknown | null {
  try {
    return readStamped<unknown>(join(sessionFolder(sessionId, dir), 'engine.json'))?.body ?? null;
  } catch {
    return null;
  }
}

export const LOCKED = 'This campaign was submitted for execution and is locked. Stop it first to change it.';

/** A campaign stopped (taken back from execution): who stopped it, when, and the submission it ended. */
export interface Withdrawal {
  at: string;
  by: string;
  submittedAt: string;
  submittedBy: string;
}

export function loadWithdrawals(sessionId: string, dir = campaignDir()): Withdrawal[] {
  try {
    return readStamped<Withdrawal[]>(join(sessionFolder(sessionId, dir), 'withdrawals.json'))?.body ?? [];
  } catch {
    return [];
  }
}

/**
 * Stops a submitted campaign: it goes back to Ready, editable, and can be
 * submitted again later. Customers' progress is not held (this is a stop, not
 * a pause). Every stop is kept, with who and when.
 */
export function withdrawCampaign(sessionId: string, tenantId: string, by: string, dir = campaignDir()): Withdrawal {
  const sub = loadSubmission(sessionId, dir);
  if (!sub) throw new Error('This campaign is not submitted, so there is nothing to stop.');
  const w: Withdrawal = { at: new Date().toISOString(), by, submittedAt: sub.at, submittedBy: sub.by };
  writeStamped(join(sessionFolder(sessionId, dir), 'withdrawals.json'), sessionId, tenantId, [...loadWithdrawals(sessionId, dir), w]);
  unlinkSync(join(sessionFolder(sessionId, dir), 'submission.json'));
  return w;
}

/**
 * A new editable draft from an existing campaign (any status), same bank:
 * the campaign object, its context (the designer's notes and reasoning) and
 * the chat, with a note that it is a copy. Not copied: submission, withdrawals
 * and versions; the copy starts fresh.
 */
export function copyCampaign(fromId: string, tenantId: string, name?: string, dir = campaignDir()): { sessionId: string; name: string } {
  const from = sessionFolder(fromId, dir);
  if (!existsSync(from)) throw new Error('No such campaign.');
  const camp = readStamped<CampaignObject>(join(from, 'campaign.json'));
  const chat = readStamped<{ turns?: unknown[]; [k: string]: unknown }>(join(from, 'chat.json'));
  const owner = camp?.tenantId || chat?.tenantId;
  if (owner !== tenantId) throw new Error('This campaign belongs to another bank.');
  if (!camp?.body) throw new Error('This campaign has nothing built to copy yet.');
  const sessionId = `cv-${Date.now().toString(36)}`;
  const original = camp.body.name || 'the original campaign';
  const newName = (name ?? '').trim() || `Copy of ${original}`;
  saveCampaignObject(sessionId, tenantId, { ...camp.body, name: newName }, dir);
  const ctx = readStamped<CampaignContext>(join(from, 'context.json'));
  if (ctx?.body) saveContext(sessionId, tenantId, ctx.body, dir);
  if (chat?.body) {
    const note = { role: 'assistant', content: `This is a copy of "${original}" (${fromId}), named "${newName}". The original is unchanged; everything from here on changes only this copy.` };
    writeStamped(join(sessionFolder(sessionId, dir), 'chat.json'), sessionId, tenantId, { ...chat.body, sessionId, tenantId, turns: [...(chat.body.turns ?? []), note], changed: [] });
  }
  return { sessionId, name: newName };
}

/** A deleted campaign: its bank and when it was deleted, from the newest copy in .deleted/. */
export function findDeleted(sessionId: string, dir = campaignDir()): { tenantId: string; deletedAt: string } | null {
  sessionFolder(sessionId, dir); // validates the id
  const bin = join(dir, '.deleted');
  if (!existsSync(bin)) return null;
  const hit = readdirSync(bin)
    .filter((n) => n.startsWith(`${sessionId}-`) && /^\d+$/.test(n.slice(sessionId.length + 1)))
    .sort()
    .pop();
  if (!hit) return null;
  const folder = join(bin, hit);
  const tenantId = readStamped<unknown>(join(folder, 'campaign.json'))?.tenantId || readStamped<unknown>(join(folder, 'chat.json'))?.tenantId || '';
  return { tenantId, deletedAt: new Date(Number(hit.slice(sessionId.length + 1))).toISOString() };
}

/**
 * Deletes a campaign from the Campaigns page. The folder is moved into
 * `.deleted/` (not erased), so a mistaken delete can still be recovered by hand.
 * Refuses a campaign that belongs to another bank.
 */
export function deleteCampaign(sessionId: string, tenantId: string, dir = campaignDir()): void {
  const folder = sessionFolder(sessionId, dir);
  if (!existsSync(folder)) throw new Error('No such campaign.');
  const owner = readStamped<unknown>(join(folder, 'campaign.json'))?.tenantId || readStamped<unknown>(join(folder, 'chat.json'))?.tenantId;
  if (owner && owner !== tenantId) throw new Error('This campaign belongs to another bank.');
  if (loadSubmission(sessionId, dir)) throw new Error(LOCKED);
  const bin = join(dir, '.deleted');
  mkdirSync(bin, { recursive: true });
  renameSync(folder, join(bin, `${sessionId}-${Date.now()}`));
}

export interface CampaignSummary {
  sessionId: string;
  tenantId: string;
  name: string;
  ask: string;
  built: boolean;
  buckets: number;
  messages: number;
  membership: 'one-time' | 'recurring' | null;
  refresh?: string;
  /** What it is for (usage, activation, adoption, churn, other). */
  intent: string;
  version: number;
  updatedAt: string;
  submitted?: Submission;
  schedule?: { startDate: string; endDate?: string } | null;
  /** Flow (always on) or campaign (one-time). */
  kind: CampaignKind;
  /** Which card logos it is for; null = not decided yet. */
  scope: { logos: string[] } | { all: true } | null;
  /** A flow converted from a campaign: which one. */
  origin?: { fromId: string; fromName: string };
  /** A campaign that became flows: which ones. */
  convertedTo?: { toId: string; toName: string }[];
  /** Where it is: draft · scheduled · active (a flow: live) · ended (campaigns) · stopped (flows). Not submitted = draft. */
  state: 'draft' | 'scheduled' | 'active' | 'ended' | 'stopped';
  /** The designer has finished building it (no unbuilt changes). Part of whether a draft can be submitted. */
  designed: boolean;
  /** In experiment mode: a control group or an A/B test (2026-12-02). Cleared by rolling it out to everyone. */
  testing?: boolean;
}

/** Every saved campaign for a bank, newest first: what the Campaigns page shows. */
export function listCampaigns(tenantId: string, dir = campaignDir()): CampaignSummary[] {
  if (!existsSync(dir)) return [];
  const out: CampaignSummary[] = [];
  for (const name of readdirSync(dir)) {
    const folder = join(dir, name);
    if (!SESSION_ID.test(name) || !statSync(folder).isDirectory()) continue;
    const camp = readStamped<CampaignObject>(join(folder, 'campaign.json'));
    const chat = readStamped<{ turns?: { role: string; content: string; auto?: boolean }[]; lastBuilt?: boolean; state?: { flags?: { campaignBuilt?: boolean } } }>(join(folder, 'chat.json'));
    const tid = camp?.tenantId || chat?.tenantId;
    if (tid !== tenantId) continue;
    const c = camp?.body;
    let messages = 0;
    const count = (steps: BpStep[] | null | undefined) =>
      (steps ?? []).forEach((s) => {
        const r = s as unknown as { kind?: string; arms?: { steps?: BpStep[] }[]; paths?: { steps?: BpStep[] }[]; yes?: BpStep[]; no?: BpStep[] };
        if (r.kind === 'send') messages++;
        r.arms?.forEach((a) => count(a.steps));
        r.paths?.forEach((p) => count(p.steps));
        count(r.yes);
        count(r.no);
      });
    c?.buckets.forEach((b) => count(b.journey));
    count(c?.everyoneElse?.journey);
    let version = 0;
    try {
      const idx = JSON.parse(readFileSync(join(folder, 'versions', 'index.json'), 'utf8')) as { n: number }[];
      version = idx.length ? idx[idx.length - 1].n : 0;
    } catch {
      /* no versions yet */
    }
    const firstAsk = chat?.body?.turns?.find((t) => t.role === 'user' && !t.auto)?.content ?? '';
    out.push({
      sessionId: name,
      tenantId,
      name: c?.name || (firstAsk ? firstAsk.slice(0, 60) : 'Untitled campaign'),
      ask: firstAsk.slice(0, 160),
      // Built if the chat says so, or if it has versions (only a built campaign is versioned).
      built: !!chat?.body?.state?.flags?.campaignBuilt || version > 0,
      buckets: c?.buckets.length ?? 0,
      messages,
      membership: c?.membership ? (c.membership.type === 'open' ? 'recurring' : 'one-time') : null,
      // What it is for (Smart Engage 2.0); campaigns from before intents read as "other".
      intent: c?.intent ?? 'other',
      ...(c?.membership?.type === 'open' ? { refresh: c.membership.refresh ?? 'weekly' } : {}),
      version,
      updatedAt: [camp?.updatedAt, chat?.updatedAt].filter(Boolean).sort().pop() ?? '',
      ...(loadSubmission(name, dir) ? { submitted: loadSubmission(name, dir)! } : {}),
      ...(c?.schedule ? { schedule: c.schedule } : {}),
      kind: kindOf(c),
      scope: c?.scope ?? null,
      // Items saved before the flag existed are worked out the same way.
      ...((c?.testing ?? isTesting(c)) ? { testing: true } : {}),
      // Campaigns are the sandbox: a flow converted from one says where it came from, and the campaign which flows it became.
      ...(c?.origin ? { origin: { fromId: c.origin.fromId, fromName: c.origin.fromName } } : {}),
      ...(() => {
        try {
          const p = join(folder, 'conversions.json');
          const list = existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { toId: string; toName: string }[]) : [];
          return list.length ? { convertedTo: list.map(({ toId, toName }) => ({ toId, toName })) } : {};
        } catch {
          return {};
        }
      })(),
      state: (() => {
        const sub = loadSubmission(name, dir);
        if (sub) {
          const st = submittedStage(sub);
          return st === 'submitted' ? 'active' : st;
        }
        // A flow that was live and was stopped stays "Stopped" until it goes live again. A stopped campaign is a draft again.
        return kindOf(c) === 'flow' && loadWithdrawals(name, dir).length ? 'stopped' : 'draft';
      })(),
      designed: !!(chat?.body?.lastBuilt || chat?.body?.state?.flags?.campaignBuilt),
    });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
