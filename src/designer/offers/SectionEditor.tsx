// Edit one Setup section of an offer or benefit in a window (Nimit, 2026-12-04: "give edit option on every section,
// and open individual modal"). Saved straight onto the item: there is no approval flow yet, so this works like the
// cap already did. The server runs the same checks as any save and works out the cost and mechanic again
// (server/offerAgent/sectionEdit.ts). Merchant and category lists are left to the offer agent.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Trash2, X } from 'lucide-react';
import { apiUrl } from '../api';
import { termPoints } from '../../data/offerSetup';

type Doc = Record<string, any>;
type Field =
  | { kind: 'text' | 'textarea' | 'number' | 'date'; path: string; label: string; hint?: string; max?: number }
  | { kind: 'select'; path: string; label: string; options: [string, string][] }
  | { kind: 'toggle'; path: string; label: string; on: string; off: string }
  | { kind: 'limits' | 'calc' | 'minTxn' | 'cohorts' | 'posting'; path: string; label: string };

const MS_PERIODS: [string, string][] = [
  ['DAY', 'Day'],
  ['WEEK', 'Week'],
  ['CALENDAR_MONTH', 'Calendar month'],
  ['BILLING_MONTH', 'Billing month'],
  ['QUARTER', 'Quarter'],
  ['CALENDAR_YEAR', 'Calendar year'],
  ['ANNIVERSARY_YEAR', 'Card anniversary year'],
  ['ACCOUNT_CREATION_DATE', 'From account opening'],
  ['CUSTOMER_WINDOW', "The customer's own window"],
];
const USAGE_PERIODS: [string, string][] = [
  ['DAY', 'Day'],
  ['WEEK', 'Week'],
  ['MONTH', 'Month'],
  ['BILLING_CYCLE', 'Billing cycle'],
  ['QUARTER', 'Quarter'],
  ['ANNUAL', 'Year'],
  ['LIFETIME', 'Lifetime'],
];

const get = (d: Doc, path: string) => path.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), d);
function set(d: Doc, path: string, v: unknown): Doc {
  const out = structuredClone(d);
  const keys = path.split('.');
  let o = out;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys[keys.length - 1]] = v;
  return out;
}
const isAgent = (s: Doc) => !!(s.offerType || s.calculation || s.transactionEligibility || s.milestone || s.balance || s.event);
const num = (v: string) => (v.trim() === '' ? null : Number(v));

