// SSE client for the v2 agent endpoint.
import { apiUrl } from '../api';
import type { AgentResponse, AgentState, CampaignContext, CampaignObject, Focus, TimelineEntry, V2Event, VersionEntry } from './types';
import { getFresh, peek } from '../swr';
import type { DirectOp } from './EditPopover';

export interface AgentStreamBody {
  sessionId: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  tenantId: string;
  knowledge?: unknown;
  state: AgentState | null;
  answers?: Record<string, string>;
  /** Question ids the manager skipped: the agent assumes and says so. */
  skipped?: string[];
  /** The block on the canvas this message is about. */
  focus?: Focus | null;
  /** An app-started repair turn. */
  repair?: boolean;
  /** A new campaign's intent (and product), stored by the server on the first turn. */
  intent?: { intent: string; productId?: string; kind?: 'flow' | 'campaign' } | null;
}

export async function runAgentStream(
  body: AgentStreamBody,
  handlers: { onEvent: (e: V2Event) => void; onResult: (r: AgentResponse) => void; onError: (m: string) => void },
  signal?: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(apiUrl('/api/agent/stream'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    handlers.onError((e as Error).name === 'AbortError' ? 'Cancelled.' : (e as Error).message);
    return;
  }
  if (!res.ok || !res.body) {
    const txt = await res.text().catch(() => '');
    handlers.onError(`Request failed (${res.status}). ${txt.slice(0, 200)}`);
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminal = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (frame.startsWith(':')) continue;
        const ev = frame.split('\n').find((l) => l.startsWith('event:'))?.slice(6).trim();
        const data = frame.split('\n').find((l) => l.startsWith('data:'));
        if (!data) continue;
        let payload: unknown;
        try {
          payload = JSON.parse(data.slice(5).trim());
        } catch {
          continue;
        }
        if (ev === 'event') handlers.onEvent(payload as V2Event);
        else if (ev === 'result') {
          terminal = true;
          handlers.onResult(payload as AgentResponse);
        } else if (ev === 'error') {
          terminal = true;
          handlers.onError((payload as { error: string }).error);
        }
      }
    }
    if (!terminal) handlers.onError('The connection closed before the run finished.');
  } catch (e) {
    handlers.onError((e as Error).name === 'AbortError' ? 'Cancelled.' : (e as Error).message);
  }
}

export interface Stores {
  campaign: CampaignObject | null;
  context: CampaignContext | null;
}

/** Submitted for execution: who and when. A submitted campaign is locked. */
export interface Submission {
  at: string;
  by: string;
  startDate?: string;
  endDate?: string;
}

/** A campaign stopped: back to Ready (customers' progress is not kept). */
export interface Withdrawal {
  at: string;
  by: string;
}

export async function submitCampaignApi(sessionId: string, tenantId: string, startDate: string, endDate: string): Promise<{ ok: boolean; submission?: Submission; error?: string }> {
  const res = await fetch(apiUrl('/api/campaign/submit'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, tenantId, startDate, endDate }) });
  return (await res.json().catch(() => ({ ok: false, error: 'Could not reach the server.' }))) as { ok: boolean; submission?: Submission; error?: string };
}

export async function copyCampaign(sessionId: string, tenantId: string): Promise<{ ok: boolean; sessionId?: string; name?: string; error?: string }> {
  const res = await fetch(apiUrl('/api/campaign/copy'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, tenantId }) });
  return (await res.json().catch(() => ({ ok: false, error: 'Could not reach the server.' }))) as { ok: boolean; sessionId?: string; name?: string; error?: string };
}

/** A campaign that has run becomes a new always-on flow; the campaign is unchanged. `brief` is the first message for the flow designer. */
export async function convertToFlowApi(
  sessionId: string,
  tenantId: string,
  name: string,
  note: string,
): Promise<{ ok: boolean; sessionId?: string; name?: string; brief?: string; intent?: string | null; productId?: string | null; error?: string }> {
  const res = await fetch(apiUrl('/api/campaign/convert'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, tenantId, name, note }) });
  return (await res.json().catch(() => ({ ok: false, error: 'Could not reach the server.' }))) as { ok: boolean; sessionId?: string; error?: string };
}

export async function withdrawCampaign(sessionId: string, tenantId: string): Promise<{ ok: boolean; withdrawal?: Withdrawal; error?: string }> {
  const res = await fetch(apiUrl('/api/campaign/withdraw'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, tenantId }) });
  return (await res.json().catch(() => ({ ok: false, error: 'Could not reach the server.' }))) as { ok: boolean; withdrawal?: Withdrawal; error?: string };
}

/** A personal field usable in messages, with a typical value (for previews) and the longest. */
export interface FieldSampleView {
  key: string;
  label: string;
  sample: string;
  longest: string;
}

