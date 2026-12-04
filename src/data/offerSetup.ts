// The translation layer for an offer or benefit (Nimit, 2026-12-03: "we haven't built a proper translation layer").
// One function, offerSetup(), turns an offer, made by the offer creation agent (its full spec, defined in
// server/offerAgent/offerSpec.js) or by ops and the starting menu (the flat Incentive fields), into:
//   - steps: the Setup page as the Hyperface dashboard lays it out (Basic details, Set-up offer, Display elements,
//     Cost, Terms), each made of rows with typed values (text, chips, allowed/denied rules, a slab table, a colour);
//   - display: what the customer sees in the app (home card and offer page), with every missing piece filled from
//     the offer's own words and listed in `defaulted`.
// The Setup view renders only this, so every offer reads the same way, and nothing here is stored.
/* eslint-disable @typescript-eslint/no-explicit-any */

export type SetupValue =
  | { kind: 'text'; text: string }
  | { kind: 'chips'; chips: string[] }
  | { kind: 'rule'; subject: string; verb: string; chips: string[]; tag?: 'allowed' | 'denied' }
  | { kind: 'slabs'; rows: { range: string; reward: string }[] }
  | { kind: 'color'; hex: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'image'; url: string | null }
  | { kind: 'list'; items: string[] };
export interface SetupRow {
  label: string;
  value: SetupValue;
  note?: string;
}
export interface SetupGroup {
  title: string;
  rows: SetupRow[];
  /** Rows are alternatives ("or"), as transaction-eligibility groups are. */
  joiner?: 'or';
  empty?: string;
}
export interface SetupStep {
  key: 'basics' | 'setup' | 'display' | 'terms';
  title: string;
  groups: SetupGroup[];
}
export interface DisplayContent {
  bannerTitle: string;
  bannerDescription: string;
  /** The home card's small line above the title: the brand or category. */
  label: string;
  title: string;
  description: string;
  about: string[];
  terms: string;
  ctaText: string;
  ctaLink: string | null;
  color: string;
  /** One or two letters for the drawn logo tile. */
  logoText: string;
  logoUrl: string | null;
  imageUrl: string | null;
  /** A milestone's target, for the "Spend ₹X more to unlock" bar. */
  milestone: { threshold: number; measure: 'SPEND' | 'COUNT'; period: string } | null;
  /** Display fields that were not set and show the offer's own words instead. */
  defaulted: string[];
}
export interface OfferSetup {
  lane: string | null;
  steps: SetupStep[];
  display: DisplayContent;
}

/** The parts of an offer this needs (an Incentive, or the browser's copy of one). */
export interface OfferLike {
  id: string;
  label: string;
  offerLine: string;
  terms: string;
  mechanic: string;
  line?: string;
  kind?: string;
  status?: string;
  startsOn?: string;
  joinBy?: string;
  validFrom: string;
  validTo: string;
  trigger: { action: string; minAmount?: number; withinDays: number; category?: string };
  eligibility: { attribute?: string; operator?: string; value?: string }[];
  requires: { attribute?: string; operator?: string; value?: string }[];
  maxCostPerCustomer: number;
  spec?: Record<string, unknown>;
}
export interface SetupContext {
  bankName: string;
  /** The cards or accounts it is for, by name ("All cards" for all). */
  cards: string[];
  /** The cost in a sentence (worked out by the caller's cost code). */
  costText: string;
  /** A signal rule in words, for ops-made eligibility. */
  ruleText?: (c: { attribute?: string; operator?: string; value?: string }) => string;
  /** Formats an ISO date or date-time for people. */
  fmtDate?: (iso: string) => string;
}

