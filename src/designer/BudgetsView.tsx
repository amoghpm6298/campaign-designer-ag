// Budgets (Operations, Nimit 2026-12-03): guardrails on what rewards cost, at the bank, portfolio (credit cards or CASA)
// and program (one product) levels, plus each offer, benefit, journey and campaign's own cap (set in its setup, shown
// here read-only). Each budget is a fixed amount for some dates, approved by a person before it is in force. Tracking:
// spent against the amount, projected by its end, alerts crossed. The store and its rules are server/budgets.ts.
import { useEffect, useRef, useState } from 'react';
import { Area, CartesianGrid, ComposedChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiUrl } from './api';
import { setUrl, urlParam } from './route';
import { load, peek } from './swr';
import type { Tenant } from './types';
import './offers.css';
import './cards.css';

type Status = 'draft' | 'pending' | 'approved' | 'retired';
type Level = 'bank' | 'portfolio' | 'program';
type Health = 'on_track' | 'at_risk' | 'spent' | 'not_started';
interface View {
  phase: 'scheduled' | 'active' | 'ended';
  spent: number;
  disbursed: number;
  remaining: number;
  used: number;
  projected: number;
  runsOutOn: string | null;
  daysLeft: number;
  health: Health;
  crossed: { at: number; on: string }[];
}
interface Budget {
  id: string;
  name: string;
  level: Level;
  ref: string;
  scopeName: string;
  amount: number;
  from: string;
  to: string;
  alerts: number[];
  status: Status;
  version: number;
  approved?: { amount: number; from: string; to: string; approvedAt: string };
  inForce: { amount: number; from: string; to: string; view: View | null } | null;
  view: View | null;
  updatedBy: string;
  updatedAt: string;
  submittedBy?: string;
  submittedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
}
interface Cap {
  id: string;
  name: string;
  kind: 'offer' | 'benefit';
  status: string;
  cap: number | null;
  spent: number;
  remaining: number | null;
  used: number | null;
  health: Health;
}
interface Page {
  asOf: string | null;
  budgets: Budget[];
  caps: Cap[];
  alerts: { id: string; name: string; scope: string; at: number; on: string; health: Health }[];
  products: { id: string; name: string; line: string }[];
}
interface Detail {
  daily: { day: string; spent: number; line: number }[];
  top: { id: string; name: string; kind: string; spent: number }[];
  givers: { id: string; name: string; spent: number }[];
}

const LEVELS: [Level | 'benefit' | 'offer', string][] = [
  ['bank', 'Bank'],
  ['portfolio', 'Portfolio'],
  ['program', 'Program'],
  ['benefit', 'Benefits'],
  ['offer', 'Offers'],
];
type Filter = 'pending' | 'active' | 'past';
const FILTERS: [Filter, string][] = [
  ['pending', 'Pending approval'],
  ['active', 'Active'],
  ['past', 'Expired/Archive'],
];
const PORTFOLIOS: [string, string][] = [
  ['credit_card', 'Credit cards'],
  ['casa', 'CASA (savings and debit)'],
];
const STATUS: Record<Status, { label: string; pill: string }> = {
  approved: { label: 'Active', pill: 'live' },
  pending: { label: 'Pending approval', pill: 'scheduled' },
  draft: { label: 'Pending approval', pill: 'scheduled' },
  retired: { label: 'Archived', pill: 'stopped' },
};

/** ₹ in lakh and crore, as the bank reads it. */
export function inr(n: number): string {
  const a = Math.abs(n);
  const s = n < 0 ? '−' : '';
  if (a >= 1e7) return `${s}₹${(a / 1e7).toFixed(a >= 1e8 ? 1 : 2).replace(/\.?0+$/, '')} Cr`;
  if (a >= 1e5) return `${s}₹${(a / 1e5).toFixed(a >= 1e6 ? 1 : 2).replace(/\.?0+$/, '')} L`;
  return `${s}₹${Math.round(a).toLocaleString('en-IN')}`;
}
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const short = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const when = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