export async function fetchFields(tenantId: string): Promise<FieldSampleView[]> {
  const res = await fetch(apiUrl(`/api/fields?tenantId=${encodeURIComponent(tenantId)}`)).catch(() => null);
  if (!res?.ok) return [];
  return (((await res.json().catch(() => ({}))) as { fields?: FieldSampleView[] }).fields ?? []);
}

/** An offer on the bank's incentive menu, as the canvas needs it. */
export interface Offer {
  id: string;
  label: string;
  offerLine: string;
  terms: string;
  size: 'small' | 'big';
}

export async function fetchOffers(tenantId: string): Promise<Offer[]> {
  const res = await fetch(apiUrl(`/api/incentives?tenantId=${encodeURIComponent(tenantId)}`)).catch(() => null);
  if (!res?.ok) return [];
  return (((await res.json().catch(() => ({}))) as { incentives?: Offer[] }).incentives ?? []);
}

/** One offer, costed (mirrors server/costModel.ts). */
export interface FunnelStepView {
  name: string;
  count: number | null;
  source: 'bank' | 'designer' | 'code';
  rate?: number;
  why?: string;
}

export interface CostLineView {
  bucketId: string;
  bucketName: string;
  step: string;
  stepId: string;
  incentiveId: string;
  incentiveLabel: string;
  customers: number | null;
  qualified: number | null;
  opens: { rate: number; why: string } | null;
  converts: { rate: number; why: string } | null;
  steps: FunnelStepView[];
  avgReward: number;
  avgRewardSource: string;
  maxPerCustomer: number;
  expected: number | null;
  max: number | null;
  equations: { expected: string; max: string };
  confidence: 'high' | 'medium' | 'low';
  engineOnly: string[];
  route: string | null;
  routeKey: string;
}

export interface CostReportView {
  mode: 'totals' | 'perThousand' | 'none';
  lines: CostLineView[];
  buckets: { bucketId: string; name: string; expected: number; max: number }[];
  total: { expected: number; max: number; maxWithCap: number };
  budgetCap: number | null;
  notes: string[];
  routes: { bucketId: string; stepId: string; label: string; size: number | null; otherwise?: boolean }[];
  /** Flows only: what it costs a month (from how many people join), and the first month (everyone already eligible joins then). */
  monthly?: { expected: number; max: number; joinersPerMonth: number; firstMonth: { expected: number; max: number }; partial: string[] };
}

export async function fetchCost(sessionId: string, tenantId: string): Promise<CostReportView | null> {
  const res = await fetch(apiUrl(`/api/campaign/cost?${new URLSearchParams({ sessionId, tenantId })}`)).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json().catch(() => null)) as CostReportView | null) ?? null;
}

/** A bucket's saved sizing query, run again now against the bank's warehouse. */
export interface SizingRun {
  ok: boolean;
  error?: string;
  sql?: string;
  size?: number;
  savedSize?: number | null;
  columns?: string[];
  rows?: Record<string, unknown>[];
  ms?: number;
  dataAsOf?: string | null;
}

export async function runBucketSizing(sessionId: string, tenantId: string, bucketId: string): Promise<SizingRun> {
  const q = new URLSearchParams({ sessionId, tenantId, bucketId });
  const res = await fetch(apiUrl(`/api/campaign/sizing?${q}`)).catch(() => null);
  return ((await res?.json().catch(() => null)) ?? { ok: false, error: 'Could not reach the server.' }) as SizingRun;
}

/** The campaign object and its context, as this chat has them on file on the server. */
/** A flow this campaign was converted into. */
export interface ConversionView {
  toId: string;
  toName: string;
  note?: string;
  by: string;
  at: string;
}

type StoresBody = Partial<Stores> & { submission?: Submission | null; lastWithdrawal?: Withdrawal | null; conversions?: ConversionView[] };
export const storesPath = (sessionId: string) => `/api/campaign?sessionId=${encodeURIComponent(sessionId)}`;
/** What the item page showed last time (swr.ts), so it opens at once. */
export function peekStores(sessionId: string): { stores: Stores; submission: Submission | null; lastWithdrawal: Withdrawal | null } | null {
  const b = peek<StoresBody>(storesPath(sessionId));
  return b && (b.campaign || b.context) ? { stores: { campaign: b.campaign ?? null, context: b.context ?? null }, submission: b.submission ?? null, lastWithdrawal: b.lastWithdrawal ?? null } : null;
}
export async function fetchStores(sessionId: string): Promise<Stores & { submission: Submission | null; lastWithdrawal: Withdrawal | null; conversions: ConversionView[] }> {
  const body = (await getFresh<StoresBody>(storesPath(sessionId)).catch(() => ({}) as StoresBody)) ?? {};
  return { campaign: body.campaign ?? null, context: body.context ?? null, submission: body.submission ?? null, lastWithdrawal: body.lastWithdrawal ?? null, conversions: body.conversions ?? [] };
}