export const LANE: Record<string, string> = { TRANSACTION: 'Transaction offer', MILESTONE: 'Milestone offer', BALANCE_BUILDER: 'Balance Builder', EVENT_BASED: 'Event offer', DISPLAY_ONLY: 'Display offer', GAMIFIED: 'Gamified offer', EMI_CONVERSION: 'EMI conversion offer' };
const OUTCOME: Record<string, string> = { REWARDS: 'Reward points', CASHBACK: 'Cashback', ACCELERATED_REWARDS: 'Accelerated rewards' };
const PERIOD: Record<string, string> = { DAY: 'Day', WEEK: 'Week', CALENDAR_MONTH: 'Calendar month', BILLING_MONTH: 'Billing month', MONTH: 'Month', BILLING_CYCLE: 'Billing cycle', QUARTER: 'Quarter', ANNUAL: 'Year', CALENDAR_YEAR: 'Calendar year', ANNIVERSARY_YEAR: 'Card anniversary year', ACCOUNT_CREATION_DATE: 'From account opening', CUSTOMER_WINDOW: "The customer's own window", LIFETIME: 'Lifetime' };
const ATTR: Record<string, string> = { MCC: 'Merchant category (MCC)', MID: 'Merchant (MID)', TID: 'Terminal (TID)', POS: 'POS entry mode', TXN_AMOUNT: 'Transaction value', TXN_TYPE: 'Transaction type', TXN_CODE: 'Transaction code', SOV_IND: 'Domestic or international', PAYER_VPA: 'Payer UPI ID', PAYEE_VPA: 'Payee UPI ID' };
const MEASURE: Record<string, string> = { AMB: 'Average monthly balance', EOD_HELD: 'End-of-day balance, kept every day', NET_INFLOW: 'Net money in' };
const EVENT: Record<string, string> = { SALARY_CREDIT: 'Salary credited', FIRST_FUNDING: 'New account funded', MANDATE_SETUP: 'Autopay set up', FIRST_UPI: 'First UPI payment', REACTIVATION: 'Account reactivated', DEBIT_ACTIVATION: 'Debit card activated' };
const ACTION: Record<string, string> = { spend: 'Spend', first_spend: 'A first spend', emi_conversion: 'Converting a purchase to EMI', deposit: 'Growing the balance', balance_maintained: 'Keeping the balance', first_funding: 'Funding a new account', salary_credit: 'A salary credit', mandate_setup: 'Setting up autopay', reactivation: 'Reactivating the account', debit_activation: 'Activating the debit card', debit_spend: 'Debit card spend', sign_up: 'Signing up' };
const LINE_COLOR: Record<string, string> = { credit_card: '#1D4ED8', savings: '#047857', debit_card: '#7C3AED' };

const inr = (n: unknown) => (Number.isFinite(Number(n)) ? `₹${Math.round(Number(n)).toLocaleString('en-IN')}` : String(n ?? ''));
const t = (text: string): SetupValue => ({ kind: 'text', text });
const present = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);

/** The agent's calculation in words ("Give 5% of the transaction value as cashback, at most ₹200."). */
export function calcText(s: Record<string, any>): string {
  const c = s.calculation ?? {};
  const unit = s.outcomeType === 'CASHBACK' ? 'cashback' : s.rewardCurrency || 'points';
  const money = (n: unknown) => (s.outcomeType === 'CASHBACK' ? inr(n) : `${Number(n).toLocaleString('en-IN')} ${unit}`);
  if (s.milestone && c.type === 'FLAT') return `Give ${money(c.points)} once per cycle when the milestone is reached.`;
  if (s.balance && c.type === 'FLAT') return `Give ${money(c.points)} once per cycle when the balance target is met.`;
  if (s.balance && c.percent != null) return `Give ${c.percent}% of the growth${s.outcomeType === 'CASHBACK' ? '' : ` as ${unit}`}${c.maxPoints ? `, up to ${money(c.maxPoints)}` : ''}, once per cycle.`;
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
      return 'By transaction value, in slabs:';
    case 'OUTCOME_MULTIPLIER':
      return `${c.multiplier}× the card's usual ${unit}.`;
    default:
      return '';
  }
}

/** One transaction condition as a sentence with chips and an Allowed / Denied tag ("MCC in [Dining] are Allowed"). */
export function conditionValue(c: Record<string, any>): SetupValue {
  const subject = ATTR[c.attribute] ?? String(c.attribute ?? '');
  if (c.attribute === 'TXN_AMOUNT') return { kind: 'rule', subject, verb: c.operator === 'LTE' ? 'at most' : 'at least', chips: [inr(c.value)] };
  const chips: string[] = c.list ? [String(c.list), ...(Array.isArray(c.listItems) ? c.listItems.slice(0, 6).map(String) : [])] : Array.isArray(c.values) ? c.values.map(String) : [];
  const more = c.list && Array.isArray(c.listItems) && c.listItems.length > 6 ? [`+${c.listItems.length - 6} more`] : [];
  return { kind: 'rule', subject, verb: 'in', chips: [...chips, ...more], tag: c.operator === 'NOT_IN' ? 'denied' : 'allowed' };
}