/** The fields a section's window shows, for this item. Null: nothing here can be edited in a window. */
export function sectionFields(key: string, o: Doc): { title: string; fields: Field[]; note?: string } | null {
  const s = (o.spec ?? {}) as Doc;
  const agent = isAgent(s);
  const own = s.startsOn === 'OPT_IN' || s.startsOn === 'GIVEN';
  if (key === 'basics')
    return agent
      ? {
          title: 'Basic details',
          fields: [
            { kind: 'text', path: 'spec.name', label: 'Name' },
            { kind: 'textarea', path: 'offerLine', label: 'Customer line', hint: 'The line customers read. At most 160 characters, no link.', max: 160 },
            { kind: 'textarea', path: 'spec.description', label: 'Description' },
            { kind: 'date', path: 'spec.startAt', label: 'Starts' },
            { kind: 'date', path: 'spec.endAt', label: 'Ends' },
            ...(own ? [{ kind: 'number', path: 'spec.windowDays', label: 'Days for each customer', hint: 'Counted from when they opt in or are given it.' } as Field] : []),
          ],
          note: 'Cards and program type are fixed once an item is made.',
        }
      : {
          title: 'Basic details',
          fields: [
            { kind: 'text', path: 'label', label: 'Name' },
            { kind: 'textarea', path: 'offerLine', label: 'Customer line', hint: 'At most 160 characters, no link.', max: 160 },
            { kind: 'date', path: 'validFrom', label: 'Starts' },
            { kind: 'date', path: 'validTo', label: 'Ends' },
          ],
          note: 'Cards are fixed once an item is made.',
        };
  if (key === 'terms') return { title: 'Full terms', fields: [{ kind: 'textarea', path: 'terms', label: 'Terms', hint: 'One point per line, each a short sentence. Customers see them as a list.' }] };
  if (!agent) {
    if (key === 'Transaction eligibility')
      return {
        title: key,
        fields: [
          { kind: 'number', path: 'trigger.minAmount', label: 'Smallest purchase that counts (₹)' },
          { kind: 'text', path: 'trigger.category', label: 'Earned on (category)', hint: 'Leave empty for every purchase.' },
          { kind: 'number', path: 'trigger.withinDays', label: 'Within (days)' },
        ],
      };
    if (key === 'Offer calculation')
      return {
        title: key,
        fields: [
          { kind: 'textarea', path: 'mechanic', label: 'How it works' },
          ...(o.cost?.ratePct != null ? [{ kind: 'number', path: 'cost.ratePct', label: 'Rate (% of spend)' } as Field] : []),
          ...(o.cost?.capPerCustomer != null ? [{ kind: 'number', path: 'cost.capPerCustomer', label: 'Most one customer can earn (₹)' } as Field] : []),
          ...(o.cost?.perRedemption != null ? [{ kind: 'number', path: 'cost.perRedemption', label: 'Reward each time (₹)' } as Field] : []),
        ],
      };
    return null;
  }
  switch (key) {
    case 'Customer eligibility':
      return { title: key, fields: [{ kind: 'cohorts', path: 'spec.customerEligibility.cohorts', label: 'Certified Cohorts' }], note: 'Who holds the cards is set by its cards in Basic details.' };
    case 'Milestone':
      return {
        title: key,
        fields: [
          { kind: 'select', path: 'spec.milestone.measure', label: 'Aggregate by', options: [['SPEND', 'Total spend'], ['COUNT', 'Count of transactions']] },
          { kind: 'number', path: 'spec.milestone.threshold', label: s.milestone?.measure === 'COUNT' ? 'Threshold (transactions)' : 'Threshold (₹)' },
          { kind: 'select', path: 'spec.milestone.period', label: 'Cycle period', options: MS_PERIODS },
          { kind: 'number', path: 'spec.milestone.cycles', label: 'Number of cycles', hint: 'Leave empty: until the offer ends.' },
        ],
      };
    case 'Balance target':
      return {
        title: key,
        fields: [
          { kind: 'number', path: 'spec.balance.threshold', label: 'Target (₹)' },
          { kind: 'number', path: 'spec.balance.cycles', label: 'Number of cycles' },
          { kind: 'number', path: 'spec.balance.holdDays', label: 'Held for (days)' },
        ],
      };
    case 'Event':
      return { title: key, fields: [{ kind: 'number', path: 'spec.event.minAmount', label: 'Smallest amount that counts (₹)', hint: 'Leave empty for any amount.' }] };
    case 'Transaction eligibility':
      return {
        title: key,
        fields: [
          { kind: 'minTxn', path: 'spec.transactionEligibility.groups', label: 'Smallest purchase that counts (₹)' },
          { kind: 'select', path: 'spec.transactionEligibility.processingDate', label: 'Counted on', options: [['TRANSACTION_DATE', 'The transaction date'], ['POSTING_DATE', 'The posting date']] },
        ],
        note: 'To change which merchants or categories count, ask the offer agent.',
      };
    case 'Offer calculation':
      return s.calculation ? { title: key, fields: [{ kind: 'calc', path: 'spec.calculation', label: 'Reward' }] } : null;
    case 'Capping':
      return { title: key, fields: [{ kind: 'limits', path: 'spec.usageLimits', label: 'Usage limits' }], note: "Its own budget is in the Budget step. The bank's caps are set for the whole bank." };
    case 'Posting':
      return { title: key, fields: [{ kind: 'posting', path: 'spec.posting', label: 'Posting' }] };
    case 'Other rules':
      return { title: key, fields: [{ kind: 'toggle', path: 'spec.allowReversal', label: 'Refunds and reversals', on: 'Take the reward back', off: 'Keep the reward' }] };
  }
  return null;
}

