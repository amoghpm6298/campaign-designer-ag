// Cohorts (Operations, Nimit 2026-12-03): the bank's library of verified customer groups, the core platform's smart
// tags. Ops describe a cohort in English (the app writes its SQL) or paste their own SQL; a person approves it before
// any agent can use it. Each card shows its size and a 90-day trend, so the sizing can be watched. The store and its
// rules are server/cohorts.ts.
import { useEffect, useRef, useState } from 'react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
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
}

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

/** The cohort's size a week for the last 90 days: its query run as of each day. */
function Trend({ tenantId, c }: { tenantId: string; c: Cohort }) {
  const path = `/api/cohorts/trend?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(c.id)}&v=${encodeURIComponent(c.updatedAt)}`;
  const [rows, setRows] = useState<{ day: string; count: number }[] | null>(() => peek<{ trend?: { day: string; count: number }[] }>(path)?.trend ?? null);
  useEffect(() => {
    if (!c.sql) return;
    const l = load<{ trend?: { day: string; count: number }[] }>(path, (d) => setRows(d.trend ?? []), () => setRows([]));
    return l.cancel;
  }, [path, c.sql]);
  if (!c.sql) return null;
  if (!rows) return <div className="ch-trend ch-trend-wait">Working out its size over 90 days…</div>;
  if (!rows.length) return null;
  const first = rows[0].count;
  const last = rows[rows.length - 1].count;
  const change = first ? Math.round((100 * (last - first)) / first) : 0;
  return (
    <div className="ch-trend">
      <div className="ch-trend-head">
        <span>Last 90 days</span>
        <b className={change > 0 ? 'up' : change < 0 ? 'down' : ''}>{change > 0 ? `+${change}%` : `${change}%`}</b>
      </div>
      <div className="ch-trend-chart" role="img" aria-label={`Size over 90 days: ${num(first)} to ${num(last)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
            <XAxis dataKey="day" hide />
            {/* A ±10% band around its range: a 1% drift reads as a drift, not a swing. */}
            <YAxis hide domain={[(m: number) => Math.floor(m * 0.9), (m: number) => Math.ceil(m * 1.1)]} />
            <Tooltip formatter={(v) => [num(Number(v ?? 0)), 'customers']} labelFormatter={(d) => `As of ${day(String(d))}`} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
            <Area type="monotone" dataKey="count" stroke="#2a78d6" fill="#2a78d6" fillOpacity={0.15} strokeWidth={2} />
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
  const [editing, setEditing] = useState<{ id?: string; name: string; description: string; sql: string; mode: 'describe' | 'sql' } | null>(null);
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
  const shown = (cohorts ?? []).filter((c) => filter === 'all' || c.status === filter).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, (cohorts ?? []).filter((c) => k === 'all' || c.status === k).length]));

  const open = (c?: Cohort, mode: 'describe' | 'sql' = 'describe') => {
    setProblem('');
    setEditing(c ? { id: c.id, name: c.name, description: c.description, sql: c.template ?? c.sql ?? '', mode: c.sql ? 'sql' : 'describe' } : { name: '', description: '', sql: '', mode });
    setTimeout(() => formRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
  };
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    const r = await post('/api/cohorts', { tenantId, cohort: { id: editing.id, name: editing.name, description: editing.description, ...(editing.mode === 'sql' ? { sql: editing.sql } : {}) } });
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
            <h1>Cohorts</h1>
            <p className="cd-lede">Verified customer groups any agent can use: journeys and campaigns as a group, offers and benefits as who is eligible. Each is approved before use.</p>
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

      {editing && (
        <div ref={formRef} className="kl-form of-form ch-form">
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
          </div>
          {problem && <div className="kl-error of-problems">{problem}</div>}
          <div className="kl-actions">
            <button className="cd-btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="cd-btn primary" disabled={busy} onClick={save}>
              {busy ? 'Saving…' : 'Save as draft'}
            </button>
          </div>
        </div>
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
