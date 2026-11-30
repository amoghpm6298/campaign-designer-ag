// Offers: the bank's offer menu, managed by its ops team. The designer only
// ever picks a live offer from here, by its reference, and the line the
// customer reads comes from here too. So a change here reaches every campaign,
// and pausing an offer takes it off the menu at once. Every save is checked
// by the server (server/incentives.ts checkIncentive).
import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { apiUrl } from './api';
import type { Tenant } from './types';
import { fetchLogos, scopeNames, shortLogoName, type LogoView } from './v2/api';
import { OfferAskBar, OfferChatModal } from './offers/OfferChat';
import { OfferDetail, laneOf } from './offers/OfferDetail';
import { OfferTypeModal } from './offers/OfferTypeModal';
import './links.css';
import './offers.css';

type CostType = 'flat' | 'pctOfSpend' | 'interest' | 'cardFee';
type Action = 'spend' | 'first_spend' | 'emi_conversion';
interface Cond {
  attribute?: string;
  operator?: string;
  value?: string;
}
export interface Offer {
  id: string;
  label: string;
  size: 'small' | 'big';
  mechanic: string;
  trigger: { action: Action; minAmount?: number; withinDays: number; category?: string };
  costType: CostType;
  cost: { perRedemption?: number; ratePct?: number; capPerCustomer?: number; interestDiscountPctPa?: number; feeByCardType?: Record<string, number> };
  maxCostPerCustomer: number;
  requires: Cond[];
  eligibility: Cond[];
  unmatchedCriteria: string[];
  validFrom: string;
  validTo: string;
  terms: string;
  offerLine: string;
  status: 'live' | 'paused' | 'draft';
  mock?: boolean;
  updatedAt?: string;
  scope?: { logos: string[] } | { all: true };
  kind?: 'cvp' | 'offer';
  spec?: Record<string, unknown>;
  madeBy?: 'agent' | 'ops';
  chatId?: string;
  replaces?: string;
  approvedAt?: string;
  approvedBy?: string;
}
interface SignalInfo {
  key: string;
  label: string;
  type: string;
  values?: string[];
  operators: string[];
}


const ACTION: Record<Action, string> = { spend: 'Spend', first_spend: 'Make a first spend', emi_conversion: 'Convert a purchase to EMI' };
const COST: Record<CostType, string> = { flat: 'A fixed amount', pctOfSpend: 'A share of spend', interest: 'An interest discount', cardFee: 'A card fee waived' };
const STATUS: Record<Offer['status'], string> = { live: 'Live', paused: 'Paused', draft: 'Draft' };
const inr = (n: number | undefined) => (n == null || !Number.isFinite(n) ? '—' : `₹${Math.round(n).toLocaleString('en-IN')}`);

async function getJson<T>(path: string): Promise<T | null> {
  const res = await fetch(apiUrl(path));
  return res.ok ? ((await res.json()) as T) : null;
}
async function post(path: string, body: unknown): Promise<{ ok: boolean; error?: string; problems?: string[] }> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json().catch(() => ({ ok: false, error: `Request failed (${res.status})` }))) as { ok: boolean; error?: string; problems?: string[] };
}

/** What it costs the bank, in a sentence. */
function costText(o: Offer): string {
  const c = o.cost;
  if (o.costType === 'flat') return `${inr(c.perRedemption)} per customer who earns it`;
  if (o.costType === 'pctOfSpend') return `${c.ratePct}% of spend, capped at ${inr(c.capPerCustomer)} a customer`;
  if (o.costType === 'interest') return `${c.interestDiscountPctPa} points a year of interest, at most ${inr(o.maxCostPerCustomer)} a customer`;
  return `The annual fee: ${Object.entries(c.feeByCardType ?? {}).map(([k, v]) => `${k} ${inr(v)}`).join(', ')}`;
}

