// The page agents' API: chats (streamed turns) and dashboards.
import { getFresh, peek } from '../swr';
import { apiUrl } from '../api';

export type Tab = 'benefits' | 'offers' | 'flows' | 'campaigns' | 'offerings' | 'links' | 'knowledge' | 'catalogue' | 'events' | 'cohorts' | 'budgets';
export type ChartType = 'line' | 'bar' | 'funnel' | 'number';
export interface TabChart {
  id: string;
  title: string;
  question: string;
  type: ChartType;
  sql: string;
  unit?: '%' | 'count' | '₹';
}
export interface ChartResult {
  rows: Record<string, unknown>[];
  error?: string;
}
export interface QueryRecord {
  id: string;
  purpose: string;
  sql: string;
  columns?: string[];
  rows?: Record<string, unknown>[];
  error?: string;
}
export interface DraftRecord {
  kind: 'benefit' | 'offer' | 'flow' | 'campaign';
  id: string;
  name: string;
  state: 'saved' | 'building' | 'failed';
  note?: string;
  replaces?: string;
  copyOf?: string;
}
export interface ChangeCard {
  id: string;
  tab: string;
  itemId: string;
  itemName: string;
  summary: string;
  before: unknown;
  after: unknown;
  usedBy?: string[];
}
export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  at: string;
  queries?: QueryRecord[];
  charts?: { chart: TabChart; result: ChartResult }[];
  drafts?: DraftRecord[];
  dashboards?: { id: string; title: string; action: 'created' | 'updated' }[];
  changes?: ChangeCard[];
  failed?: boolean;
}
export interface AnalystChat {
  id: string;
  tab: Tab;
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
}
export interface Dashboard {
  id: string;
  tab: Tab;
  title: string;
  description: string;
  charts: TabChart[];
  updatedAt: string;
  lastRun?: { at: string; results: Record<string, ChartResult>; summary?: string; insights?: Record<string, string> };
}

/** The page tab for a sidebar page. */
export const TAB_OF: Record<string, Tab | undefined> = { benefits: 'benefits', offers: 'offers', flows: 'flows', designer: 'campaigns', products: 'offerings', links: 'links', knowledge: 'knowledge', logos: 'catalogue' , events: 'events', cohorts: 'cohorts', budgets: 'budgets' };
export const TAB_NOUN: Record<Tab, string> = { benefits: 'benefits', offers: 'offers', flows: 'journeys', campaigns: 'campaigns', offerings: 'cross-sell catalogue', links: 'links', knowledge: 'knowledge base', catalogue: 'products' , events: 'events', cohorts: 'cohorts', budgets: 'budgets' };
export const TAB_TITLE: Record<Tab, string> = { benefits: 'Benefits', offers: 'Offers', flows: 'Journeys', campaigns: 'Campaigns', offerings: 'Cross-sell catalogue', links: 'Links', knowledge: 'Knowledge Base', catalogue: 'Accounts & cards' , events: 'Events', cohorts: 'Cohorts', budgets: 'Budgets' };

async function getJson<T>(path: string): Promise<T> {
  const body = (await getFresh<T & { error?: string }>(path).catch(() => ({}) as T & { error?: string })) ?? ({} as T & { error?: string });
  if (body.error) throw new Error(body.error);
  return body;
}
/** A dashboard as saved last time it was fetched (swr.ts), or null. */
export const peekDashboard = (tenantId: string, tab: Tab, id: string): Dashboard | null =>
  peek<{ dashboard?: Dashboard }>(`/api/dashboard?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}&id=${encodeURIComponent(id)}`)?.dashboard ?? null;
/** The dashboards shown last time (swr.ts), or null. */
export const peekDashboards = (tenantId: string, tab: Tab): Dashboard[] | null => peek<{ dashboards?: Dashboard[] }>(`/api/dashboards?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}`)?.dashboards ?? null;