async function post(path: string, body: unknown): Promise<{ ok: boolean; error?: string; warnings?: string[] }> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json().catch(() => ({ ok: false, error: `Request failed (${res.status})` }))) as { ok: boolean; error?: string; warnings?: string[] };
}

const addDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * How the budget is being used, day by day, across its whole dates: what has been spent so far (cumulative), on an
 * axis that runs from its first day to its last, with the budget as a line across the top.
 */
function BudgetChart({ tenantId, b, from, to, amount, showTop }: { tenantId: string; b: Budget; from: string; to: string; amount: number; showTop: boolean }) {
  const path = `/api/budgets/detail?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(b.id)}&v=${encodeURIComponent(b.updatedAt)}`;
  const [d, setD] = useState<Detail | null>(() => peek<Detail>(path) ?? null);
  useEffect(() => load<Detail>(path, setD, () => setD({ daily: [], top: [], givers: [] })).cancel, [path]);
  if (!d) return <div className="bg-chart bg-chart-wait" />;
  // Every day of its dates: spent where there is data, empty after the data's last day.
  const byDay = new Map(d.daily.map((x) => [x.day, x.spent]));
  const rows: { day: string; spent?: number }[] = [];
  for (let x = from; x <= to && rows.length < 800; x = addDay(x)) rows.push(byDay.has(x) ? { day: x, spent: byDay.get(x) } : { day: x });
  const top = Math.max(amount, ...d.daily.map((x) => x.spent));
  const total = d.top.reduce((a, t) => a + t.spent, 0) || 1;
  return (
    <>
      <div className="bg-chart" role="img" aria-label={`Spent ${inr(d.daily[d.daily.length - 1]?.spent ?? 0)} of ${inr(amount)} so far`}>
        <div className="bg-key">
          <i className="spent" /> Spent so far <i className="pace" /> Budget {inr(amount)}
        </div>
        <ResponsiveContainer width="100%" height={150}>
          <ComposedChart data={rows} margin={{ top: 6, right: 28, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="#f2f4f7" />
            <XAxis dataKey="day" ticks={[from, rows[Math.floor(rows.length / 2)]?.day ?? from, to]} tickFormatter={(x) => short(String(x))} tick={{ fontSize: 11, fill: '#98a2b3' }} tickLine={false} axisLine={{ stroke: '#eaecf0' }} interval={0} />
            <YAxis width={64} ticks={[0, Math.round(amount / 2), amount]} domain={[0, Math.ceil(top * 1.08)]} tickFormatter={(v) => inr(Number(v))} tick={{ fontSize: 11, fill: '#98a2b3' }} tickLine={false} axisLine={false} />
            <Tooltip formatter={(v) => [inr(Number(v ?? 0)), 'Spent so far']} labelFormatter={(x) => day(String(x))} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
            <ReferenceLine y={amount} stroke="#667085" strokeDasharray="4 4" />
            <Area type="monotone" dataKey="spent" stroke="#2a78d6" fill="#2a78d6" fillOpacity={0.12} strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {showTop && !!d.top.length && (
        <div className="bg-top">
          <h4>Used by</h4>
          {d.top.map((t) => (
            <div key={t.id} className="bg-top-row">
              <span>
                {t.name} <em>{t.kind}</em>
              </span>
              <b>{inr(t.spent)}</b>
              <span className="bg-share">{Math.round((100 * t.spent) / total)}%</span>
            </div>
          ))}
          {!!d.givers.length && (
            <>
              <h4>Offers given by</h4>
              {d.givers.map((g) => (
                <div key={g.id} className="bg-top-row">
                  <span>{g.name}</span>
                  <b>{inr(g.spent)}</b>
                  <span />
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}

type Draft = { id?: string; name: string; level: Level; ref: string; amount: string; from: string; to: string; alerts: string };

export function BudgetsView({ tenant }: { tenant: Tenant | null }) {
  const tenantId = tenant?.tenantId ?? '';
  const path = `/api/budgets?tenantId=${encodeURIComponent(tenantId)}`;
  const [page, setPage] = useState<Page | null>(() => peek<Page>(path) ?? null);
  // The tab is in the address (?tab=benefit), so Back from a benefit or offer opened here returns to the same tab.
  const TAB_KEYS = ['bank', 'portfolio', 'program', 'benefit', 'offer'];
  const [level, setLevelState] = useState<Level | 'benefit' | 'offer'>(() => {
    const t = urlParam('tab');
    return (t && TAB_KEYS.includes(t) ? t : 'bank') as Level | 'benefit' | 'offer';
  });
  const setLevel = (l: Level | 'benefit' | 'offer') => {
    setLevelState(l);
    setUrl({ tab: l === 'bank' ? null : l }, 'replace');
  };
  const [filter, setFilter] = useState<Filter>('active');
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [capEdit, setCapEdit] = useState<{ id: string; value: string } | null>(null);
  const [capError, setCapError] = useState('');
  const formRef = useRef<HTMLDivElement>(null);
  // The sticky page header's height, so the table header can pin just below it.
  const headRef = useRef<HTMLDivElement>(null);
  const [headH, setHeadH] = useState(0);
  useEffect(() => {
    const el = headRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeadH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [tenant]);

  const reload = () => load<Page>(path, setPage, () => setPage({ asOf: null, budgets: [], caps: [], alerts: [], products: [] }));
  useEffect(() => reload().cancel, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const made = (e: Event) => (e as CustomEvent<{ tab: string }>).detail?.tab === 'budgets' && void reload();
    window.addEventListener('agent:made', made);
    return () => window.removeEventListener('agent:made', made);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!tenant) return null;
  const all = page?.budgets ?? [];
  const isItems = level === 'benefit' || level === 'offer';
  const isPast = (b: Budget) => b.status === 'retired' || (b.status === 'approved' && b.view?.phase === 'ended');
  const inFilter = (b: Budget) => (filter === 'past' ? isPast(b) : filter === 'active' ? b.status === 'approved' && !isPast(b) : b.status === 'pending' || b.status === 'draft');
  const ofLevel = all.filter((b) => b.level === level);
  const shown = ofLevel.filter(inFilter).sort((a, b) => (b.inForce?.view?.used ?? b.view?.used ?? 0) - (a.inForce?.view?.used ?? a.view?.used ?? 0));
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, (isItems ? [] : ofLevel).filter((b) => (k === 'past' ? isPast(b) : k === 'active' ? b.status === 'approved' && !isPast(b) : b.status === 'pending' || b.status === 'draft')).length]));
  // The tiles: every budget of this level in force today.
  const live = ofLevel.filter((b) => b.inForce?.view?.phase === 'active');
  const tiles = live.reduce((a, b) => ({ allocated: a.allocated + b.inForce!.amount, spent: a.spent + b.inForce!.view!.spent, disbursed: a.disbursed + b.inForce!.view!.disbursed }), { allocated: 0, spent: 0, disbursed: 0 });
  const caps = (page?.caps ?? []).filter((c) => c.kind === level);

  const asOfQuarter = () => {
    const a = page?.asOf ?? new Date().toISOString().slice(0, 10);
    const [y, m] = a.split('-').map(Number);
    const q0 = Math.floor((m - 1) / 3) * 3;
    const end = new Date(Date.UTC(y, q0 + 3, 0)).toISOString().slice(0, 10);
    return { from: `${y}-${String(q0 + 1).padStart(2, '0')}-01`, to: end };
  };
  const open = (b?: Budget) => {
    setProblem('');
    setNotice('');
    const q = asOfQuarter();
    setEditing(b ? { id: b.id, name: b.name, level: b.level, ref: b.ref, amount: String(b.amount), from: b.from, to: b.to, alerts: b.alerts.join(', ') } : { name: '', level: isItems ? 'bank' : (level as Level), ref: level === 'portfolio' ? 'credit_card' : level === 'program' ? (page?.products[0]?.id ?? '') : '', amount: '', from: q.from, to: q.to, alerts: '50, 80, 100' });
    setTimeout(() => formRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
  };
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    const r = await post('/api/budgets', { tenantId, budget: { id: editing.id, name: editing.name, level: editing.level, ref: editing.ref, amount: Number(editing.amount.replace(/[^0-9.]/g, '')), from: editing.from, to: editing.to, alerts: editing.alerts.split(/[,\s]+/).filter(Boolean).map(Number) } });
    setBusy(false);
    if (!r.ok) return setProblem(r.error ?? 'Not saved.');
    setNotice(r.warnings?.length ? `Sent for approval. ${r.warnings.join(' ')}` : '');
    setEditing(null);
    setLevel(editing.level);
    setFilter('pending');
    reload();
  };
  const saveCap = async () => {
    if (!capEdit) return;
    const v = capEdit.value.replace(/[^0-9.]/g, '');
    const r = await post('/api/budgets/cap', { tenantId, id: capEdit.id, cap: v ? Number(v) : null });
    if (!r.ok) return setCapError(r.error ?? 'Not saved.');
    setCapEdit(null);
    setCapError('');
    reload();
  };
  const act = async (id: string, action: 'submit' | 'approve' | 'retire' | 'unretire') => {
    const r = await post('/api/budgets/action', { tenantId, id, action });
    setNotice(r.ok ? '' : (r.error ?? 'Not changed.'));
    reload();
  };

  return (
    <div className="cd-page" style={{ ['--bg-head-h' as string]: `${headH}px` }}>
      <div className="pg-sticky" ref={headRef}>
        <div className="cd-page-head">
          <div>
            <h1>Budget Tracking</h1>
            <p className="cd-lede">Real-time budget tracking and controls, from benefit-level capping to bank-level capping.</p>
          </div>
          <button className="of-create hf-cta" onClick={() => open()}>
            Add budget
          </button>
        </div>
        <div className="lg-tabs" role="tablist" aria-label="Level">
          {LEVELS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={level === k} className={level === k ? 'on' : ''} onClick={() => setLevel(k as Level | 'benefit' | 'offer')}>
              {label} <span>{k === 'benefit' || k === 'offer' ? (page?.caps ?? []).filter((c) => c.kind === k).length : all.filter((b) => b.level === k && b.status !== 'retired').length}</span>
            </button>
          ))}
        </div>
      </div>

      {page?.asOf && <p className="bg-asof">Spend as of {day(page.asOf)}, the data’s last day.</p>}

      {!isItems && (
        <div className="bg-tiles">
          <div>
            <span>Allocated</span>
            <b>{inr(tiles.allocated)}</b>
            <em>{live.length} in force now</em>
          </div>
          <div>
            <span>Spent</span>
            <b>{inr(tiles.spent)}</b>
            <em>{tiles.allocated ? `${Math.round((100 * tiles.spent) / tiles.allocated)}% used` : 'Nothing in force'}</em>
          </div>
          <div>
            <span>Disbursed</span>
            <b>{inr(tiles.disbursed)}</b>
            <em>Credited to customers</em>
          </div>
          <div>
            <span>Remaining</span>
            <b>{inr(tiles.allocated - tiles.spent)}</b>
            <em>Left to spend</em>
          </div>
        </div>
      )}

      {!isItems && live.length > 1 && <p className="bg-asof">The tiles add up every {LEVELS.find(([k]) => k === level)![1].toLowerCase()} budget in force. Where two cover the same customers and dates, the same spend counts in each.</p>}
      {notice && <div className="kl-error of-problems">{notice}</div>}

      {editing && (
        <div ref={formRef} className="kl-form of-form">
          <div className="kl-grid">
            <label className="wide">
              Name
              <input value={editing.name} placeholder="Credit cards Q1 FY27" onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </label>
            <label>
              Level
              <select value={editing.level} onChange={(e) => { const l = e.target.value as Level; setEditing({ ...editing, level: l, ref: l === 'portfolio' ? 'credit_card' : l === 'program' ? (page?.products[0]?.id ?? '') : '' }); }}>
                <option value="bank">Bank: everything</option>
                <option value="portfolio">Portfolio</option>
                <option value="program">Program: one product</option>
              </select>
            </label>
            {editing.level === 'portfolio' && (
              <label>
                Portfolio
                <select value={editing.ref} onChange={(e) => setEditing({ ...editing, ref: e.target.value })}>
                  {PORTFOLIOS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
            )}
            {editing.level === 'program' && (
              <label>
                Product
                <select value={editing.ref} onChange={(e) => setEditing({ ...editing, ref: e.target.value })}>
                  {(page?.products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
            <label>
              Amount (₹)
              <input inputMode="numeric" value={editing.amount} placeholder="5000000" onChange={(e) => setEditing({ ...editing, amount: e.target.value })} />
              {Number(editing.amount.replace(/[^0-9.]/g, '')) > 0 && <span className="kl-hint">{inr(Number(editing.amount.replace(/[^0-9.]/g, '')))}</span>}
            </label>
            <label>
              From
              <input type="date" value={editing.from} onChange={(e) => setEditing({ ...editing, from: e.target.value })} />
            </label>
            <label>
              To
              <input type="date" value={editing.to} onChange={(e) => setEditing({ ...editing, to: e.target.value })} />
            </label>
            <label>
              Alert at (% used)
              <input value={editing.alerts} onChange={(e) => setEditing({ ...editing, alerts: e.target.value })} />
              <span className="kl-hint">An alert shows on this page as each is passed.</span>
            </label>
          </div>
          {problem && <div className="kl-error of-problems">{problem}</div>}
          <div className="kl-actions">
            <button className="cd-btn" onClick={() => setEditing(null)}>Cancel</button>
            <button className="cd-btn primary" disabled={busy} onClick={save}>{busy ? 'Sending…' : 'Send for approval'}</button>
          </div>
        </div>
      )}

      {isItems ? (
        <>
          <p className="bg-asof">What each {level} has cost to date, and its own cap if it has one. Once a cap is spent, new issuing stops. Clear a cap to remove it.</p>
          {capError && <div className="kl-error of-problems">{capError}</div>}
          {page && !caps.length && <div className="of-empty">No live {level}s yet.</div>}
          <div className="bg-table" role="table">
            {!!caps.length && (
              <div className="bg-row head" role="row">
                <span>{level === 'benefit' ? 'Benefit' : 'Offer'}</span><span>Spent to date</span><span>Cap</span><span>Left</span><span />
              </div>
            )}
            {caps.map((c) => (
              <div key={c.id} className="bg-row" role="row">
                <span className="bg-name">
                  {/* Opens the benefit or offer itself (Nimit, 2026-12-04); Back returns here. A modified click opens a new tab. */}
                  <a
                    className="bg-link"
                    href={`?page=${level === 'benefit' ? 'benefits' : 'offers'}&item=${encodeURIComponent(c.id)}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      setUrl({ page: level === 'benefit' ? 'benefits' : 'offers', item: c.id, panel: null, tab: null }, 'push');
                      window.dispatchEvent(new PopStateEvent('popstate'));
                    }}
                  >
                    <b>{c.name}</b>
                  </a>
                  <em>{c.status}</em>
                </span>
                <span>{inr(c.spent)}</span>
                <span>
                  {capEdit?.id === c.id ? (
                    <input className="bg-capin" autoFocus inputMode="numeric" placeholder="none" value={capEdit.value} aria-label={`Cap for ${c.name} in rupees`} onChange={(e) => setCapEdit({ id: c.id, value: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && void saveCap()} />
                  ) : c.cap != null ? (
                    inr(c.cap)
                  ) : (
                    <span className="bg-none">No cap</span>
                  )}
                </span>
                <span>{c.remaining != null ? (c.remaining < 0 ? `${inr(-c.remaining)} over` : `${inr(c.remaining)} · ${Math.round(100 - (c.used ?? 0))}%`) : '—'}</span>
                <span className="bg-rowact">
                  {capEdit?.id === c.id ? (
                    <>
                      <button onClick={() => setCapEdit(null)}>Cancel</button>
                      <button className="on" onClick={() => void saveCap()}>Save</button>
                    </>
                  ) : (
                    <button onClick={() => { setCapError(''); setCapEdit({ id: c.id, value: c.cap != null ? String(c.cap) : '' }); }}>{c.cap != null ? 'Edit cap' : 'Set cap'}</button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="bg-filters" role="tablist" aria-label="Status">
            {FILTERS.map(([k, label]) => (
              <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
                {label} <span>{counts[k]}</span>
              </button>
            ))}
          </div>
          {page === null && <div className="of-empty">Loading budgets…</div>}
          {page && !shown.length && <div className="of-empty">No {FILTERS.find(([k]) => k === filter)![1].toLowerCase()} {LEVELS.find(([k]) => k === level)![1].toLowerCase()} budgets. Add one, or ask the Budgets agent.</div>}
          <div className="bg-list">
            {shown.map((b) => {
              const f = b.inForce;
              const v = f?.view ?? b.view;
              const amount = f?.amount ?? b.amount;
              const isOpen = openId === b.id;
              return (
                <article key={b.id} className="of-card bg-card">
                  <header className="of-head">
                    <div className="of-title">
                      <b>{b.name}</b>
                      <span className={`se-pill ${STATUS[b.status].pill}`}>{b.status === 'approved' && b.view?.phase === 'ended' ? 'Expired' : STATUS[b.status].label}</span>
                    </div>
                    <div className="of-act">
                      {b.status !== 'retired' && <button onClick={() => open(b)}>Edit</button>}
                      {b.status === 'pending' && <button className="ch-approve" onClick={() => void act(b.id, 'approve')}>Approve</button>}
                      {b.status !== 'retired' ? <button className="warn" onClick={() => void act(b.id, 'retire')}>Archive</button> : <button onClick={() => void act(b.id, 'unretire')}>Restore</button>}
                    </div>
                  </header>
                  <div className="bg-meta">
                    {b.scopeName} · {day(b.from)} to {day(b.to)} · alerts at {b.alerts.join(', ')}%
                  </div>
                  {b.approved && <p className="ch-note">The approved version ({inr(b.approved.amount)}, {day(b.approved.from)} to {day(b.approved.to)}) stays in force until this one is approved.</p>}
                  {v && (
                    <div className="bg-nums">
                      <div><span>Budget</span><b>{inr(amount)}</b></div>
                      <div><span>Spent</span><b>{inr(v.spent)} <em>{v.used}%</em></b></div>
                      <div><span>{v.remaining < 0 ? 'Over by' : 'Remaining'}</span><b>{inr(Math.abs(v.remaining))}</b></div>
                      <div>
                        <span>{v.phase === 'ended' ? 'Ended' : v.phase === 'scheduled' ? 'Starts' : 'Projected by the end'}</span>
                        <b>{v.phase === 'scheduled' ? day(b.from) : inr(v.projected)}</b>
                        {v.phase === 'active' && <em>{v.runsOutOn ? `Runs out ${short(v.runsOutOn)}` : `${v.daysLeft} days left`}</em>}
                      </div>
                    </div>
                  )}
                  {v && v.phase !== 'scheduled' && <BudgetChart tenantId={tenantId} b={b} from={f?.from ?? b.from} to={f?.to ?? b.to} amount={amount} showTop={isOpen} />}
                  {v && v.phase !== 'scheduled' && (
                    <button className="bg-more" aria-expanded={isOpen} onClick={() => setOpenId(isOpen ? null : b.id)}>
                      {isOpen ? 'Hide usage stats' : 'Usage stats'}
                    </button>
                  )}
                  <div className="of-when">
                    {b.status === 'approved' && b.approvedBy ? `Approved by ${b.approvedBy} on ${when(b.approvedAt)}` : b.status === 'pending' && b.submittedBy ? `Sent for approval by ${b.submittedBy} on ${when(b.submittedAt)}` : `Changed by ${b.updatedBy} on ${when(b.updatedAt)}`}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