export function OffersView({ tenant, onOpenItem }: { tenant: Tenant | null; onOpenItem?: (id: string, kind: string) => void }) {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [signals, setSignals] = useState<SignalInfo[]>([]);
  const [logos, setLogos] = useState<LogoView[]>([]);
  const [usage, setUsage] = useState<Record<string, { id: string; name: string; kind: string; state: string }[]>>({});
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ offer: Offer; isNew: boolean } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [chat, setChat] = useState<{ first?: string; chatId?: string } | null>(null);
  const [kindF, setKindF] = useState<'all' | 'cvp' | 'offer'>('all');
  const [cardF, setCardF] = useState<string>('any');
  const [soon, setSoon] = useState(false);
  const [picking, setPicking] = useState(false);
  const tenantId = tenant?.tenantId ?? '';

  const reload = async () => {
    if (!tenantId) return;
    const [r, u] = await Promise.all([
      getJson<{ incentives?: Offer[] }>(`/api/incentives?tenantId=${encodeURIComponent(tenantId)}`).catch(() => null),
      getJson<{ usage?: Record<string, { id: string; name: string; kind: string; state: string }[]> }>(`/api/incentives/usage?tenantId=${encodeURIComponent(tenantId)}`).catch(() => null),
    ]);
    setOffers(r?.incentives ?? []);
    setUsage(u?.usage ?? {});
    setLoading(false);
  };
  useEffect(() => {
    setLoading(true);
    setEditing(null);
    setOpenId(null);
    setCardF('any');
    reload();
    fetchLogos(tenantId).then(setLogos).catch(() => setLogos([]));
    getJson<{ signals?: SignalInfo[] }>(`/api/signals?tenantId=${encodeURIComponent(tenantId)}`)
      .then((r) => setSignals(r?.signals ?? []))
      .catch(() => setSignals([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  if (!tenant) return null;
  const cardsOf = (o: Offer) => scopeNames(o.scope ?? { all: true }, logos) ?? ['All cards'];
  const forCard = (o: Offer) => cardF === 'any' || (cardF === 'all' ? !o.scope || 'all' in o.scope : !o.scope || 'all' in o.scope || o.scope.logos.includes(cardF));
  const shown = offers.filter((o) => (kindF === 'all' || (o.kind ?? 'offer') === kindF) && forCard(o));
  const order: Offer['status'][] = ['live', 'paused'];
  const drafts = shown.filter((o) => o.status === 'draft');
  const rest = shown.filter((o) => o.status !== 'draft').sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.maxCostPerCustomer - b.maxCostPerCustomer);
  const countFor = (id: string) => offers.filter((o) => (kindF === 'all' || (o.kind ?? 'offer') === kindF) && (id === 'any' || (id === 'all' ? !o.scope || 'all' in o.scope : !o.scope || 'all' in o.scope || o.scope.logos.includes(id)))).length;

  const open = (offer: Offer, isNew: boolean) => {
    setProblems([]);
    setEditing({ offer: structuredClone(offer), isNew });
  };
  const save = async () => {
    if (!editing) return;
    setSaving(true);
    const r = await post('/api/incentives', { tenantId, incentive: editing.offer });
    setSaving(false);
    if (!r.ok) return setProblems(r.problems ?? [r.error ?? 'Not saved.']);
    setEditing(null);
    reload();
  };
  const setStatus = async (id: string, status: Offer['status']) => {
    const r = await post('/api/incentives/status', { tenantId, id, status });
    if (r.ok) reload();
  };

  const editForm = editing && (
    <OfferForm
      key={editing.isNew ? 'new' : editing.offer.id}
      draft={editing.offer}
      isNew={editing.isNew}
      signals={signals}
      problems={problems}
      saving={saving}
      onChange={(offer) => setEditing((e) => (e ? { ...e, offer } : e))}
      onCancel={() => setEditing(null)}
      onSave={save}
    />
  );
  const chatModal = chat && (
    <OfferChatModal
      tenantId={tenantId}
      first={chat.first}
      chatId={chat.chatId}
      onClose={() => {
        setChat(null);
        reload();
      }}
      onSaved={reload}
      onOpenOffer={(id) => {
        setChat(null);
        reload().then(() => setOpenId(id));
      }}
    />
  );

  const current = openId ? offers.find((o) => o.id === openId) : null;
  if (current) {
    return (
      <>
        {editForm && <div className="cd-page od-edit">{editForm}</div>}
        <OfferDetail
          offer={current}
          bankName={tenant.displayName}
          cards={cardsOf(current)}
          costText={costText(current)}
          usedIn={usage[current.id] ?? []}
          replaces={current.replaces ? offers.find((o) => o.id === current.replaces) ?? null : null}
          ruleText={(c) => {
            const name = signals.find((x) => x.key === c.attribute)?.label ?? c.attribute;
            if (c.operator === 'Is') return `${name}: ${c.value === 'true' ? 'yes' : 'no'}`;
            return `${name} ${String(c.operator ?? '').toLowerCase()} ${String(c.value ?? '').replace(/,/g, c.operator === 'Between' ? ' and ' : ', ')}`;
          }}
          onBack={() => setOpenId(null)}
          onApprove={async () => {
            const r = (await post('/api/incentives/approve', { tenantId, id: current.id })) as { ok: boolean; error?: string; id?: string };
            if (!r.ok) return r.error ?? 'Not approved.';
            await reload();
            setOpenId(r.id ?? current.id);
            return null;
          }}
          onEdit={() => open(current, false)}
          onPause={() => setStatus(current.id, 'paused')}
          onResume={() => setStatus(current.id, 'live')}
          onContinueChat={() => setChat({ chatId: current.chatId })}
          onOpenItem={(id, kind) => onOpenItem?.(id, kind)}
        />
        {chatModal}
      </>
    );
  }

  const card = (o: Offer) => (
    <button key={o.id} className={`og-card ${o.status}`} onClick={() => setOpenId(o.id)}>
      <span className="og-top">
        <span className={`of-kind ${o.kind ?? 'offer'}`}>{o.kind === 'cvp' ? 'CVP' : 'Offer'}</span>
        {laneOf(o) && <span className="of-type">{laneOf(o)}</span>}
        <span className={`of-status ${o.status}`}>{STATUS[o.status]}</span>
      </span>
      <b className="og-name">{o.label}</b>
      <span className="og-line">{o.offerLine}</span>
      <span className="og-chips">
        {cardsOf(o).map((c) => (
          <span key={c} className="of-logo">
            {c}
          </span>
        ))}
      </span>
      <span className="og-foot">
        <span>Up to {inr(o.maxCostPerCustomer)} a customer</span>
        <span>{(usage[o.id] ?? []).length ? `Used in ${(usage[o.id] ?? []).length}` : o.status === 'live' ? 'Not used yet' : ''}</span>
      </span>
    </button>
  );

  return (
    <div className="cd-page of-page">
      <div className="cd-page-head">
        <div>
          <h1>CVP & Offers</h1>
          <p className="cd-lede">What {tenant.displayName} gives its cardholders. Launch one on its own, wrap it in a flow, or try it in a campaign. Flows and campaigns use only live ones.</p>
        </div>
        {tenant.incentiveMenu && (
          <div className="of-create-wrap">
            <button className="of-create-btn" aria-expanded={soon} onClick={() => setSoon((v) => !v)}>
              <Plus aria-hidden="true" /> Create CVP / Offer
            </button>
            {soon && (
              <div className="of-soon-note" role="status">
                <b>Coming soon</b>
                A step-by-step way to set one up yourself. For now, describe it to the agent in the bar at the bottom of this page.
              </div>
            )}
          </div>
        )}
      </div>

      {!tenant.incentiveMenu && <div className="of-empty">{tenant.displayName} has no offer menu. Its campaigns persuade with messages only.</div>}
      {editForm}

      {tenant.incentiveMenu && (
        <div className="of-filters">
          <div className="of-seg" role="group" aria-label="Show">
            {(['all', 'cvp', 'offer'] as const).map((k) => (
              <button key={k} aria-pressed={kindF === k} onClick={() => setKindF(k)}>
                {k === 'all' ? 'All' : k === 'cvp' ? 'CVPs' : 'Offers'}
              </button>
            ))}
          </div>
          <select id="of-card-filter" className="of-cardsel" aria-label="Card logo" value={cardF} onChange={(e) => setCardF(e.target.value)}>
            {[{ id: 'any', name: 'Any card' }, ...logos.map((l) => ({ id: l.logo_id, name: shortLogoName(l.name) })), { id: 'all', name: 'All cards only' }].map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({countFor(c.id)})
              </option>
            ))}
          </select>
        </div>
      )}

      {tenant.incentiveMenu && loading && <div className="of-empty">Loading…</div>}
      {tenant.incentiveMenu && !loading && !shown.length && <div className="of-empty">Nothing here yet. Ask the agent below to create one.</div>}

      {drafts.length > 0 && (
        <section className="og-sec">
          <h2>
            Drafts waiting for approval <span>{drafts.length}</span>
          </h2>
          <div className="og-grid">{drafts.map(card)}</div>
        </section>
      )}
      {rest.length > 0 && (
        <section className="og-sec">
          {drafts.length > 0 && <h2>Live and paused</h2>}
          <div className="og-grid">{rest.map(card)}</div>
        </section>
      )}

      {tenant.incentiveMenu && (
        <div className="oa-dock">
          <OfferAskBar onOpen={() => setPicking(true)} />
        </div>
      )}
      {picking && (
        <OfferTypeModal
          onClose={() => setPicking(false)}
          onStart={(first) => {
            setPicking(false);
            setChat({ first });
          }}
        />
      )}
      {chatModal}
    </div>
  );
}

function CondRows({ title, hint, rows, signals, onChange }: { title: string; hint: string; rows: Cond[]; signals: SignalInfo[]; onChange: (rows: Cond[]) => void }) {
  const set = (i: number, patch: Cond) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="of-conds wide">
      <span className="of-label">{title}</span>
      <span className="kl-hint">{hint}</span>
      {rows.map((r, i) => {
        const s = signals.find((x) => x.key === r.attribute);
        return (
          <div key={i} className="of-cond-row">
            <select aria-label="Signal" value={r.attribute ?? ''} onChange={(e) => set(i, { attribute: e.target.value, operator: signals.find((x) => x.key === e.target.value)?.operators[0], value: '' })}>
              <option value="">Choose a signal</option>
              {signals.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
            <select aria-label="Operator" value={r.operator ?? ''} onChange={(e) => set(i, { operator: e.target.value })}>
              {(s?.operators ?? []).map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
            {s?.type === 'bool' ? (
              <select aria-label="Value" value={r.value ?? ''} onChange={(e) => set(i, { value: e.target.value })}>
                <option value="">Choose</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            ) : (
              <input aria-label="Value" value={r.value ?? ''} list={s?.values?.length ? `of-v-${s.key}` : undefined} placeholder={r.operator === 'Between' ? 'min,max' : 'Value'} onChange={(e) => set(i, { value: e.target.value })} />
            )}
            {s?.values?.length ? (
              <datalist id={`of-v-${s.key}`}>
                {s.values.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            ) : null}
            <button className="of-x" aria-label="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              ✕
            </button>
          </div>
        );
      })}
      <button className="of-add" onClick={() => onChange([...rows, { attribute: '', operator: '', value: '' }])}>
        + Add a rule
      </button>
    </div>
  );
}

function OfferForm(props: {
  draft: Offer;
  isNew: boolean;
  signals: SignalInfo[];
  problems: string[];
  saving: boolean;
  onChange: (o: Offer) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const { draft: o, isNew, signals, problems, saving, onChange, onCancel, onSave } = props;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, []);
  const set = (patch: Partial<Offer>) => onChange({ ...o, ...patch });
  const setCost = (patch: Offer['cost']) => onChange({ ...o, cost: { ...o.cost, ...patch } });
  const n = (v: string) => (v === '' ? (undefined as unknown as number) : Number(v));
  const fees = Object.entries(o.cost.feeByCardType ?? {});
  const setFees = (rows: [string, number][]) => setCost({ feeByCardType: Object.fromEntries(rows) });

  return (
    <div ref={ref} className="kl-form of-form">
      <div className="kl-grid">
        <label>
          Name
          <input value={o.label} placeholder="₹100 cashback on first spend" onChange={(e) => set({ label: e.target.value })} />
        </label>
        <label>
          Reference
          <input value={o.id} disabled={!isNew} placeholder="cashback_first_spend_100" onChange={(e) => set({ id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
          <span className="kl-hint">{isNew ? 'Lower-case, set once. Campaigns refer to the offer by this.' : 'Set when the offer was created; it never changes.'}</span>
        </label>
        <label className="wide">
          What the customer gets
          <input value={o.mechanic} placeholder="₹100 cashback on a first spend after a gap." onChange={(e) => set({ mechanic: e.target.value })} />
        </label>
        <label className="wide">
          The line the customer reads
          <input value={o.offerLine} placeholder="Get ₹100 cashback on your first spend of ₹1,000+ within 14 days. T&Cs apply." onChange={(e) => set({ offerLine: e.target.value })} />
          <span className="kl-hint">Added to every message that carries this offer, word for word. {o.offerLine.length}/160 characters.</span>
        </label>
        <label className="wide">
          Full terms
          <textarea rows={3} value={o.terms} onChange={(e) => set({ terms: e.target.value })} />
        </label>

        <div className="of-group wide">To earn it</div>
        <label>
          The customer must
          <select value={o.trigger.action} onChange={(e) => set({ trigger: { ...o.trigger, action: e.target.value as Action } })}>
            {(Object.keys(ACTION) as Action[]).map((a) => (
              <option key={a} value={a}>
                {ACTION[a]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Within (days)
          <input type="number" min={1} max={365} value={o.trigger.withinDays ?? ''} onChange={(e) => set({ trigger: { ...o.trigger, withinDays: n(e.target.value) } })} />
        </label>
        <label>
          Minimum amount (₹, optional)
          <input type="number" min={0} value={o.trigger.minAmount ?? ''} onChange={(e) => set({ trigger: { ...o.trigger, minAmount: n(e.target.value) } })} />
        </label>
        <label>
          Category (optional)
          <input value={o.trigger.category ?? ''} placeholder="electronics" onChange={(e) => set({ trigger: { ...o.trigger, category: e.target.value } })} />
        </label>

        <div className="of-group wide">Cost to the bank</div>
        <label>
          Size
          <select value={o.size} onChange={(e) => set({ size: e.target.value as Offer['size'] })}>
            <option value="small">Small offer</option>
            <option value="big">Big offer</option>
          </select>
          <span className="kl-hint">The designer tries small offers before big ones.</span>
        </label>
        <label>
          How it costs the bank
          <select value={o.costType} onChange={(e) => set({ costType: e.target.value as CostType, cost: {} })}>
            {(Object.keys(COST) as CostType[]).map((c) => (
              <option key={c} value={c}>
                {COST[c]}
              </option>
            ))}
          </select>
        </label>
        {o.costType === 'flat' && (
          <label>
            Cost per customer who earns it (₹)
            <input type="number" min={0} value={o.cost.perRedemption ?? ''} onChange={(e) => setCost({ perRedemption: n(e.target.value) })} />
          </label>
        )}
        {o.costType === 'pctOfSpend' && (
          <>
            <label>
              Cost as % of spend
              <input type="number" min={0} step="0.01" value={o.cost.ratePct ?? ''} onChange={(e) => setCost({ ratePct: n(e.target.value) })} />
            </label>
            <label>
              Cap per customer (₹)
              <input type="number" min={0} value={o.cost.capPerCustomer ?? ''} onChange={(e) => setCost({ capPerCustomer: n(e.target.value) })} />
            </label>
          </>
        )}
        {o.costType === 'interest' && (
          <>
            <label>
              Interest given up (points a year)
              <input type="number" min={0} step="0.5" value={o.cost.interestDiscountPctPa ?? ''} onChange={(e) => setCost({ interestDiscountPctPa: n(e.target.value) })} />
            </label>
            <label>
              Most it can cost per customer (₹)
              <input type="number" min={0} value={o.maxCostPerCustomer || ''} onChange={(e) => set({ maxCostPerCustomer: n(e.target.value) })} />
            </label>
          </>
        )}
        {o.costType === 'cardFee' && (
          <div className="of-conds wide">
            <span className="of-label">Annual fee by card type (₹)</span>
            {fees.map(([k, v], i) => (
              <div key={i} className="of-cond-row two">
                <input aria-label="Card type" value={k} placeholder="Card type" onChange={(e) => setFees(fees.map((f, j) => (j === i ? [e.target.value, f[1]] : f)))} />
                <input aria-label="Fee" type="number" min={0} value={Number.isFinite(v) ? v : ''} onChange={(e) => setFees(fees.map((f, j) => (j === i ? [f[0], n(e.target.value)] : f)))} />
                <button className="of-x" aria-label="Remove" onClick={() => setFees(fees.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </div>
            ))}
            <button className="of-add" onClick={() => setFees([...fees, ['', 0]])}>
              + Add a card type
            </button>
          </div>
        )}

        <div className="of-group wide">Dates</div>
        <label>
          Valid from
          <input type="date" value={o.validFrom} onChange={(e) => set({ validFrom: e.target.value })} />
        </label>
        <label>
          Valid to
          <input type="date" value={o.validTo} onChange={(e) => set({ validTo: e.target.value })} />
        </label>

        <div className="of-group wide">Who can get it</div>
        <CondRows title="Must have" hint="Set by the bank's product rules, e.g. EMI eligible. A campaign never grants these." rows={o.requires} signals={signals} onChange={(requires) => set({ requires })} />
        <CondRows title="Meant for" hint="Who the offer is aimed at, beyond the product rules." rows={o.eligibility} signals={signals} onChange={(eligibility) => set({ eligibility })} />
        <label className="wide">
          Checked when the offer is issued (one per line)
          <textarea
            rows={2}
            value={o.unmatchedCriteria.join('\n')}
            placeholder="Not given a fee waiver in the last 12 months"
            onChange={(e) => set({ unmatchedCriteria: e.target.value.split('\n') })}
          />
          <span className="kl-hint">Rules no signal can express. They only narrow who qualifies.</span>
        </label>
        <label>
          Status
          <select value={o.status} onChange={(e) => set({ status: e.target.value as Offer['status'] })}>
            <option value="live">Live: the designer can use it</option>
            <option value="draft">Draft: not offered yet</option>
            <option value="paused">Paused: not offered</option>
          </select>
        </label>
      </div>
      {problems.length > 0 && (
        <ul className="kl-error of-problems">
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      <div className="kl-actions">
        <button className="cd-btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="cd-btn primary" disabled={saving} onClick={onSave}>
          {saving ? 'Saving…' : 'Save offer'}
        </button>
      </div>
    </div>
  );
}