export function SectionEditor({ tenantId, offer, section, onClose, onSaved }: { tenantId: string; offer: Doc; section: string; onClose: () => void; onSaved: () => void }) {
  const def = useMemo(() => sectionFields(section, offer), [section, offer]);
  // Terms open one point per line (a paragraph from before is split into its sentences) and are saved that way.
  const start = useMemo(() => {
    const d = structuredClone(offer);
    if (section === 'terms') d.terms = termPoints(d.terms).join('\n');
    return d;
  }, [offer, section]);
  const [doc, setDoc] = useState<Doc>(start);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const [cohorts, setCohorts] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input, textarea, select')?.focus();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, onClose]);
  useEffect(() => {
    if (!def?.fields.some((f) => f.kind === 'cohorts')) return;
    fetch(apiUrl(`/api/cohorts?tenantId=${encodeURIComponent(tenantId)}`))
      .then((r) => r.json())
      .then((b: { cohorts?: { id: string; name: string; status: string }[] }) => setCohorts((b.cohorts ?? []).filter((c) => c.status === 'approved')))
      .catch(() => undefined);
  }, [def, tenantId]);
  if (!def) return null;

  const upd = (path: string, v: unknown) => setDoc((d) => set(d, path, v));
  const changes = def.fields.map((f) => ({ path: f.path, value: get(doc, f.path) ?? null })).filter((c) => JSON.stringify(c.value) !== JSON.stringify(get(start, c.path) ?? null));
  const save = async () => {
    if (!changes.length) return onClose();
    setBusy(true);
    setErr('');
    try {
      const r = await fetch(apiUrl('/api/incentives/section'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId, id: offer.id, changes }) });
      const b = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!b.ok) throw new Error(b.error || 'Could not save.');
      onSaved();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const cash = offer.spec?.outcomeType === 'CASHBACK';
  const unit = cash ? '₹' : 'points';

  const input = (f: Field) => {
    const v = get(doc, f.path);
    switch (f.kind) {
      case 'text':
        return <input value={v ?? ''} onChange={(e) => upd(f.path, e.target.value)} />;
      case 'textarea':
        return <textarea rows={f.path === 'terms' ? 10 : 3} maxLength={f.max} value={v ?? ''} onChange={(e) => upd(f.path, e.target.value)} />;
      case 'number':
        return <input type="number" min={0} value={v ?? ''} onChange={(e) => upd(f.path, num(e.target.value))} />;
      case 'date': {
        const orig = String(get(start, f.path) ?? '');
        return <input type="date" value={String(v ?? '').slice(0, 10)} onChange={(e) => upd(f.path, e.target.value ? e.target.value + (orig.length > 10 ? orig.slice(10) : '') : null)} />;
      }
      case 'select':
        return (
          <select value={v ?? ''} onChange={(e) => upd(f.path, e.target.value)}>
            {f.options.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        );
      case 'toggle':
        return (
          <div className="se-seg" role="radiogroup" aria-label={f.label}>
            {[true, false].map((on) => (
              <button key={String(on)} type="button" role="radio" aria-checked={!!v === on} className={!!v === on ? 'on' : ''} onClick={() => upd(f.path, on)}>
                {on ? f.on : f.off}
              </button>
            ))}
          </div>
        );
      case 'minTxn': {
        // The TXN_AMOUNT "at least" condition, in every group (all groups share it when it is set here).
        const groups: Doc[][] = structuredClone(v ?? []);
        const cur = groups.flat().find((c) => c?.attribute === 'TXN_AMOUNT' && c.operator === 'GTE')?.value;
        const write = (amt: number | null) => {
          const g = (groups.length ? groups : [[]]).map((grp) => grp.filter((c) => !(c?.attribute === 'TXN_AMOUNT' && c.operator === 'GTE')));
          upd(f.path, amt ? g.map((grp) => [...grp, { attribute: 'TXN_AMOUNT', operator: 'GTE', value: amt }]) : g.filter((grp) => grp.length));
        };
        return <input type="number" min={0} value={cur ?? ''} placeholder="Any amount" onChange={(e) => write(num(e.target.value))} />;
      }
      case 'calc': {
        const c: Doc = v ?? {};
        const n = (k: string, label: string) => (
          <label className="se-mini" key={k}>
            <span>{label}</span>
            <input type="number" min={0} value={c[k] ?? ''} onChange={(e) => upd(f.path, { ...c, [k]: num(e.target.value) })} />
          </label>
        );
        if (c.type === 'SLAB') {
          const slabs: Doc[] = c.slabs ?? [];
          const pct = c.slabType && c.slabType !== 'FLAT';
          const put = (i: number, k: string, val: number | null) => upd(f.path, { ...c, slabs: slabs.map((x, j) => (j === i ? { ...x, [k]: val } : x)) });
          return (
            <div className="se-list">
              {slabs.map((x, i) => (
                <div className="se-line" key={i}>
                  <label className="se-mini"><span>From ₹</span><input type="number" min={0} value={x.from ?? ''} onChange={(e) => put(i, 'from', num(e.target.value))} /></label>
                  <label className="se-mini"><span>To ₹</span><input type="number" min={0} value={x.to ?? ''} placeholder="and above" onChange={(e) => put(i, 'to', num(e.target.value))} /></label>
                  <label className="se-mini"><span>{pct ? 'Percent' : `Reward (${unit})`}</span><input type="number" min={0} value={(pct ? x.percent : x.points) ?? ''} onChange={(e) => put(i, pct ? 'percent' : 'points', num(e.target.value))} /></label>
                  <button type="button" className="se-x" aria-label="Remove this band" onClick={() => upd(f.path, { ...c, slabs: slabs.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
                </div>
              ))}
              <button type="button" className="se-add" onClick={() => upd(f.path, { ...c, slabs: [...slabs, { from: slabs.length ? (slabs[slabs.length - 1].to ?? 0) : 0, to: null }] })}><Plus size={14} /> Add a band</button>
            </div>
          );
        }
        const parts: [string, string][] =
          c.type === 'FLAT' ? [['points', `Reward each time (${unit})`]]
          : c.type === 'FLAT_MULTIPLIER' ? [['points', `Reward (${unit})`], ['perAmount', 'For every ₹ spent']]
          : c.type === 'OUTCOME_MULTIPLIER' ? [['multiplier', 'Multiplier']]
          : [['percent', 'Percent of the purchase'], ...(c.type === 'HIGHER_OF_PCT_OR_X' || c.type === 'PERCENT_WITH_MIN_MAX' ? [['minPoints', `At least (${unit})`] as [string, string]] : []), ...(c.type === 'LOWER_OF_PCT_OR_X' || c.type === 'PERCENT_WITH_MIN_MAX' ? [['maxPoints', `At most per purchase (${unit})`] as [string, string]] : [])];
        return <div className="se-line">{parts.map(([k, l]) => n(k, l))}</div>;
      }
      case 'limits': {
        const rows: Doc[] = v ?? [];
        const key = cash ? 'maxAmount' : 'maxPoints';
        const put = (i: number, k: string, val: unknown) => upd(f.path, rows.map((x, j) => (j === i ? { ...x, [k]: val } : x)));
        return (
          <div className="se-list">
            {!rows.length && <p className="se-empty">No usage limit.</p>}
            {rows.map((x, i) => (
              <div className="se-line" key={i}>
                <label className="se-mini"><span>Per</span>
                  <select value={x.period ?? 'MONTH'} onChange={(e) => put(i, 'period', e.target.value)}>
                    {USAGE_PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
                <label className="se-mini"><span>Times</span><input type="number" min={0} value={x.maxCount ?? ''} placeholder="Any" onChange={(e) => put(i, 'maxCount', num(e.target.value))} /></label>
                <label className="se-mini"><span>Up to ({unit})</span><input type="number" min={0} value={x[key] ?? ''} placeholder="Any" onChange={(e) => put(i, key, num(e.target.value))} /></label>
                <button type="button" className="se-x" aria-label="Remove this limit" onClick={() => upd(f.path, rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
              </div>
            ))}
            <button type="button" className="se-add" onClick={() => upd(f.path, [...rows, { period: 'MONTH' }])}><Plus size={14} /> Add a limit</button>
          </div>
        );
      }
      case 'posting': {
        const p: Doc = v ?? { enabled: true, mode: 'SCHEDULED', daysAfter: 0, trigger: 'TRANSACTION' };
        const put = (k: string, val: unknown) => upd(f.path, { ...p, [k]: val });
        const on = p.enabled !== false;
        return (
          <div className="se-list">
            <div className="se-seg" role="radiogroup" aria-label="Posting">
              <button type="button" role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => put('enabled', true)}>Credit it to the customer</button>
              <button type="button" role="radio" aria-checked={!on} className={!on ? 'on' : ''} onClick={() => put('enabled', false)}>Show only, nothing credited</button>
            </div>
            {on && (
              <>
                <div className="se-line">
                  <label className="se-mini"><span>When</span>
                    <select value={p.mode ?? 'SCHEDULED'} onChange={(e) => put('mode', e.target.value)}>
                      <option value="IMMEDIATELY">Immediately</option>
                      <option value="SCHEDULED">After some days</option>
                    </select>
                  </label>
                  {p.mode !== 'IMMEDIATELY' && (
                    <>
                      <label className="se-mini"><span>Days after</span><input type="number" min={0} value={p.daysAfter ?? ''} onChange={(e) => put('daysAfter', num(e.target.value))} /></label>
                      <label className="se-mini"><span>The</span>
                        <select value={p.trigger ?? 'TRANSACTION'} onChange={(e) => put('trigger', e.target.value)}>
                          <option value="TRANSACTION">Transaction</option>
                          <option value="BILLING">Bill</option>
                          <option value="SUBSCRIPTION_END">Subscription end</option>
                        </select>
                      </label>
                    </>
                  )}
                  <label className="se-mini"><span>Expires after (days)</span><input type="number" min={0} value={p.expiryDays ?? ''} placeholder="Never" onChange={(e) => put('expiryDays', num(e.target.value))} /></label>
                </div>
                <label className="se-mini wide"><span>Statement line</span><input value={p.narration ?? ''} onChange={(e) => put('narration', e.target.value)} /></label>
                <label className="se-mini wide"><span>Reversal line</span><input value={p.reversalNarration ?? ''} onChange={(e) => put('reversalNarration', e.target.value)} /></label>
              </>
            )}
          </div>
        );
      }
      case 'cohorts': {
        const rows: Doc[] = v ?? [];
        const left = cohorts.filter((c) => !rows.some((r) => r.id === c.id));
        return (
          <div className="se-list">
            {!rows.length && <p className="se-empty">No cohorts: everyone who holds its cards.</p>}
            {rows.map((x, i) => (
              <div className="se-line" key={x.id}>
                <span className="se-cohort">{x.name || x.id}</span>
                <select aria-label={`Rule for ${x.name || x.id}`} value={x.rule ?? 'IN'} onChange={(e) => upd(f.path, rows.map((r, j) => (j === i ? { ...r, rule: e.target.value } : r)))}>
                  <option value="IN">Only people in it</option>
                  <option value="NOT_IN">Leave them out</option>
                </select>
                <button type="button" className="se-x" aria-label={`Remove ${x.name || x.id}`} onClick={() => upd(f.path, rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
              </div>
            ))}
            {left.length > 0 && (
              <select className="se-addsel" value="" aria-label="Add a cohort" onChange={(e) => { const c = cohorts.find((k) => k.id === e.target.value); if (c) upd(f.path, [...rows, { id: c.id, name: c.name, rule: 'IN' }]); }}>
                <option value="">+ Add an approved cohort…</option>
                {left.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </div>
        );
      }
    }
  };

  const live = offer.status === 'live';
  return createPortal(
    <div className="im-back de-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={box} className="im de se" role="dialog" aria-modal="true" aria-labelledby="se-title" tabIndex={-1}>
        <header className="im-head">
          <div>
            <h2 id="se-title">Edit {def.title.toLowerCase()}</h2>
            <p className="de-sub">{live ? `Saved straight onto the live ${offer.kind === 'cvp' ? 'benefit' : 'offer'}: customers get the change at once.` : 'Saved onto the draft.'}</p>
          </div>
          <button className="fpm-x" onClick={onClose} aria-label="Close" disabled={busy}>
            <X size={18} />
          </button>
        </header>
        <div className="im-body">
          {def.fields.map((f) => (
            <div key={f.path} className="de-field">
              <span className="de-label">{f.label}</span>
              {input(f)}
              {'hint' in f && f.hint && <span className="de-hint">{f.hint}</span>}
            </div>
          ))}
          {def.note && <p className="de-hint">{def.note}</p>}
        </div>
        <footer className="im-actions">
          {err && <p className="de-err">{err}</p>}
          <button className="ot-cancel" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="ot-go" onClick={() => void save()} disabled={busy || !changes.length}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