/** A cap's period in words; on an opt-in or given offer a lifetime cap covers the customer's own window. */
function capPeriod(s: Record<string, any>, period: string): string {
  const own = (s.startsOn === 'OPT_IN' || s.startsOn === 'GIVEN') && s.windowDays;
  if (own && (period === 'LIFETIME' || period === 'CUSTOMER_WINDOW')) return `for ${s.windowDays} days from ${s.startsOn === 'OPT_IN' ? 'opt-in' : 'getting the offer'}`;
  return `a ${(PERIOD[period] ?? period).toLowerCase()}`;
}

// Words that end in a full stop without ending a sentence ("Rs. 500", "e.g. dining").
const NOT_AN_END = /(?:^|\s)(?:rs|no|e\.g|i\.e|vs|etc|approx|ltd|pvt|co|mr|mrs|ms|dr|st|min|max|incl|excl|a\.m|p\.m)\.$/i;

/**
 * Terms as points, one sentence each (Nimit, 2026-12-04: terms are always bullet sentences, never a paragraph).
 * Terms written one point per line are read line by line (a leading bullet or number is dropped); a paragraph from
 * before is split into its sentences. Shared by Setup, the app preview and the Edit window.
 */
export function termPoints(text: string | null | undefined): string[] {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const lines = raw.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  if (lines.length > 1) return lines;
  const out: string[] = [];
  let cur = '';
  for (const part of raw.split(/(?<=[.!?])\s+/)) {
    cur = cur ? `${cur} ${part}` : part;
    if (/[.!?]$/.test(cur) && !NOT_AN_END.test(cur)) {
      out.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function offerSetup(o: OfferLike, ctx: SetupContext): OfferSetup {
  const s = (o.spec ?? {}) as Record<string, any>;
  const agent = !!(s.offerType || s.calculation || s.transactionEligibility || s.milestone || s.balance || s.event);
  const fmt = ctx.fmtDate ?? ((iso: string) => iso);
  const when = (v: unknown) => (v ? `${fmt(String(v).slice(0, 10))}${String(v).length > 10 ? `, ${String(v).slice(11, 16)}` : ''}` : '');
  const lane = agent && s.offerType ? (LANE[s.offerType] ?? null) : null;
  const lineName = o.line === 'savings' ? 'Savings account' : o.line === 'debit_card' ? 'Debit card' : 'Credit card';
  const cardsLabel = !o.line || o.line === 'credit_card' ? 'Cards' : o.line === 'savings' ? 'Savings accounts' : 'Debit cards';

  // ---- Basic details
  const basics: SetupRow[] = [
    { label: 'Offer duration', value: t(`${when(s.startAt ?? o.validFrom)} → ${when(s.endAt ?? o.validTo)}`) },
    { label: 'Issuer', value: t(s.issuer || ctx.bankName) },
    { label: cardsLabel, value: { kind: 'chips', chips: ctx.cards.length ? ctx.cards : ['All'] } },
    { label: 'Program type', value: t(lineName) },
    ...(agent && s.outcomeType ? [{ label: 'Outcome type', value: t(OUTCOME[s.outcomeType] ?? s.outcomeType) }] : []),
    ...(agent && s.eligibilityLevel ? [{ label: 'Eligibility level', value: t(s.eligibilityLevel === 'CUSTOMER' ? 'Customer level' : 'Account level') }] : []),
    ...(o.startsOn === 'opt_in' || o.startsOn === 'given'
      ? [
          { label: 'Trigger', value: t(`${o.trigger.withinDays} days for each customer, from when ${o.startsOn === 'opt_in' ? 'they opt in' : 'a journey or campaign gives it'}`) },
          ...(o.joinBy ? [{ label: o.startsOn === 'opt_in' ? 'Opt-ins close on' : 'Can be given until', value: t(when(o.joinBy)) }] : []),
        ]
      : [{ label: 'Trigger', value: t('On the offer dates, for every eligible customer') }]),
    ...(agent && s.description ? [{ label: 'Description', value: t(String(s.description)) }] : []),
  ];

  // ---- Set-up offer
  const setup: SetupGroup[] = [];
  const allOf = ctx.cards[0]?.startsWith('All');
  const customerRows: SetupRow[] = [{ label: 'Who', value: allOf ? t(`Every ${o.line === 'savings' ? 'savings account holder' : o.line === 'debit_card' ? 'debit cardholder' : 'cardholder'}`) : { kind: 'rule', subject: 'Holders of', verb: '', chips: ctx.cards, tag: 'allowed' } }];
  for (const r of [...(o.requires ?? []), ...(o.eligibility ?? [])]) customerRows.push({ label: 'Rule', value: t(ctx.ruleText ? ctx.ruleText(r) : `${r.attribute} ${r.operator} ${r.value}`) });
  // Cohorts (2026-12-03): the bank's Certified Cohorts (approved customer groups).
  for (const c of ((s as { customerEligibility?: { cohorts?: { id: string; name?: string; rule: string }[] } }).customerEligibility?.cohorts ?? []))
    customerRows.push({ label: 'Cohort', value: { kind: 'rule', subject: c.rule === 'NOT_IN' ? 'Not in' : 'In', verb: '', chips: [c.name || c.id], tag: c.rule === 'NOT_IN' ? 'denied' : 'allowed' } });
  setup.push({ title: 'Customer eligibility', rows: customerRows });

  if (s.milestone) {
    const m = s.milestone;
    setup.push({
      title: 'Milestone',
      rows: [
        { label: 'Aggregate by', value: t(m.measure === 'COUNT' ? 'Count of transactions' : 'Total spend') },
        { label: 'Threshold', value: t(`${m.comparator === 'GT' ? 'More than' : 'At least'} ${m.measure === 'COUNT' ? `${m.threshold} transactions` : inr(m.threshold)}`) },
        { label: 'Cycle period', value: t(PERIOD[m.period] ?? m.period) },
        { label: 'Number of cycles', value: t(m.cycles ? String(m.cycles) : 'Until the offer ends') },
        ...(m.windowDays ? [{ label: 'Window', value: t(`${m.windowDays} days from account opening`) }] : []),
        ...(m.lockOnAchievement ? [{ label: 'Once reached', value: t('Locked: later reversals do not undo it') }] : []),
        ...(m.partialCycle ? [{ label: 'Partial cycle', value: t('Counts a first cycle that starts mid-period') }] : []),
      ],
    });
  }
  if (s.balance) {
    const b = s.balance;
    setup.push({
      title: 'Balance target',
      rows: [
        { label: 'Measured on', value: t(MEASURE[b.measure] ?? b.measure) },
        { label: 'Target', value: t(b.measure === 'NET_INFLOW' ? `Net money in of ${inr(b.threshold)} or more` : b.basis === 'GROWTH' ? `Grow by ${inr(b.threshold)} or more over the starting balance` : `${inr(b.threshold)} or more`) },
        { label: 'Cycle period', value: t(PERIOD[b.period] ?? b.period) },
        { label: 'Number of cycles', value: t(String(b.cycles ?? 1)) },
        ...(b.holdDays ? [{ label: 'Held for', value: t(`${b.holdDays} days`) }] : []),
      ],
    });
  }
  if (s.event) setup.push({ title: 'Event', rows: [{ label: 'When', value: t(`${EVENT[s.event.type] ?? s.event.type}${s.event.minAmount ? `, of ${inr(s.event.minAmount)} or more` : ''}`) }] });

  if (!s.balance && !s.event) {
    const groups: Record<string, any>[][] = Array.isArray(s.transactionEligibility?.groups) ? s.transactionEligibility.groups : [];
    if (agent) {
      const rows: SetupRow[] = groups.map((g, i) => ({ label: groups.length > 1 ? `Group ${i + 1}` : 'Transactions', value: g.length === 1 ? conditionValue(g[0]) : t(''), note: undefined, ...(g.length > 1 ? { value: { kind: 'chips', chips: [] } as SetupValue } : {}) }));
      // A group of several conditions reads as its conditions, one per row, all of which must hold.
      const flat: SetupRow[] = [];
      groups.forEach((g, i) => g.forEach((c, j) => flat.push({ label: j === 0 ? (groups.length > 1 ? `Group ${i + 1}` : 'Transactions') : 'and', value: conditionValue(c) })));
      void rows;
      setup.push({
        title: 'Transaction eligibility',
        rows: [...flat, ...(s.transactionEligibility?.processingDate ? [{ label: 'Counted on', value: t(s.transactionEligibility.processingDate === 'POSTING_DATE' ? 'The posting date' : 'The transaction date') }] : [])],
        ...(groups.length > 1 ? { joiner: 'or' as const } : {}),
        empty: 'Every transaction on these cards counts.',
      });
    } else {
      setup.push({ title: 'Transaction eligibility', rows: [{ label: 'Earned by', value: t(`${ACTION[o.trigger.action] ?? 'Spend'}${o.trigger.minAmount ? ` of ${inr(o.trigger.minAmount)} or more` : ''}${o.trigger.category ? ` on ${o.trigger.category}` : ''}, within ${o.trigger.withinDays} days`) }] });
    }
  }

  const calc = agent ? calcText(s) : o.mechanic;
  const calcRows: SetupRow[] = [{ label: 'Reward', value: t(calc || o.mechanic) }];
  if (agent && s.calculation?.type === 'SLAB' && Array.isArray(s.calculation.slabs)) {
    calcRows.push({ label: 'Slabs', value: { kind: 'slabs', rows: s.calculation.slabs.map((x: any) => ({ range: `${inr(x.from)} – ${x.to != null ? inr(x.to) : 'and above'}`, reward: x.percent != null ? `${x.percent}%` : s.outcomeType === 'CASHBACK' ? inr(x.points) : `${x.points} points` })) } });
  }
  if (agent && s.rewardCurrency) calcRows.push({ label: 'Reward currency', value: t(String(s.rewardCurrency)) });
  if (agent && s.fundingAccount) calcRows.push({ label: 'Funding account', value: t(String(s.fundingAccount)) });
  if (agent && s.baseOffer) calcRows.push({ label: 'Base offer', value: t(String(s.baseOffer)) });
  setup.push({ title: 'Offer calculation', rows: calcRows });

  // ---- Capping: the engine's own cap fields, always shown (Nimit, 2026-12-03: "usage capping should have been shown").
  // An agent offer: its usage limits, the per-transaction ceiling in its calculation, and which bank caps it skips.
  // A starting-menu offer has none of these fields: it says so, nothing is derived from its terms.
  const capRows: SetupRow[] = [];
  if (agent) {
    const limits = Array.isArray(s.usageLimits) ? s.usageLimits : [];
    if (limits.length)
      for (const u of limits)
        capRows.push({
          label: `Usage limit · ${PERIOD[u.period] ?? u.period}`,
          value: t(`Up to ${[u.maxCount ? `${u.maxCount} times` : null, u.maxPoints ? `${Number(u.maxPoints).toLocaleString('en-IN')} points` : null, u.maxAmount ? inr(u.maxAmount) : null].filter(Boolean).join(' and ')} ${capPeriod(s, u.period)}`),
        });
    else capRows.push({ label: 'Usage limit', value: t(s.milestone ? 'None: a milestone pays once per cycle' : 'No usage limit') });
    const ceil = s.calculation?.maxPoints;
    if (Number(ceil) > 0) capRows.push({ label: 'Per-transaction ceiling', value: t(s.outcomeType === 'CASHBACK' ? inr(ceil) : `${Number(ceil).toLocaleString('en-IN')} points`) });
  } else {
    // A starting-menu offer has no engine capping set: say so rather than derive one from its terms (Nimit, 2026-12-03).
    capRows.push({ label: 'Engine capping', value: t('No engine capping set (example offer)') });
  }
  const skipped = s.skipCapping ? Object.entries(s.skipCapping).filter(([, v]) => v).map(([k]) => ({ programLevel: 'program', transactionLevel: 'transaction', mcc: 'MCC', mid: 'MID', currencyLevel: 'currency' } as Record<string, string>)[k] ?? k) : [];
  if (agent) capRows.push({ label: 'Bank-wide caps', value: t(skipped.length ? `Skips the bank's ${skipped.join(', ')} caps` : "Follows the bank's caps") });
  setup.push({ title: 'Capping', rows: capRows });
  if (agent && s.posting) {
    const p = s.posting;
    const rows: SetupRow[] =
      p.enabled === false
        ? [{ label: 'Posting', value: t('Shown to the customer only; nothing is credited') }]
        : [
            { label: 'Posting', value: t(p.mode === 'IMMEDIATELY' ? 'Credited immediately' : `Credited ${p.daysAfter ?? 0} days after the ${p.trigger === 'BILLING' ? 'bill' : p.trigger === 'SUBSCRIPTION_END' ? 'subscription ends' : 'transaction'}`) },
            ...(p.expiryDays ? [{ label: 'Expires', value: t(`${p.expiryDays} days after it is credited`) }] : []),
            ...(p.narration ? [{ label: 'Statement line', value: t(String(p.narration)) }] : []),
            ...(p.reversalNarration ? [{ label: 'Reversal line', value: t(String(p.reversalNarration)) }] : []),
          ];
    setup.push({ title: 'Posting', rows });
  }
  if (agent && s.allowReversal != null)
    setup.push({ title: 'Other rules', rows: [{ label: 'Refunds and reversals', value: t(s.allowReversal ? 'Take the reward back' : 'Keep the reward') }] });

  // ---- Display
  const d = (s.display ?? {}) as Record<string, any>;
  const defaulted: string[] = [];
  // Not written yet: blank, never stand-in words (Nimit, 2026-12-03: filling it with the offer's own words confused).
  const pick = (key: string, _fallback?: string) => {
    if (present(d[key])) return String(d[key]);
    defaulted.push(key);
    return '';
  };
  const words = o.label.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w));
  const display: DisplayContent = {
    bannerTitle: pick('bannerTitle', o.label),
    bannerDescription: pick('bannerDescription', o.offerLine),
    label: pick('label', (o.trigger.category || lane || (o.kind === 'cvp' ? 'Card benefit' : 'Offer')).toUpperCase()),
    title: pick('title', o.offerLine.replace(/\s*T&Cs apply\.?\s*$/i, '').replace(/\.\s*$/, '')),
    description: pick('description', o.mechanic),
    about: Array.isArray(d.about) && d.about.length ? d.about.map(String) : (defaulted.push('about'), []),
    terms: o.terms,
    ctaText: pick('ctaText', s.milestone ? 'Track progress' : 'Know more'),
    ctaLink: present(d.ctaLink) ? String(d.ctaLink) : null,
    color: present(d.displayColor) ? String(d.displayColor) : (defaulted.push('displayColor'), LINE_COLOR[o.line ?? 'credit_card'] ?? '#1D4ED8'),
    logoText: (words[0]?.[0] ?? 'O').toUpperCase() + (words[1]?.[0] ?? '').toUpperCase(),
    logoUrl: present(d.logoUrl) ? String(d.logoUrl) : null,
    imageUrl: present(d.illustrationUrl) ? String(d.illustrationUrl) : null,
    milestone: s.milestone ? { threshold: Number(s.milestone.threshold), measure: s.milestone.measure === 'COUNT' ? 'COUNT' : 'SPEND', period: PERIOD[s.milestone.period] ?? s.milestone.period } : null,
    defaulted,
  };
  const displayRows: SetupRow[] = [
    { label: 'Banner title', value: t(display.bannerTitle || 'Not written yet') },
    { label: 'Banner description', value: t(display.bannerDescription || 'Not written yet') },
    { label: 'Card label', value: t(display.label || 'Not written yet') },
    { label: 'Display title', value: t(display.title || 'Not written yet') },
    { label: 'Description', value: t(display.description || 'Not written yet') },
    { label: 'About the offer', value: display.about.length ? { kind: 'chips', chips: display.about } : t('Not written yet') },
    { label: 'Button', value: display.ctaLink ? { kind: 'link', text: display.ctaText || 'Not written yet', href: display.ctaLink } : t(display.ctaText || 'Not written yet') },
    { label: 'Colour', value: { kind: 'color', hex: display.color } },
    { label: 'Illustration', value: { kind: 'image', url: display.imageUrl } },
    ...(Array.isArray(d.labels) && d.labels.length ? [{ label: 'Labels', value: { kind: 'chips', chips: d.labels.map(String) } as SetupValue }] : []),
  ];

  const steps: SetupStep[] = [
    { key: 'basics', title: 'Basic details', groups: [{ title: '', rows: basics }] },
    { key: 'setup', title: 'Set-up offer', groups: setup },
    { key: 'display', title: 'Display elements', groups: [{ title: '', rows: displayRows }] },
    { key: 'terms', title: 'Full terms', groups: [{ title: '', rows: [{ label: 'Terms', value: termPoints(o.terms).length ? { kind: 'list', items: termPoints(o.terms) } : t('Not written yet') }] }] },
  ];
  return { lane, steps, display };
}
