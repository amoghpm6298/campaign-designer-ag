// Offers: the bank's offer menu, managed by its ops team. The designer only
// ever picks a live offer from here, by its reference, and the line the
// customer reads comes from here too. So a change here reaches every campaign,
// and pausing an offer takes it off the menu at once. Every save is checked
// by the server (server/incentives.ts checkIncentive).
import { setUrl, urlParam, useUrlChange } from './route';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Plus } from 'lucide-react';
import { apiUrl } from './api';
import type { Tenant } from './types';
import { fetchLogos, peekLogos, scopeNames, shortLogoName, type LogoView } from './v2/api';
import { OfferChatModal } from './offers/OfferChat';
import { DashboardsSection } from './analyst/Dashboards';
import { OfferDetail, laneOf } from './offers/OfferDetail';
import { LANE } from '../data/offerSetup';
import { OfferTypeModal } from './offers/OfferTypeModal';
import { ProductPicker } from './ProductPicker';
import './links.css';
import { getFresh, peek } from './swr';
import './offers.css';
import './cards.css';

type CostType = 'flat' | 'pctOfSpend' | 'interest' | 'cardFee' | 'pctOfBalanceGrowth' | 'rateBonus';
type Action = 'spend' | 'first_spend' | 'emi_conversion' | 'deposit' | 'balance_maintained' | 'first_funding' | 'salary_credit' | 'mandate_setup' | 'reactivation' | 'debit_activation' | 'debit_spend';
interface Cond {
  attribute?: string;
  operator?: string;
  value?: string;
}
/** "Opt-in · 7 days each" / "From when given · 7 days each" for offers whose window starts per customer; nothing for fixed dates. */
export function windowLabel(o: Pick<Offer, 'startsOn' | 'trigger'>): string | null {
  if (o.startsOn === 'opt_in') return `Opt-in · ${o.trigger.withinDays} days each`;
  if (o.startsOn === 'given') return `From when given · ${o.trigger.withinDays} days each`;
  return null;
}

type Line = 'credit_card' | 'savings' | 'debit_card';
const LINES: Line[] = ['credit_card', 'savings', 'debit_card'];
const LINE_TITLE: Record<Line, string> = { credit_card: 'Credit cards', savings: 'Savings accounts', debit_card: 'Debit cards' };
const ALL_OF: Record<Line, string> = { credit_card: 'All cards', savings: 'All savings accounts', debit_card: 'All debit cards' };

