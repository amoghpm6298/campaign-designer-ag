// Cohorts (Operations, Nimit 2026-12-03): the bank's library of verified customer groups, the core platform's smart
// tags. Ops describe a cohort in English (the app writes its SQL) or paste their own SQL; a person approves it before
// any agent can use it. Each card shows its size and a 90-day trend, so the sizing can be watched. The store and its
// rules are server/cohorts.ts.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiUrl } from './api';
import { load, peek } from './swr';
import type { Tenant } from './types';
import './offers.css';
import './cards.css';

type Status = 'draft' | 'pending' | 'approved' | 'retired';
interface Cohort {
  id: string;
  name: string;
  description: string;
  sql?: string;
  template?: string;
  count?: number;
  countAsOf?: string | null;
  notChecked?: string[];
  error?: string;
  status: Status;
  version: number;
  approved?: { count: number; approvedBy: string; approvedAt: string; version: number };
  updatedBy: string;
  updatedAt: string;
  submittedBy?: string;
  submittedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  source?: string;
  writing?: boolean;
  refreshEvery?: Refresh;
  lastRefreshedAt?: string;
}
type Refresh = '5m' | '1d' | '1w' | '1m';
const REFRESH: [Refresh, string, string][] = [
  ['5m', 'Every 5 minutes', 'every 5 minutes'],
  ['1d', 'Every day', 'daily'],
  ['1w', 'Every week', 'weekly'],
  ['1m', 'Every month', 'monthly'],
];
const refreshLabel = (r?: Refresh) => (REFRESH.find(([k]) => k === (r ?? '1d')) ?? REFRESH[1])[2];
const at = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

const STATUS: Record<Status, { label: string; pill: string }> = {
  approved: { label: 'Approved', pill: 'live' },
  pending: { label: 'Waiting for approval', pill: 'scheduled' },
  draft: { label: 'Draft', pill: 'draft' },
  retired: { label: 'Retired', pill: 'stopped' },
};
const FILTERS: ['all' | Status, string][] = [
  ['all', 'All'],
  ['approved', 'Approved'],
  ['pending', 'Waiting for approval'],
  ['draft', 'Draft'],
  ['retired', 'Retired'],
];
const num = (n: number) => Math.round(n).toLocaleString('en-IN');
const when = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

async function post(path: string, body: unknown): Promise<{ ok: boolean; error?: string; cohort?: Cohort }> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json().catch(() => ({ ok: false, error: `Request failed (${res.status})` }))) as { ok: boolean; error?: string; cohort?: Cohort };
}

