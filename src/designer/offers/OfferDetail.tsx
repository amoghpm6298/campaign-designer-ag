// One CVP or offer, in full: modelled on the Hyperface dashboard's offer page (basic details, eligibility criteria,
// offer calculation), plus what this app adds: the line the customer reads, the cost to the bank, and the flows and
// campaigns that use it. A draft is approved here, and only here: Approve and go live is the one way to live.
import { useState } from 'react';
import { ChevronLeft, MessageSquare } from 'lucide-react';
import { fmtDate } from '../time';
import { IncentiveOverview } from './IncentiveOverview';
import type { Offer } from '../OffersView';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Spec = Record<string, any>;

const LANE: Record<string, string> = { TRANSACTION: 'Transaction offer', MILESTONE: 'Milestone offer', BALANCE_BUILDER: 'Balance Builder', EVENT_BASED: 'Event offer' };
const ACTION_WORDS: Record<string, string> = { spend: 'Spend', first_spend: 'A first spend', emi_conversion: 'Converting a purchase to EMI', deposit: 'Growing the balance', balance_maintained: 'Keeping a balance', first_funding: 'Funding a new account', salary_credit: 'A salary credit', mandate_setup: 'Setting up autopay', reactivation: 'A transaction from a quiet account', debit_activation: 'Activating the debit card and a first purchase', debit_spend: 'Debit card spend' };
const MEASURE: Record<string, string> = { AMB: 'Average monthly balance', EOD_HELD: 'End-of-day balance, kept every day', NET_INFLOW: 'Net money in' };
const EVENT: Record<string, string> = { SALARY_CREDIT: 'Salary credited', FIRST_FUNDING: 'New account funded', MANDATE_SETUP: 'Autopay set up', FIRST_UPI: 'First UPI payment', REACTIVATION: 'A transaction from a quiet account', DEBIT_ACTIVATION: 'Debit card activated and first purchase' };
const OUTCOME: Record<string, string> = { REWARDS: 'Reward points', CASHBACK: 'Cashback', ACCELERATED_REWARDS: 'Accelerated rewards' };
const PERIOD: Record<string, string> = { DAY: 'Day', WEEK: 'Week', CALENDAR_MONTH: 'Calendar month', BILLING_MONTH: 'Billing month', MONTH: 'Month', BILLING_CYCLE: 'Billing cycle', QUARTER: 'Quarter', CALENDAR_YEAR: 'Calendar year', ANNIVERSARY_YEAR: 'Card anniversary year', ANNUAL: 'Year', LIFETIME: 'Lifetime', ACCOUNT_CREATION_DATE: 'From card issue', CUSTOMER_WINDOW: "The customer's own window" };

/** A cap's period in words. On an opt-in or given offer a lifetime cap covers only the customer's own window, so say that: "for 14 days from opt-in". */
function capPeriod(s: any, period: string): string {
  const own = (s?.startsOn === 'OPT_IN' || s?.startsOn === 'GIVEN') && s?.windowDays;
  if (own && (period === 'LIFETIME' || period === 'CUSTOMER_WINDOW')) return `for ${s.windowDays} days from ${s.startsOn === 'OPT_IN' ? 'opt-in' : 'getting the offer'}`;
  return `a ${(PERIOD[period] ?? period).toLowerCase()}`;
}
const ATTR: Record<string, string> = { MCC: 'Merchant category (MCC)', MID: 'Merchant (MID)', TID: 'Terminal (TID)', POS: 'POS entry mode', TXN_AMOUNT: 'Transaction value', TXN_TYPE: 'Transaction type', TXN_CODE: 'Transaction code', SOV_IND: 'Domestic or international', PAYER_VPA: 'Payer VPA', PAYEE_VPA: 'Payee VPA' };
const inr = (n: unknown) => (Number.isFinite(Number(n)) ? `₹${Math.round(Number(n)).toLocaleString('en-IN')}` : '—');
const dt = (s: unknown) => (s ? `${fmtDate(String(s).slice(0, 10))}${String(s).length > 10 ? `, ${String(s).slice(11, 16)}` : ''}` : '—');

export const laneOf = (o: Offer) => (o.spec?.offerType ? LANE[o.spec.offerType as string] ?? null : null);