export interface Offer {
  id: string;
  /** The product type it is for (absent: credit cards). */
  line?: 'credit_card' | 'savings' | 'debit_card';
  label: string;
  size: 'small' | 'big';
  mechanic: string;
  trigger: { action: Action; minAmount?: number; withinDays: number; category?: string };
  costType: CostType;
  cost: { perRedemption?: number; ratePct?: number; capPerCustomer?: number; interestDiscountPctPa?: number; feeByCardType?: Record<string, number>; bonusBps?: number };
  maxCostPerCustomer: number;
  requires: Cond[];
  eligibility: Cond[];
  unmatchedCriteria: string[];
  validFrom: string;
  validTo: string;
  /** When each customer's window starts (server/incentives.ts). */
  startsOn?: 'fixed' | 'opt_in' | 'given';
  joinBy?: string;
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


const ACTION: Record<Action, string> = {
  spend: 'Spend',
  first_spend: 'Make a first spend',
  emi_conversion: 'Convert a purchase to EMI',
  deposit: 'Grow their balance',
  balance_maintained: 'Keep a balance',
  first_funding: 'Fund a new account',
  salary_credit: 'Get their salary credited',
  mandate_setup: 'Set up autopay',
  reactivation: 'Transact from a quiet account',
  debit_activation: 'Activate their debit card',
  debit_spend: 'Spend on their debit card',
};
/** The customer actions by product type, for the form's grouped list. */
const ACTION_GROUPS: [string, Action[]][] = [
  ['Credit cards', ['spend', 'first_spend', 'emi_conversion']],
  ['Savings accounts', ['deposit', 'balance_maintained', 'first_funding', 'salary_credit', 'mandate_setup', 'reactivation']],
  ['Debit cards', ['debit_activation', 'debit_spend']],
];
const COST: Record<CostType, string> = { flat: 'A fixed amount', pctOfSpend: 'A share of spend', interest: 'An interest discount', cardFee: 'A card fee waived', pctOfBalanceGrowth: 'A share of the balance growth', rateBonus: 'Extra interest on the balance' };
const STATUS: Record<Offer['status'], string> = { live: 'Live', paused: 'Paused', draft: 'Draft' };
/** The status shown and filtered on: a live offer before its start date is Scheduled, after its end date Ended. */
type ShownStatus = 'draft' | 'scheduled' | 'live' | 'paused' | 'ended';
const SHOWN_STATUSES: { key: ShownStatus; label: string; hint: string }[] = [
  // Live first, then Scheduled, then Draft (Nimit, 2026-12-04).
  { key: 'live', label: 'Live', hint: 'Approved and within its dates' },
  { key: 'scheduled', label: 'Scheduled', hint: 'Approved, before its start date' },
  { key: 'draft', label: 'Draft', hint: 'Waiting for approval' },
  { key: 'paused', label: 'Paused', hint: 'Stopped by hand; can go live again' },
  { key: 'ended', label: 'Ended', hint: 'Past its end date' },
];
const todayIso = () => new Date().toISOString().slice(0, 10);
function statusOf(o: { status: 'live' | 'paused' | 'draft'; validFrom?: string; validTo?: string }): ShownStatus {
  if (o.status !== 'live') return o.status;
  if (o.validFrom && o.validFrom > todayIso()) return 'scheduled';
  if (o.validTo && o.validTo < todayIso()) return 'ended';
  return 'live';
}
const inr = (n: number | undefined) => (n == null || !Number.isFinite(n) ? '—' : `₹${Math.round(n).toLocaleString('en-IN')}`);

// Answers are kept (swr.ts) so the page opens at once on what it showed last time.
const getJson = <T,>(path: string): Promise<T | null> => getFresh<T>(path).catch(() => null);
const incentivesPath = (t: string) => `/api/incentives?tenantId=${encodeURIComponent(t)}`;
const usagePath = (t: string) => `/api/incentives/usage?tenantId=${encodeURIComponent(t)}`;
type Usage = Record<string, UsedIn[]>;
export type UsedIn = { id: string; name: string; kind: string; state: string; groups?: string[]; startDate?: string | null; endDate?: string | null };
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
  if (o.costType === 'pctOfBalanceGrowth') return `${c.ratePct}% of the balance growth, capped at ${inr(c.capPerCustomer)} a customer`;
  if (o.costType === 'rateBonus') return `${c.bonusBps} basis points a year extra interest, capped at ${inr(c.capPerCustomer)} a customer`;
  return `The annual fee: ${Object.entries(c.feeByCardType ?? {}).map(([k, v]) => `${k} ${inr(v)}`).join(', ')}`;
}