export const fetchChats = (tenantId: string, tab: Tab) => getJson<{ chats: { id: string; title: string; updatedAt: string }[]; starters: string[] }>(`/api/analyst/chats?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}`);
export const fetchChat = (tenantId: string, tab: Tab, chatId: string) => getJson<{ chat: AnalystChat }>(`/api/analyst/chat?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}&chatId=${encodeURIComponent(chatId)}`).then((r) => r.chat);
export async function undoChange(tenantId: string, tab: Tab, changeId: string): Promise<void> {
  const res = await fetch(apiUrl('/api/analyst/undo'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId, tab, changeId }) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not undo it.');
}
export interface Version {
  n: number;
  at: string;
  by: string;
  summary: string;
  changeId?: string;
  item: unknown;
}
export const fetchVersions = (tenantId: string, tab: Tab, itemId: string) => getJson<{ versions: Version[] }>(`/api/changes?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}&itemId=${encodeURIComponent(itemId)}`).then((r) => r.versions);
export async function restoreVersion(tenantId: string, tab: Tab, itemId: string, n: number): Promise<void> {
  const res = await fetch(apiUrl('/api/changes/restore'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId, tab, itemId, n }) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not restore it.');
}
export async function deleteChat(tenantId: string, tab: Tab, chatId: string): Promise<void> {
  const res = await fetch(apiUrl(`/api/analyst/chat?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}&chatId=${encodeURIComponent(chatId)}`), { method: 'DELETE' });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not delete it. Try again.');
}
export const fetchDashboards = (tenantId: string, tab: Tab) => getJson<{ dashboards: Dashboard[] }>(`/api/dashboards?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}`).then((r) => r.dashboards);
export const fetchDashboard = (tenantId: string, tab: Tab, id: string, refresh = false) =>
  getJson<{ dashboard: Dashboard }>(`/api/dashboard?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}&id=${encodeURIComponent(id)}${refresh ? '&refresh=1' : ''}`).then((r) => r.dashboard);
export async function deleteDashboard(tenantId: string, tab: Tab, id: string): Promise<void> {
  const res = await fetch(apiUrl(`/api/dashboard?tenantId=${encodeURIComponent(tenantId)}&tab=${tab}&id=${encodeURIComponent(id)}`), { method: 'DELETE' });
  if (!res.ok) throw new Error('Could not delete it. Try again.');
}

export interface TurnHandlers {
  chat: (id: string) => void;
  text: (t: string) => void;
  step: (label: string) => void;
  query: (q: QueryRecord) => void;
  chart: (c: { chart: TabChart; result: ChartResult }) => void;
  draft: (d: DraftRecord) => void;
  dashboard: (d: { id: string; title: string; action: 'created' | 'updated' }) => void;
  change: (c: ChangeCard) => void;
}

/** One streamed turn. Resolves with the whole chat once the answer is in. */
export async function runAnalystTurn(tenantId: string, tab: Tab, chatId: string | null, text: string, on: TurnHandlers, signal?: AbortSignal, focus?: { id: string; label: string } | null): Promise<AnalystChat> {
  const res = await fetch(apiUrl('/api/analyst/turn'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId, tab, chatId, text, ...(focus ? { focus } : {}) }), signal });
  if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status}).`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = frame.split('\n').find((l) => l.startsWith('event:'))?.slice(6).trim();
      const data = frame.split('\n').find((l) => l.startsWith('data:'));
      if (!data) continue;
      const p = JSON.parse(data.slice(5));
      if (ev === 'event') {
        if (p.type === 'chat') on.chat(p.id);
        else if (p.type === 'text') on.text(p.text);
        else if (p.type === 'step') on.step(p.label);
        else if (p.type === 'query') on.query(p.query);
        else if (p.type === 'chart') on.chart({ chart: p.chart, result: p.result });
        else if (p.type === 'draft') on.draft(p.draft);
        else if (p.type === 'dashboard') on.dashboard({ id: p.id, title: p.title, action: p.action });
        else if (p.type === 'change') on.change(p.change);
      } else if (ev === 'result') return p as AnalystChat;
      else if (ev === 'error') throw new Error(p.error);
    }
  }
  throw new Error('The connection closed before the agent answered. Try again.');
}

/** Opens the page's agent with a question typed in (from a button elsewhere on the page). */
export const askAgent = (tab: Tab, text: string, send = false) => window.dispatchEvent(new CustomEvent('agent:ask', { detail: { tab, text, send } }));
/** Tells a page that something the agent made (a draft, a dashboard) is there to show. */
export const agentMadeSomething = (tab: Tab) => window.dispatchEvent(new CustomEvent('agent:made', { detail: { tab } }));