/** The cohort's size on each of the last 91 days: its query run as of each day. Worked out in the background the first time. */
type TrendAnswer = { trend?: { day: string; count: number }[]; pending?: boolean };
function Trend({ tenantId, c }: { tenantId: string; c: Cohort }) {
  const path = `/api/cohorts/trend?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(c.id)}&v=${encodeURIComponent(c.updatedAt)}`;
  const [rows, setRows] = useState<{ day: string; count: number }[] | null>(() => peek<TrendAnswer>(path)?.trend ?? null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!c.sql) return;
    const l = load<TrendAnswer>(
      path,
      (d) => {
        if (d.trend) setRows(d.trend);
        else if (d.pending) setTimeout(() => setTick((t) => t + 1), 6000); // look again shortly
        else setRows([]);
      },
      () => setRows([]),
    );
    return l.cancel;
  }, [path, c.sql, tick]);
  if (!c.sql) return null;
  if (!rows) return <div className="ch-trend ch-trend-wait">Working out its size on each of the last 90 days. The first time takes a minute or two.</div>;
  if (!rows.length) return null;
  const first = rows[0].count;
  const last = rows[rows.length - 1].count;
  const change = first ? Math.round((100 * (last - first)) / first) : 0;
  const ticks = [rows[0].day, rows[Math.floor(rows.length / 3)].day, rows[Math.floor((2 * rows.length) / 3)].day, rows[rows.length - 1].day];
  return (
    <div className="ch-trend">
      <div className="ch-trend-head">
        <span>Size each day, last 90 days</span>
        <b className={change > 0 ? 'up' : change < 0 ? 'down' : ''}>{change > 0 ? `+${change}%` : `${change}%`}</b>
      </div>
      <div className="ch-trend-chart" role="img" aria-label={`Size over 90 days: ${num(first)} to ${num(last)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="#f2f4f7" />
            <XAxis dataKey="day" ticks={ticks} tickFormatter={(d) => day(String(d))} tick={{ fontSize: 11, fill: '#98a2b3' }} tickLine={false} axisLine={{ stroke: '#eaecf0' }} />
            {/* A ±10% band around its range: a 1% drift reads as a drift, not a swing. */}
            <YAxis width={52} tickCount={3} tickFormatter={(v) => num(Number(v))} tick={{ fontSize: 11, fill: '#98a2b3' }} tickLine={false} axisLine={false} domain={[(m: number) => Math.floor(m * 0.9), (m: number) => Math.ceil(m * 1.1)]} />
            <Tooltip formatter={(v) => [num(Number(v ?? 0)), 'customers']} labelFormatter={(d) => `As of ${day(String(d))}`} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
            <Area type="monotone" dataKey="count" stroke="#2a78d6" fill="#2a78d6" fillOpacity={0.12} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export function CohortsView({ tenant }: { tenant: Tenant | null }) {
  const tenantId = tenant?.tenantId ?? '';
  const path = `/api/cohorts?tenantId=${encodeURIComponent(tenantId)}`;
  const [cohorts, setCohorts] = useState<Cohort[] | null>(() => peek<{ cohorts?: Cohort[] }>(path)?.cohorts ?? null);
  const [filter, setFilter] = useState<'all' | Status>('all');
  const [editing, setEditing] = useState<{ id?: string; name: string; description: string; sql: string; mode: 'describe' | 'sql'; refreshEvery: Refresh } | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [openSql, setOpenSql] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const reload = () => load<{ cohorts?: Cohort[] }>(path, (d) => setCohorts(d.cohorts ?? []), () => setCohorts([]));
  useEffect(() => reload().cancel, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  // The tab's agent changed something: show it.
  useEffect(() => {
    const made = (e: Event) => (e as CustomEvent<{ tab: string }>).detail?.tab === 'cohorts' && void reload();
    window.addEventListener('agent:made', made);
    return () => window.removeEventListener('agent:made', made);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  // While a query is being written, look again every few seconds.
  const writing = !!cohorts?.some((c) => c.writing);
  useEffect(() => {
    if (!writing) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [writing, path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!tenant) return null;
  // "All" leaves retired cohorts out (Nimit, 2026-12-04); they stay under Retired.
  const inTab = (c: Cohort, k: string) => (k === 'all' ? c.status !== 'retired' : c.status === k);
  const shown = (cohorts ?? []).filter((c) => inTab(c, filter)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, (cohorts ?? []).filter((c) => inTab(c, k)).length]));

  const open = (c?: Cohort, mode: 'describe' | 'sql' = 'describe') => {
    setProblem('');
    setEditing(c ? { id: c.id, name: c.name, description: c.description, sql: c.template ?? c.sql ?? '', mode: c.sql ? 'sql' : 'describe', refreshEvery: c.refreshEvery ?? '1d' } : { name: '', description: '', sql: '', mode, refreshEvery: '1d' });
  };
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    const r = await post('/api/cohorts', { tenantId, cohort: { id: editing.id, name: editing.name, description: editing.description, refreshEvery: editing.refreshEvery, ...(editing.mode === 'sql' ? { sql: editing.sql } : {}) } });
    setBusy(false);
    if (!r.ok) return setProblem(r.error ?? 'Not saved.');
    setEditing(null);
    reload();
  };
  const act = async (id: string, action: 'submit' | 'approve' | 'retire' | 'unretire') => {
    const r = await post('/api/cohorts/action', { tenantId, id, action });
    if (!r.ok) window.dispatchEvent(new CustomEvent('cohorts:error', { detail: r.error }));
    reload();
  };

  return (
    <div className="cd-page">
      {/* Header and status tabs stay on screen while the page scrolls. */}
      <div className="pg-sticky">
        <div className="cd-page-head">
          <div>
            <h1>Certified Cohorts</h1>
            <p className="cd-lede">Verified, auto-refreshing customer cohorts to target benefits, offers, journeys and campaigns.</p>
          </div>
          <button className="of-create hf-cta" onClick={() => open()}>
            Add cohort
          </button>
        </div>
        <div className="lg-tabs" role="tablist" aria-label="Status">
          {FILTERS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
              {label} <span>{counts[k]}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Add and edit open in a window over the page (Nimit, 2026-12-04), not a form pushed in at its top. */}
      {editing &&
        createPortal(
        <div className="im-back de-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && setEditing(null)}>
        <div ref={formRef} className="im ch-modal" role="dialog" aria-modal="true" aria-labelledby="ch-modal-title">
          <header className="im-head">
            <div>
              <h2 id="ch-modal-title">{editing.id ? 'Edit cohort' : 'Add a cohort'}</h2>
              <p className="de-sub">Saved as a draft. It reaches agents once it is approved.</p>
            </div>
            <button className="fpm-x" onClick={() => setEditing(null)} aria-label="Close" disabled={busy}>
              <X size={18} />
            </button>
          </header>
          <div className="im-body">
          <div className="ch-mode" role="tablist" aria-label="How to define it">
            <button role="tab" aria-selected={editing.mode === 'describe'} className={editing.mode === 'describe' ? 'on' : ''} onClick={() => setEditing({ ...editing, mode: 'describe' })}>
              Describe it
            </button>
            <button role="tab" aria-selected={editing.mode === 'sql'} className={editing.mode === 'sql' ? 'on' : ''} onClick={() => setEditing({ ...editing, mode: 'sql' })}>
              Paste SQL
            </button>
          </div>
          <div className="kl-grid">
            <label className="wide">
              Name
              <input value={editing.name} placeholder="Dormant cardholders" onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </label>
            <label className="wide">
              Who is in it
              <textarea rows={3} value={editing.description} placeholder="Cardholders with no card spend in the last 90 days. Leave out anyone flagged NPA or fraud." onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
              <span className="kl-hint">{editing.mode === 'describe' ? 'In plain English. After you save, the app writes the query on the bank’s data and shows how many customers are in it.' : 'In plain English: agents read this to choose it.'}</span>
            </label>
            {editing.mode === 'sql' && (
              <label className="wide">
                SQL
                <textarea className="ch-sqlin" rows={8} value={editing.sql} spellCheck={false} placeholder={"SELECT customer_id FROM transactions\nGROUP BY customer_id\nHAVING MAX(transaction_date) < date('{{ASOF}}', '-90 days')"} onChange={(e) => setEditing({ ...editing, sql: e.target.value })} />
                <span className="kl-hint">One read-only query returning customer_id. Write the data’s last day as '{'{{ASOF}}'}' so its trend can be drawn. It is checked on the data when you save.</span>
              </label>
            )}
            <label>
              Refreshes
              <select value={editing.refreshEvery} onChange={(e) => setEditing({ ...editing, refreshEvery: e.target.value as Refresh })}>
                {REFRESH.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <span className="kl-hint">At each refresh its query runs once. Until the next, everyone uses who was in it then. Changing only this needs no new approval.</span>
            </label>
          </div>
          {problem && <div className="kl-error of-problems">{problem}</div>}
          </div>
          <footer className="im-actions">
            <button className="ot-cancel" onClick={() => setEditing(null)} disabled={busy}>
              Cancel
            </button>
            <button className="ot-go" disabled={busy} onClick={save}>
              {busy ? 'Saving…' : 'Save as draft'}
            </button>
          </footer>
        </div>
        </div>,
          document.body,
        )}

      {cohorts === null && <div className="of-empty">Loading cohorts…</div>}
      {cohorts && !shown.length && <div className="of-empty">{filter === 'all' ? 'No cohorts yet. Add the first one, or ask the Cohorts agent.' : `No ${FILTERS.find(([k]) => k === filter)![1].toLowerCase()} cohorts.`}</div>}

      <div className="of-list">
        {shown.map((c) => (
          <article key={c.id} className={`of-card ch-card ${c.status}`}>
            <header className="of-head">
              <div className="of-title">
                <b>{c.name}</b>
                <span className={`se-pill ${STATUS[c.status].pill}`}>{STATUS[c.status].label}</span>
                {c.source && <span className="of-state">{c.source}</span>}
              </div>
              <div className="of-act">
                {c.status !== 'retired' && <button onClick={() => open(c)}>Edit</button>}
                {c.status === 'draft' && c.sql && <button onClick={() => void act(c.id, 'submit')}>Send for approval</button>}
                {c.status === 'pending' && (
                  <button className="ch-approve" onClick={() => void act(c.id, 'approve')}>
                    Approve
                  </button>
                )}
                {c.status !== 'retired' ? (
                  <button className="warn" onClick={() => void act(c.id, 'retire')}>
                    Retire
                  </button>
                ) : (
                  <button onClick={() => void act(c.id, 'unretire')}>Bring back</button>
                )}
              </div>
            </header>
            <p className="of-line pr-desc">{c.description}</p>
            {c.approved && <p className="ch-note">An approved version ({num(c.approved.count)} customers, approved {when(c.approved.approvedAt)}) stays in use until this one is approved.</p>}
            <div className="ch-size">
              {c.writing ? (
                <span className="pr-check busy">Writing its query on the bank’s data…</span>
              ) : c.count != null ? (
                <span className="ch-count">
                  <b>{num(c.count)}</b> customers{c.countAsOf ? ` as of ${day(c.countAsOf)}` : ''}
                </span>
              ) : null}
              {c.writing ? null : c.count != null ? (
                <span className="ch-refresh">
                  Refreshes {refreshLabel(c.refreshEvery)}
                  {c.lastRefreshedAt ? ` · last refreshed ${at(c.lastRefreshedAt)}` : ' · not refreshed yet'}
                </span>
              ) : c.error ? (
                <span className="pr-check bad">{c.error}</span>
              ) : (
                <span className="pr-check">Not checked on the bank’s data yet.</span>
              )}
              {!!c.notChecked?.length && <span className="pr-check warn">Couldn’t check on the data: {c.notChecked.join('; ')}</span>}
            </div>
            <Trend tenantId={tenantId} c={c} />
            <div className="pr-foot">
              {c.sql && (
                <button className={`pr-sql${openSql === c.id ? ' open' : ''}`} aria-expanded={openSql === c.id} title={openSql === c.id ? 'Show less' : 'Show the full SQL'} onClick={() => setOpenSql(openSql === c.id ? null : c.id)}>
                  <code>{c.template ?? c.sql}</code>
                </button>
              )}
              <div className="of-when">
                {c.status === 'approved' && c.approvedBy ? `Approved by ${c.approvedBy} on ${when(c.approvedAt)}` : c.status === 'pending' && c.submittedBy ? `Sent for approval by ${c.submittedBy} on ${when(c.submittedAt)}` : `Changed by ${c.updatedBy} on ${when(c.updatedAt)}`}
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