export function OffersView({ tenant, kind, onOpenItem, onFocus, onCompose }: { tenant: Tenant | null; kind: 'cvp' | 'offer'; onOpenItem?: (id: string, kind: string) => void; onFocus?: (f: { id: string; label: string } | null) => void; onCompose?: (kind: 'flow' | 'campaign', text: string) => void }) {
  const isBenefit = kind === 'cvp';
  const keptOffers = tenant ? peek<{ incentives?: Offer[] }>(incentivesPath(tenant.tenantId))?.incentives : undefined;
  const [offers, setOffers] = useState<Offer[]>(() => keptOffers ?? []);
  const [signals, setSignals] = useState<SignalInfo[]>([]);
  const [logos, setLogos] = useState<LogoView[]>(() => (tenant && peekLogos(tenant.tenantId)) || []);
  const [usage, setUsage] = useState<Usage>(() => (tenant && peek<{ usage?: Usage }>(usagePath(tenant.tenantId))?.usage) || {});
  const [loading, setLoading] = useState(!keptOffers);
  const [editing, setEditing] = useState<{ offer: Offer; isNew: boolean } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // The open offer or benefit is in the address (?item=…, src/designer/route.ts): a refresh or a link reopens it, and
  // Back returns to the list.
  const [openId, setOpenIdState] = useState<string | null>(() => urlParam('item'));
  const setOpenId = (id: string | null) => {
    setOpenIdState(id);
    setUrl({ item: id, panel: null }, 'push');
  };
  useUrlChange(useCallback(() => setOpenIdState(urlParam('item')), []));
  const [chat, setChat] = useState<{ first?: string; chatId?: string } | null>(null);
  const [cardF, setCardF] = useState<string>('any');
  /** Product type filter (bank-wide since 2026-12-02): all, or credit cards, savings accounts, debit cards. */
  const [lineF, setLineF] = useState<'all' | Line>('all');
  const [picking, setPicking] = useState(false);
  /** The page shows the latest 6; "See all" shows every one. */
  const [all, setAll] = useState(false);
  /** One filter bar, the same on Benefits, Offers, Journeys and Campaigns (Nimit, 2026-12-02): status on the left, one
   *  Product dropdown on the right, and a type chip with × only while a card's type is being filtered on. */
  const [statusF, setStatusF] = useState<'all' | ShownStatus>('all');
  const [typeF, setTypeF] = useState<string | null>(null);
  const tenantId = tenant?.tenantId ?? '';

  const reload = async () => {
    if (!tenantId) return;
    const [r, u] = await Promise.all([
      getJson<{ incentives?: Offer[] }>(incentivesPath(tenantId)),
      getJson<{ usage?: Usage }>(usagePath(tenantId)),
    ]);
    setOffers(r?.incentives ?? []);
    setUsage(u?.usage ?? {});
    setLoading(false);
  };
  useEffect(() => {
    const kept = peek<{ incentives?: Offer[] }>(incentivesPath(tenantId))?.incentives;
    if (kept) setOffers(kept);
    setLoading(!kept);
    setEditing(null);
    // No reset of the open item here: this runs on load, and the item may come from the address (a link or refresh).
    // A bank switch remounts the page and clears the address (DesignerShell).
    setCardF('any');
    reload();
    fetchLogos(tenantId).then(setLogos).catch(() => setLogos([]));
    getJson<{ signals?: SignalInfo[] }>(`/api/signals?tenantId=${encodeURIComponent(tenantId)}`)
      .then((r) => setSignals(r?.signals ?? []))
      .catch(() => setSignals([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);
  // The page's agent made a draft (reload), or wants one opened.
  useEffect(() => {
    const made = () => void reload();
    const openIt = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail.id;
      void reload().then(() => setOpenId(id));
    };
    window.addEventListener('agent:made', made);
    window.addEventListener('offers:open', openIt);
    return () => {
      window.removeEventListener('agent:made', made);
      window.removeEventListener('offers:open', openIt);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  if (!tenant) return null;
  const lineOfOffer = (o: Offer): Line => o.line ?? 'credit_card';
  const cardsOf = (o: Offer) => (o.scope && 'logos' in o.scope && lineOfOffer(o) !== 'credit_card' && o.scope.logos.length === logos.filter((l) => (l.line ?? 'credit_card') === lineOfOffer(o)).length ? [ALL_OF[lineOfOffer(o)]] : !o.scope || 'all' in o.scope ? [ALL_OF[lineOfOffer(o)]] : scopeNames(o.scope, logos)) ?? [ALL_OF[lineOfOffer(o)]];
  const forLine = (o: Offer) => lineF === 'all' || lineOfOffer(o) === lineF;
  const forCard = (o: Offer) => cardF === 'any' || (cardF === 'all' ? !o.scope || 'all' in o.scope : !o.scope || 'all' in o.scope || o.scope.logos.includes(cardF));
  // This tab's items only: Benefits / CVP or Offers.
  const mineAll = offers.filter((o) => (o.kind === 'cvp' ? 'cvp' : 'offer') === kind);
  const mine = mineAll.filter(forLine);
  // Product and type first; the status filters count within them.
  const forType = mine.filter(forCard);
  // The types present here, in the dashboard's order; items made before types sit under "Other".
  const typeOf = (o: Offer) => laneOf(o) ?? 'Other';
  const ORDER = [...Object.values(LANE), 'Other'];
  const types = ORDER.map((t) => [t, forType.filter((o) => typeOf(o) === t).length] as [string, number]).filter(([, n]) => n > 0);
  // The page title already says Offers or Benefits: a tab names just the type.
  const tabLabel = (t: string) => (t === LANE.TRANSACTION ? 'Transactional' : t.replace(/ offer$/, ''));
  // A type the chosen product has none of falls back to All types.
  const typeOn = typeF && types.some(([t]) => t === typeF) ? typeF : null;
  const inScope = forType.filter((o) => !typeOn || typeOf(o) === typeOn);
  const shown = inScope.filter((o) => statusF === 'all' || statusOf(o) === statusF);
  const byRecent = [...shown].sort((a, b) => String(b.updatedAt ?? b.approvedAt ?? '').localeCompare(String(a.updatedAt ?? a.approvedAt ?? '')));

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
      kind={kind}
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
  // The open item, for the page agent: on an open benefit it answers about that benefit (Nimit, 2026-12-04).
  const focusId = current?.id ?? null;
  const focusLabel = current?.label ?? '';
  useEffect(() => {
    onFocus?.(focusId ? { id: focusId, label: focusLabel } : null);
  }, [focusId, focusLabel]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onFocus?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (current) {
    return (
      <>
        {editForm && <div className="cd-page od-edit">{editForm}</div>}
        <OfferDetail
          offer={current}
          tenantId={tenantId}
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
          onCompose={onCompose}
          onChanged={() => void reload()}
        />
        {chatModal}
      </>
    );
  }

  const card = (o: Offer) => (
    <button key={o.id} className={`og-card se-card ${o.status}`} onClick={() => setOpenId(o.id)}>
      {/* Name and status on one line; the type and the cards together below the line customers read. */}
      <span className="og-head se-head">
        <b className="og-name se-name" title={o.label}>
          {o.label}
        </b>
        <span className="se-tags">
          <span className={`se-pill ${o.status}`}>{STATUS[o.status]}</span>
        </span>
      </span>
      <span className="og-line">{o.offerLine}</span>
      <span className="og-chips">
        {/* The type is the tab the card sits under (2026-12-04), not a chip on it. */}
        {/* The first product and "+N more", named on hover (2026-12-02: same as Journeys and Campaigns cards). */}
        {cardsOf(o).slice(0, 1).map((c) => (
          <span key={c} className="of-logo">
            {c}
          </span>
        ))}
        {cardsOf(o).length > 1 && (
          <span className="of-logo og-more" title={cardsOf(o).slice(1).join(', ')}>
            +{cardsOf(o).length - 1} more
          </span>
        )}
      </span>
      <span className="og-foot se-foot">
        <span className="se-foot-main">Up to {inr(o.maxCostPerCustomer)} a customer</span>
        <span className="se-foot-side">{(usage[o.id] ?? []).length ? `Used in ${(usage[o.id] ?? []).length}` : o.status === 'live' ? 'Not used yet' : ''}</span>
      </span>
    </button>
  );

  // One Product dropdown, drawn by the page (shows on a shared screen): products grouped by type. With type tabs it sits on
  // the tabs' row, so it reads as applying to every tab (Nimit, 2026-12-04); without them, on the status row as before.
  const productPicker = (
            <ProductPicker
              value={cardF !== 'any' && cardF !== 'all' ? cardF : lineF === 'all' ? 'all' : `line:${lineF}`}
              onChange={(v) => {
                if (v === 'all') return (setLineF('all'), setCardF('any'));
                if (v.startsWith('line:')) return (setLineF(v.slice(5) as Line), setCardF('any'));
                const l = logos.find((x) => x.logo_id === v);
                setLineF((l?.line ?? 'credit_card') as Line);
                setCardF(v);
              }}
              allCount={mineAll.length}
              groups={LINES.filter((l) => logos.some((x) => (x.line ?? 'credit_card') === l)).map((l) => {
                const ofLine = mineAll.filter((o) => lineOfOffer(o) === l);
                return {
                  title: LINE_TITLE[l],
                  all: { id: `line:${l}`, label: `All ${LINE_TITLE[l].toLowerCase()}`, count: ofLine.length },
                  // An offer for all of a type counts under each of its products, as the filter shows it.
                  items: logos
                    .filter((x) => (x.line ?? 'credit_card') === l && x.status !== 'retired')
                    .map((x) => ({ id: x.logo_id, label: shortLogoName(x.name), count: ofLine.filter((o) => !o.scope || 'all' in o.scope || o.scope.logos.includes(x.logo_id)).length })),
                };
              })}
            />
  );

  return (
    <div className="cd-page of-page">
      <div className="cd-page-head">
        <div>
          <h1>{isBenefit ? 'Benefits / CVP' : 'Offers'}</h1>
          {/* One short line (Nimit, 2026-12-04). */}
          <p className="cd-lede of-lede">{isBenefit ? 'Evergreen benefits on credit card and CASA products.' : 'Targeted, time-bound rewards to boost customer engagement.'}</p>
        </div>
        {tenant.incentiveMenu && (
          <div className="of-create-wrap">
            <button className="of-create-btn hf-cta" onClick={() => setPicking(true)}>
              <Plus aria-hidden="true" /> {isBenefit ? 'Create benefit' : 'Create offer'}
            </button>
          </div>
        )}
      </div>

      {!tenant.incentiveMenu && <div className="of-empty">{tenant.displayName} has no offer menu. Its campaigns persuade with messages only.</div>}
      {editForm}

      {/* One tab per offer type (Nimit, 2026-12-04): browse by type instead of a type chip on every card. Counts are
          within the chosen product; the Product dropdown and the status filters work across every tab. */}
      {tenant.incentiveMenu && types.length > 1 && (
        <div className="of-typerow">
        <nav className="od-pgtabs of-typetabs" role="tablist" aria-label="Type">
          <button role="tab" aria-selected={!typeOn} className={!typeOn ? 'on' : ''} onClick={() => setTypeF(null)}>
            <span className="of-tab-name">All</span><span className="of-tab-n">{forType.length}</span>
          </button>
          {types.map(([t, n]) => (
            <button key={t} role="tab" title={`${tabLabel(t)} (${n})`} aria-selected={typeOn === t} className={typeOn === t ? 'on' : ''} onClick={() => setTypeF(t)}>
              <span className="of-tab-name">{tabLabel(t)}</span><span className="of-tab-n">{n}</span>
            </button>
          ))}
        </nav>
        <div className="of-typerow-right">{productPicker}</div>
        </div>
      )}
      {tenant.incentiveMenu && (
        <div className="fb-bar">
          <div className="cv-states fb-states" role="tablist" aria-label="Status">
            {/* No "All" chip (Nimit, 2026-12-04): nothing chosen shows every status; tapping the chosen one again clears it. */}
            {SHOWN_STATUSES.map((st) => {
              const n = inScope.filter((o) => statusOf(o) === st.key).length;
              // A status with nothing in it is left out (less noise); the selected one always shows.
              if (!n && statusF !== st.key) return null;
              return (
                <button key={st.key} role="tab" title={st.hint} aria-selected={statusF === st.key} className={`st-${st.key}${statusF === st.key ? ' on' : ''}${n ? '' : ' zero'}`} onClick={() => setStatusF((f) => (f === st.key ? 'all' : st.key))}>
                  <i className="fb-dot" aria-hidden="true" />
                  {st.label} <span>{n}</span>
                </button>
              );
            })}
          </div>
          <div className="fb-right">
            {types.length <= 1 && productPicker}
          </div>
        </div>
      )}

      {tenant.incentiveMenu && loading && <div className="of-empty">Loading…</div>}
      {tenant.incentiveMenu && !loading && !shown.length && <div className="of-empty">Nothing here yet. Create {isBenefit ? 'a benefit' : 'an offer'}, or ask the agent on the right to draft one.</div>}

      {/* Just the cards: the latest 6, then "See all N" (no sections; the status filters do that job). */}
      {shown.length > 0 && (
        <section className="og-sec">
          <div className="og-grid se-grid">{(all ? byRecent : byRecent.slice(0, 6)).map(card)}</div>
          {shown.length > 6 && (
            <div className="pg-see-all">
              {/* Expands in place, and collapses back (Nimit, 2026-12-04); the dashboards stay below either way. */}
              <button aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? (
                  <>
                    See less <ChevronUp size={15} aria-hidden="true" />
                  </>
                ) : (
                  <>
                    See all {shown.length} {isBenefit ? 'benefits' : 'offers'} <ChevronDown size={15} aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          )}
        </section>
      )}

      {tenant.incentiveMenu && tenant.warehouseAccess && <DashboardsSection tenantId={tenantId} tab={isBenefit ? 'benefits' : 'offers'} />}
      {picking && (
        <OfferTypeModal
          kind={kind}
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
          Full terms, one point per line
          <textarea rows={4} value={o.terms} onChange={(e) => set({ terms: e.target.value })} />
        </label>

        <div className="of-group wide">To earn it</div>
        <label>
          The customer must
          <select value={o.trigger.action} onChange={(e) => set({ trigger: { ...o.trigger, action: e.target.value as Action } })}>
            {ACTION_GROUPS.map(([g, list]) => (
              <optgroup key={g} label={g}>
                {list.map((a) => (
                  <option key={a} value={a}>
                    {ACTION[a]}
                  </option>
                ))}
              </optgroup>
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
        {(o.costType === 'pctOfBalanceGrowth' || o.costType === 'rateBonus') && (
          <>
            <label>
              {o.costType === 'rateBonus' ? 'Extra interest (basis points a year)' : 'Cost as % of the balance growth'}
              <input type="number" min={0} step={o.costType === 'rateBonus' ? 5 : 0.1} value={(o.costType === 'rateBonus' ? o.cost.bonusBps : o.cost.ratePct) ?? ''} onChange={(e) => setCost(o.costType === 'rateBonus' ? { bonusBps: n(e.target.value) } : { ratePct: n(e.target.value) })} />
            </label>
            <label>
              Cap per customer (₹)
              <input type="number" min={0} value={o.cost.capPerCustomer ?? ''} onChange={(e) => setCost({ capPerCustomer: n(e.target.value) })} />
            </label>
          </>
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