function calcText(s: Spec): string {
  const c = s.calculation ?? {};
  const unit = s.outcomeType === 'CASHBACK' ? 'cashback' : s.rewardCurrency || 'points';
  const money = (n: unknown) => (s.outcomeType === 'CASHBACK' ? inr(n) : `${n} ${unit}`);
  if (s.milestone && c.type === 'FLAT') return `Give ${money(c.points)} once per cycle when the milestone is reached.`;
  if (s.balance && c.type === 'FLAT') return `Give ${money(c.points)} once per cycle when the balance target is met.`;
  if (s.balance) return `Give ${c.percent}% of the growth${s.outcomeType === 'CASHBACK' ? '' : ` as ${unit}`}${c.maxPoints ? `, up to ${money(c.maxPoints)}` : ''}, once per cycle.`;
  if (s.event && c.type === 'FLAT') return `Give ${money(c.points)} once for the event.`;
  switch (c.type) {
    case 'FLAT':
      return `Give ${money(c.points)} on each eligible transaction.`;
    case 'FLAT_MULTIPLIER':
      return `Give ${c.points} ${unit} for every ₹${c.perAmount} of an eligible transaction.`;
    case 'PERCENTAGE':
      return `Give ${c.percent}% of the transaction value as ${unit}.`;
    case 'HIGHER_OF_PCT_OR_X':
      return `Give ${c.percent}% of the transaction value as ${unit}, at least ${money(c.minPoints)}.`;
    case 'LOWER_OF_PCT_OR_X':
      return `Give ${c.percent}% of the transaction value as ${unit}, at most ${money(c.maxPoints)}.`;
    case 'PERCENT_WITH_MIN_MAX':
      return `Give ${c.percent}% of the transaction value as ${unit}, between ${money(c.minPoints)} and ${money(c.maxPoints)}.`;
    case 'SLAB':
      return `By transaction value: ${(c.slabs ?? []).map((x: any) => `₹${x.from}–${x.to ?? '∞'}: ${x.percent != null ? `${x.percent}%` : money(x.points)}`).join(' · ')}.`;
    default:
      return '—';
  }
}