export interface EditResult {
  ok: boolean;
  error?: string;
  campaign?: CampaignObject;
  context?: CampaignContext;
  version?: VersionEntry;
  timeline?: TimelineEntry;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json().catch(() => ({ ok: false, error: `Request failed (${res.status})` }))) as T;
}

/** A direct edit from the canvas: saved and rebuilt by code, no agent. */
export const directEdit = (sessionId: string, tenantId: string, op: DirectOp) => postJson<EditResult>('/api/campaign/edit', { sessionId, tenantId, op });

/** Restores an old version as a new one. */
export const restoreVersion = (sessionId: string, tenantId: string, n: number) => postJson<EditResult>('/api/campaign/restore', { sessionId, tenantId, n });

export async function listVersions(sessionId: string): Promise<VersionEntry[]> {
  const res = await fetch(apiUrl(`/api/campaign/versions?sessionId=${encodeURIComponent(sessionId)}`));
  if (!res.ok) return [];
  return ((await res.json()) as { versions?: VersionEntry[] }).versions ?? [];
}

export async function getVersion(sessionId: string, n: number): Promise<(VersionEntry & { campaign: CampaignObject }) | null> {
  const res = await fetch(apiUrl(`/api/campaign/version?sessionId=${encodeURIComponent(sessionId)}&n=${n}`));
  if (!res.ok) return null;
  return ((await res.json()) as { version?: VersionEntry & { campaign: CampaignObject } }).version ?? null;
}

/** Hard problems in the saved campaign (unusable links, broken splits, …). */
export async function fetchProblems(sessionId: string, tenantId: string): Promise<string[]> {
  const res = await fetch(apiUrl(`/api/campaign/problems?sessionId=${encodeURIComponent(sessionId)}&tenantId=${encodeURIComponent(tenantId)}`));
  if (!res.ok) return [];
  return ((await res.json()) as { problems?: string[] }).problems ?? [];
}

/** A card logo (card product) of the bank, as the Card logos page and the scope chips show it. */
export interface LogoView {
  logo_id: string;
  /** The bank's own 3-digit logo number (2026-12-03). */
  logo_code?: string;
  name: string;
  /** Retired by the bank: kept for what uses it, not offered for anything new. */
  status?: 'retired';
  tier: string;
  network: string;
  joining_fee: number;
  annual_fee: number;
  fee_waiver: string;
  rewards_rule: string;
  key_benefits: string[];
  launch_date: string;
  /** Product type: absent is a credit card; 'savings' and 'debit_card' since 2026-12-02. */
  line?: 'credit_card' | 'savings' | 'debit_card';
  min_balance?: number;
  interest_rate?: number;
  debit_card?: string;
  account?: string;
  /** Held (cards, accounts or debit cards) and active (activated, or operative accounts). */
  cards?: number;
  activated?: number;
}

export async function fetchLogos(tenantId: string): Promise<LogoView[]> {
  return (await getFresh<{ logos?: LogoView[] }>(logosPath(tenantId))).logos ?? [];
}
const logosPath = (tenantId: string) => `/api/logos?tenantId=${encodeURIComponent(tenantId)}`;
/** The products shown last time (swr.ts), or null. */
export const peekLogos = (tenantId: string): LogoView[] | null => peek<{ logos?: LogoView[] }>(logosPath(tenantId))?.logos ?? null;

/** The target over the last 13 weeks: a campaign's cohort size, a flow's weekly inflow. */
export interface TrendView {
  measure: 'cohort' | 'inflow';
  points: { week: string; count: number }[];
  partial: string[];
  dataAsOf: string;
}

export async function fetchTrend(sessionId: string, tenantId: string): Promise<TrendView | null> {
  try {
    const res = await fetch(apiUrl(`/api/campaign/trend?sessionId=${encodeURIComponent(sessionId)}&tenantId=${encodeURIComponent(tenantId)}`));
    const body = (await res.json()) as TrendView | { error: string };
    return 'points' in body ? body : null;
  } catch {
    return null;
  }
}

/** "ACE · ELITE+" or "All cards": short logo names, without the bank's prefix. */
export const shortLogoName = (name: string) => name.replace(/^(YES BANK|YES|IndusInd Bank|IndusInd)\s+/i, '').replace(/\s+IndusInd Bank$/i, '').trim() || name;
export function scopeNames(scope: { logos: string[] } | { all: true } | null | undefined, logos: LogoView[]): string[] | null {
  if (!scope) return null;
  if ('all' in scope) return ['All cards'];
  return scope.logos.map((id) => shortLogoName(logos.find((l) => l.logo_id === id)?.name ?? id));
}
