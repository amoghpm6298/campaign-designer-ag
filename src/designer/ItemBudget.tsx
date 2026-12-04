// An offer, benefit, journey or campaign's budget on its Setup (2026-12-03): its own cap (editable on an offer or
// benefit; a journey or campaign sets it in its cost panel) and every budget in force above it, with what is left.
// Read from /api/budgets/item (server/budgets.ts budgetStatusOf).
import { useEffect, useState } from 'react';
import { apiUrl } from './api';
import { load } from './swr';
import { inr } from './BudgetsView';
import './offers.css';

interface Line {
  id: string;
  name: string;
  level: 'bank' | 'portfolio' | 'program' | 'item';
  scope: string;
  amount: number;
  from: string | null;
  to: string | null;
  spent: number;
  remaining: number;
  used: number;
  runsOutOn: string | null;
  health: 'on_track' | 'at_risk' | 'spent' | 'not_started';
  partial?: boolean;
}
interface Status {
  status: 'ok' | 'at_risk' | 'spent';
  own: Line | null;
  all: Line[];
  asOf: string | null;
}
const LEVEL = { bank: 'Bank', portfolio: 'Portfolio', program: 'Program', item: 'Own cap' } as const;
const short = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function ItemBudget({ tenantId, id, editable, noun }: { tenantId: string; id: string; editable: boolean; noun: string }) {
  const [s, setS] = useState<Status | null>(null);
  const [cap, setCap] = useState('');
  const [msg, setMsg] = useState('');
  const [tick, setTick] = useState(0);
  // Drawn at once from the kept answer (prefetched with the item's Overview), then refreshed (2026-12-04: it was the
  // last part of Setup to appear, waiting behind the page's other requests).
  useEffect(() => {
    const r = load<Status>(
      `/api/budgets/item?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(id)}`,
      (d) => {
        setS(d);
        setCap(d.own ? String(d.own.amount) : '');
      },
      () => setS({ status: 'ok', own: null, all: [], asOf: null }),
    );
    return r.cancel;
  }, [tenantId, id, tick]);
  const saveCap = async () => {
    const res = await fetch(apiUrl('/api/budgets/cap'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId, id, cap: cap.trim() ? Number(cap.replace(/[^0-9.]/g, '')) : null }) });
    const r = (await res.json().catch(() => ({ ok: false }))) as { ok: boolean; error?: string };
    setMsg(r.ok ? (cap.trim() ? 'Saved. New issuing stops once it is spent.' : 'Removed.') : (r.error ?? 'Not saved.'));
    setTick((t) => t + 1);
  };
  if (!s) return <p className="od-muted">Loading its budgets…</p>;
  const row = (l: Line) => (
    <div key={`${l.level}-${l.id}`} className="bs-line">
      {/* Scope first, as a tag (Nimit, 2026-12-04): which level the budget is at reads before its name. */}
      <div className="bs-top">
        <span className={`bs-scope ${l.level}`}>
          {LEVEL[l.level]}
          {l.level !== 'item' && l.level !== 'bank' ? ` · ${l.scope}` : ''}
        </span>
        <b>{l.name}</b>
      </div>
      {l.from && l.to && <div className="bs-sub">{`${short(l.from)} to ${short(l.to)}`}</div>}
      <div className="bs-left">
        {l.remaining < 0 ? `${inr(-l.remaining)} over` : `${inr(l.remaining)} left`} of {inr(l.amount)}
        {l.runsOutOn ? `, runs out ${short(l.runsOutOn)}` : ''}
        {l.partial && l.health === 'spent' ? `. Not issued to ${l.scope} holders.` : ''}
      </div>
    </div>
  );
  // A budget over only some of its products matters here only once it has stopped issuing to them.
  const shown = s.all.filter((l) => !l.partial || l.health === 'spent');
  return (
    <div className="bs-box">
      {s.status === 'spent' && <p className="bs-stop">A budget it falls under is spent, so new issuing has stopped. Offers already given still pay out.</p>}
      {editable ? (
        <div className="bs-cap">
          Its own budget: ₹
          <input inputMode="numeric" placeholder="none" value={cap} aria-label="Its own budget in rupees" onChange={(e) => setCap(e.target.value)} />
          <button onClick={() => void saveCap()}>Save</button>
          {cap.trim() && Number(cap.replace(/[^0-9.]/g, '')) > 0 && <span className="od-muted">{inr(Number(cap.replace(/[^0-9.]/g, '')))} over its life</span>}
          {msg && <span className="od-muted">{msg}</span>}
        </div>
      ) : (
        !s.own && <p className="bs-note">No cap of its own. Set one in the {noun}’s cost panel.</p>
      )}
      {(s.own || shown.length > 0) && <h4 className="bs-head">Active budgets</h4>}
      {s.own && row(s.own)}
      {shown.map(row)}
      {!shown.length && <p className="bs-note">No bank, portfolio or program budget covers it. Add one on the Budgets page.</p>}
      {s.asOf && <p className="bs-note">Spend as of {short(s.asOf)}, the data’s last day.</p>}
    </div>
  );
}