function condText(c: any): string {
  const a = ATTR[c.attribute] ?? c.attribute;
  if (c.attribute === 'TXN_AMOUNT') return `${a} ${c.operator === 'GTE' ? 'at least' : 'at most'} ${inr(c.value)}`;
  const what = c.list ? `“${c.list}”${Array.isArray(c.listItems) ? ` (${c.listItems.length} code${c.listItems.length === 1 ? '' : 's'}: ${c.listItems.slice(0, 6).join(', ')}${c.listItems.length > 6 ? '…' : ''})` : ''}` : (c.values ?? []).join(', ');
  return `${a} ${c.operator === 'NOT_IN' ? 'is not in' : 'is in'} ${what}`;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="od-field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function OfferDetail(props: {
  offer: Offer;
  /** The bank, for the Overview's results. */
  tenantId: string;
  bankName: string;
  cards: string[];
  costText: string;
  usedIn: { id: string; name: string; kind: string; state: string }[];
  replaces: Offer | null;
  ruleText: (c: { attribute?: string; operator?: string; value?: string }) => string;
  onBack: () => void;
  onApprove: () => Promise<string | null>;
  onEdit: () => void;
  onPause: () => void;
  onResume: () => void;
  onContinueChat: () => void;
  onOpenItem: (id: string, kind: string) => void;
}) {
  const o = props.offer;
  const s = (o.spec ?? null) as Spec | null;
  const [approving, setApproving] = useState(false);
  // Overview (how it is doing) or Setup (its terms). A draft has only its setup: no stats (Nimit, 2026-12-02).
  const hasOverview = o.status !== 'draft';
  const [tab, setTab] = useState<'overview' | 'setup'>('overview');
  const showSetup = !hasOverview || tab === 'setup';
  const [err, setErr] = useState<string | null>(null);
  const lane = laneOf(o);
  const groups: any[][] = s?.transactionEligibility?.groups ?? [];

  const approve = async () => {
    setApproving(true);
    setErr(await props.onApprove());
    setApproving(false);
  };

  return (
    <div className="cd-page od">
      <nav className="od-crumbs" aria-label="Breadcrumb">
        <button onClick={props.onBack}>
          <ChevronLeft aria-hidden="true" /> {o.kind === 'cvp' ? 'Benefits / CVP' : 'Offers'}
        </button>
        <span>/</span>
        <span>{o.label}</span>
      </nav>

      <div className="od-head">
        <div className="od-badges">
          {lane && <span className="of-type">{lane}</span>}
          {o.mock && <span className="of-type">Example</span>}
        </div>
        <div className="od-title-row">
          <h1>{o.label}</h1>
          <span className={`of-status ${o.status}`}>{o.status === 'live' ? 'Live' : o.status === 'paused' ? 'Paused' : 'Draft'}</span>
        </div>
        <p className="od-line">“{o.offerLine}”</p>
        <div className="od-actions">
          {o.status === 'draft' && (
            <button className="od-approve" disabled={approving} onClick={approve}>
              {approving ? 'Approving…' : props.replaces ? `Approve and replace the live offer` : 'Approve and go live'}
            </button>
          )}
          {o.chatId && (
            <button className="od-btn" onClick={props.onContinueChat}>
              <MessageSquare aria-hidden="true" /> Continue in chat
            </button>
          )}
          <button className="od-btn" onClick={props.onEdit}>
            Edit fields
          </button>
          {o.status === 'live' && (
            <button className="od-btn warn" onClick={props.onPause}>
              Pause
            </button>
          )}
          {o.status === 'paused' && (
            <button className="od-btn" onClick={props.onResume}>
              Resume
            </button>
          )}
        </div>
        {o.status === 'draft' && (
          <div className="od-draft-note">
            {props.replaces ? (
              <>
                A change to the live offer <b>{props.replaces.label}</b>. That offer keeps running as it is until you approve this; then this replaces it, and journeys and campaigns that use it get the new version.
              </>
            ) : (
              <>This is a draft{o.madeBy === 'agent' ? ' from the offer agent' : ''}. Journeys and campaigns can't use it until you approve it.</>
            )}
          </div>
        )}
        {err && <div className="oa-error">{err}</div>}
      </div>

      {hasOverview && (
        <div className="cv-tabs od-tabs" role="tablist" aria-label="View">
          <button role="tab" aria-selected={!showSetup} className={!showSetup ? 'on' : ''} onClick={() => setTab('overview')}>
            Overview
          </button>
          <button role="tab" aria-selected={showSetup} className={showSetup ? 'on' : ''} onClick={() => setTab('setup')}>
            Setup
          </button>
        </div>
      )}

      {!showSetup && (
        <IncentiveOverview
          id={o.id}
          tenantId={props.tenantId}
          onOpenSetup={() => setTab('setup')}
          setup={
            <div className="ov-setup-in">
              <p className="od-line">“{o.offerLine}”</p>
              <span>
                {props.costText} · {props.cards.join(', ') || 'All cards'} · {fmtDate(o.validFrom)} to {fmtDate(o.validTo)}
              </span>
            </div>
          }
        />
      )}

      {showSetup && (
        <>
      <section className="od-sec">
        <h2>Basic details</h2>
        <dl className="od-grid">
          <Field label="Offer ID">
            <code>{o.id}</code>
          </Field>
          <Field label="Issuer">{props.bankName}</Field>
          <Field label={!o.line || o.line === 'credit_card' ? 'Card logos' : o.line === 'savings' ? 'Savings accounts' : 'Debit cards'}>
            <span className="od-chips">
              {props.cards.map((c) => (
                <span key={c} className="of-logo">
                  {c}
                </span>
              ))}
            </span>
          </Field>
          <Field label="Outcome">{s ? OUTCOME[s.outcomeType] ?? s.outcomeType : o.mechanic}</Field>
          <Field label="Eligibility level">{s ? (s.eligibilityLevel === 'CUSTOMER' ? 'Customer level' : 'Account level') : 'Account level'}</Field>
          <Field label="Program type">{o.line === 'savings' ? 'Savings account' : o.line === 'debit_card' ? 'Debit card' : 'Credit card'}</Field>
          <Field label="Offer starts on">{dt(s?.startAt ?? o.validFrom)}</Field>
          <Field label="Offer ends on">{dt(s?.endAt ?? o.validTo)}</Field>
          {(o.startsOn === 'opt_in' || o.startsOn === 'given') && (
            <>
              <Field label="Each customer gets">
                {o.trigger.withinDays} days from when {o.startsOn === 'opt_in' ? 'they opt in' : 'a journey or campaign gives it to them'}
              </Field>
              <Field label={o.startsOn === 'opt_in' ? 'Opt-ins close on' : 'Can be given until'}>{dt(o.joinBy)}</Field>
            </>
          )}
        </dl>
      </section>

        <section className="od-sec">
        <h2>Eligibility criteria</h2>
        <h3>Customer eligibility</h3>
        <p>{props.cards[0] === 'All cards' ? 'Every cardholder.' : props.cards[0] === 'All savings accounts' ? 'Every savings account holder.' : props.cards[0] === 'All debit cards' ? 'Every debit cardholder.' : `Holders of ${props.cards.join(', ')}.`}</p>
        {s?.milestone && (
          <>
            <h3>Milestone eligibility</h3>
            <dl className="od-grid">
              <Field label="Aggregate by">{s.milestone.measure === 'COUNT' ? 'Count of transactions' : 'Total spend'}</Field>
              <Field label="Define threshold">
                Reward the customer when {s.milestone.measure === 'COUNT' ? 'the count of eligible transactions' : 'eligible spend'} is {s.milestone.comparator === 'GT' ? 'greater than' : 'at least'} {s.milestone.measure === 'COUNT' ? s.milestone.threshold : inr(s.milestone.threshold)}
              </Field>
              <Field label="Cycle period">{PERIOD[s.milestone.period] ?? s.milestone.period}</Field>
              <Field label="Number of cycles">{s.milestone.cycles ?? 'Until the offer ends'}</Field>
            </dl>
          </>
        )}
        {s?.balance && (
          <>
            <h3>Balance target</h3>
            <dl className="od-grid">
              <Field label="Measured on">{MEASURE[s.balance.measure] ?? s.balance.measure}</Field>
              <Field label="Target">
                {s.balance.measure === 'NET_INFLOW' ? `Net money in of ${inr(s.balance.threshold)} or more` : s.balance.basis === 'GROWTH' ? `Grow it by ${inr(s.balance.threshold)} or more over the starting balance` : `${inr(s.balance.threshold)} or more`}
                {s.balance.measure === 'EOD_HELD' ? `, every day for ${s.balance.holdDays} days` : ''}
              </Field>
              <Field label="Cycle period">{PERIOD[s.balance.period] ?? s.balance.period}</Field>
              <Field label="Number of cycles">{s.balance.cycles ?? 1}</Field>
            </dl>
          </>
        )}
        {s?.event && (
          <>
            <h3>Event</h3>
            <p>
              {EVENT[s.event.type] ?? s.event.type}
              {s.event.minAmount ? `, of ${inr(s.event.minAmount)} or more` : ''}.
            </p>
          </>
        )}
        {!(s?.balance || s?.event) && <h3>Transaction eligibility</h3>}
        {s?.balance || s?.event ? null : s ? (
          groups.length ? (
            <ul className="od-list">
              {groups.map((g, i) => (
                <li key={i}>{g.map(condText).join(' and ')}</li>
              ))}
            </ul>
          ) : (
            <p>Every transaction on these cards.</p>
          )
        ) : (
          <p>{o.trigger ? `${ACTION_WORDS[o.trigger.action] ?? 'Spend'}${o.trigger.minAmount ? ` of ${inr(o.trigger.minAmount)} or more` : ''}${o.trigger.category ? ` on ${o.trigger.category}` : ''}, within ${o.trigger.withinDays} days.` : '—'}</p>
        )}
        {(o.eligibility.length > 0 || o.requires.length > 0) && <p className="od-muted">Also checked: {[...o.requires, ...o.eligibility].map(props.ruleText).join('; ')}</p>}
      </section>

        <section className="od-sec">
        <h2>Offer calculation</h2>
        <p>{s ? calcText(s) : o.mechanic}</p>
        {s?.usageLimits?.length > 0 && (
          <p className="od-muted">
            Caps:{' '}
            {s!.usageLimits
              .map((u: any) => `${[u.maxCount ? `${u.maxCount} times` : null, u.maxPoints ? `${Number(u.maxPoints).toLocaleString('en-IN')} points` : null, u.maxAmount ? inr(u.maxAmount) : null].filter(Boolean).join(' or ')} ${capPeriod(s, u.period)}`)
              .join(' · ')}
          </p>
        )}
        {s?.posting && <p className="od-muted">{s.posting.enabled === false ? 'Shown to the customer only; nothing is credited.' : s.posting.mode === 'IMMEDIATELY' ? 'Credited immediately.' : `Credited ${s.posting.daysAfter} days after the ${String(s.posting.trigger ?? '').toLowerCase().replace('_', ' ')}${s.posting.expiryDays ? `; points expire after ${s.posting.expiryDays} days` : ''}.`}</p>}
      </section>

        <section className="od-sec">
        <h2>Cost to the bank</h2>
        <p>{props.costText}</p>
        <p className="od-muted">At most {inr(o.maxCostPerCustomer)} for one customer. Each journey and campaign that uses it works out its own spend.</p>
      </section>

        <section className="od-sec">
        <h2>Used in</h2>
        {props.usedIn.length ? (
          <ul className="od-used">
            {props.usedIn.map((u) => (
              <li key={u.id}>
                <button onClick={() => props.onOpenItem(u.id, u.kind)}>{u.name}</button>
                <span>
                  {u.kind === 'flow' ? 'Journey' : 'Campaign'} · {u.state}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="od-muted">{o.status === 'live' ? 'No journey or campaign uses it yet.' : 'Journeys and campaigns can use it once it is live.'}</p>
        )}
      </section>

        <section className="od-sec">
        <h2>Full terms</h2>
        <p>{o.terms}</p>
        {o.updatedAt && (
          <p className="od-muted">
            Changed {fmtDate(o.updatedAt)}
            {o.approvedAt ? ` · approved ${fmtDate(o.approvedAt)}${o.approvedBy ? ` by ${o.approvedBy}` : ''}` : ''}
          </p>
        )}
      </section>
        </>
      )}
    </div>
  );
}
