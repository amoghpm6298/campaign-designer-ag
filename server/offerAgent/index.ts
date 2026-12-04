// The offer creation agent's glue to this app: its conversations on disk, the bank's setup it sees (card logos,
// reward currency, funding account), and the mapping from its configuration to an offer on the CVP & Offers page.
// The agent itself (agent.js) only ever saves a Draft; approveIncentive (server/incentives.ts) is the one way live.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { campaignDir } from '../campaignFiles';
import { moduleOn, resolveTenant, type TenantConfig } from '../tenants';
import { lineOf, logosFor, parseScope, scopeText, type Logo, type Scope } from '../logos';
import { incentivesFor, kindOfIncentive, saveAgentDraft, type Incentive } from '../incentives';
import { cohortBrief, cohortDetail, findCohorts, liveCohorts } from '../cohorts';
import { statusFor } from '../budgets';
// The copied agent is plain JS.
// @ts-expect-error untyped JS module
import { chatTurn, transcript, readiness, detailsMissing } from './agent.js';
// @ts-expect-error untyped JS module
import { newSession, offerList, selectTenant } from './session.js';
// @ts-expect-error untyped JS module
import { describeSpec, joinBy, laneOf, LANES, OUTCOMES } from './offerSpec.js';
// @ts-expect-error untyped JS module
import { BALANCE_PERIODS, EVENT_TYPES, PROGRAM_TYPES } from './casa.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Spec = Record<string, any>;
interface ChatOffer {
  id: string;
  spec: Spec;
  details?: { customerLine?: string; terms?: string; earnsOn?: string; maxCostPerCustomer?: number; budgetCap?: number };
  replaces?: string;
  incentiveId?: string;
}
interface Session {
  id: string;
  tenantId: string;
  /** Which tab it was started from: Benefits / CVP or Offers. Decides the agent's brief and what it saves. */
  kind?: 'cvp' | 'offer';
  createdAt: string;
  updatedAt: string;
  messages: unknown[];
  offers: ChatOffer[];
  activeOfferId: string;
  created?: { offerKey: string; incentiveId: string; at: string }[];
  [k: string]: unknown;
}

/** What each bank pays rewards in, and where cashback is paid from. Example values until a bank sets its own. */
const SETUP: Record<string, { rewardCurrencies: { name: string; valueInRupees: number; defaultExpiryDays: number }[]; fundingAccounts: { name: string }[] }> = {
  yesbank: { rewardCurrencies: [{ name: 'YES Rewardz points', valueInRupees: 0.25, defaultExpiryDays: 1095 }], fundingAccounts: [{ name: 'YES BANK Cashback Pool' }] },
  indusind: { rewardCurrencies: [{ name: 'IndusInd Reward Points', valueInRupees: 0.75, defaultExpiryDays: 1095 }], fundingAccounts: [{ name: 'IndusInd Cashback Pool' }] },
};
const setupFor = (t: TenantConfig) => SETUP[t.warehouse?.bank ?? ''] ?? { rewardCurrencies: [{ name: 'Reward Points', valueInRupees: 0.25, defaultExpiryDays: 1095 }], fundingAccounts: [{ name: `${t.displayName} Cashback Pool` }] };

export const chatsDir = () => resolve(dirname(campaignDir()), 'offer-chats');
const fileFor = (tenantId: string, id: string) => {
  if (!/^oc-[a-z0-9]{6,20}$/.test(id) || !/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid conversation.');
  return join(chatsDir(), tenantId, `${id}.json`);
};
export function loadChat(tenantId: string, id: string): Session | null {
  const p = fileFor(tenantId, id);
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Session) : null;
}
function saveChat(s: Session): void {
  const p = fileFor(s.tenantId, s.id);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(`${p}.tmp`, JSON.stringify(s));
  renameSync(`${p}.tmp`, p);
}
export function listChats(tenantId: string): { id: string; title: string; updatedAt: string }[] {
  const d = join(chatsDir(), tenantId);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(d, f), 'utf8')) as Session)
    .map((s) => ({ id: s.id, title: s.offers.map((o) => o.spec.name).filter(Boolean).join(' + ') || 'New offer', updatedAt: s.updatedAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const PERIOD_DAYS: Record<string, number> = { DAY: 1, WEEK: 7, CALENDAR_MONTH: 30, BILLING_MONTH: 30, MONTH: 30, BILLING_CYCLE: 30, QUARTER: 90, CALENDAR_YEAR: 365, ANNIVERSARY_YEAR: 365, ANNUAL: 365, ACCOUNT_CREATION_DATE: 30 };
const days = (a: string, b: string) => Math.max(1, Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000));
const slug = (s: string) => {
  const x = s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30).replace(/_+$/, '') || 'offer';
  return /^[a-z]/.test(x) ? x : `o_${x}`; // an id starts with a letter: "5X dining" -> o_5x_dining
};

/** The bank's programs of an offer's program type: card logos, debit card variants or savings account variants. */
export function programsOfType(t: TenantConfig, programType: string | undefined): Logo[] {
  const line = (PROGRAM_TYPES as Record<string, { line: string }>)[programType ?? 'CREDIT_CARD']?.line ?? 'credit_card';
  // A retired product is kept for what already uses it, but nothing new is made for it.
  return logosFor(t).filter((l) => lineOf(l) === line && l.status !== 'retired');
}

/** The programs an offer names, as a scope (every program of its type = all of them). */
export function scopeOfPrograms(programs: string[], logos: Logo[]): Scope {
  const r = parseScope({ logos: programs }, logos);
  const v: Scope = 'value' in r ? r.value : { all: true };
  // "All" means all credit cards (as every scope did before savings existed); all savings accounts or debit cards are listed by id
  return 'all' in v && logos.length && lineOf(logos[0]) !== 'credit_card' ? { logos: logos.map((l) => l.logo_id) } : v;
}

/**
 * An offer for the CVP & Offers page from the agent's configuration: what the customer gets, what earns it and what it
 * costs the bank, worked out from the calculation, caps and the bank's point value. Throws, in words the agent can act
 * on, when the cost to the bank can't be bounded.
 */
export function specToIncentive(o: ChatOffer, t: TenantConfig, chatId: string, kind: 'cvp' | 'offer' = 'offer'): Partial<Incentive> {
  const s = o.spec;
  const d = o.details ?? {};
  if (kind === 'cvp' && (s.startsOn === 'OPT_IN' || s.startsOn === 'GIVEN')) throw new Error('Not saved: a benefit is always on for every holder, with no opt-in or per-customer window. Set startsOn FIXED, or make it on the Offers tab.');
  const logos = programsOfType(t, s.programType);
  const line = (PROGRAM_TYPES as Record<string, { line: Incentive['line'] }>)[s.programType ?? 'CREDIT_CARD']?.line ?? 'credit_card';
  const debit = line === 'debit_card';
  const setup = setupFor(t);
  const cash = s.outcomeType === 'CASHBACK';
  const v = cash ? 1 : (setup.rewardCurrencies.find((c) => c.name === s.rewardCurrency)?.valueInRupees ?? setup.rewardCurrencies[0].valueInRupees);
  const from = String(s.startAt ?? '').slice(0, 10);
  const to = String(s.endAt ?? '').slice(0, 10);
  // Per-customer offers (opt-in, or given by a flow or campaign) earn over each customer's own window, not the offer's dates.
  const own = s.startsOn === 'OPT_IN' || s.startsOn === 'GIVEN';
  const ownDays = own ? Number(s.windowDays) : NaN;
  const window = own && ownDays > 0 ? ownDays : days(from, to);
  const startWords = s.startsOn === 'OPT_IN' ? 'of opting in' : 'of getting the offer';
  const c = s.calculation ?? {};
  const groups: any[][] = s.transactionEligibility?.groups ?? [];
  const minAmount = Number(groups.flat().find((x) => x?.attribute === 'TXN_AMOUNT' && x.operator === 'GTE')?.value) || undefined;
  // What it earns on, in the agent's plain words ("dining"), never the internal list name.
  const mccList = d.earnsOn?.trim() || undefined;
  const unit = cash ? 'cashback' : s.rewardCurrency || 'points';

  // The most one customer can earn, from the usage caps over the offer's window (or what the agent was told).
  const capKey = cash ? 'maxAmount' : 'maxPoints';
  const caps = (s.usageLimits ?? []).filter((u: any) => Number(u?.[capKey]) > 0).map((u: any) => Number(u[capKey]) * v * (u.period === 'LIFETIME' ? 1 : Math.max(1, Math.ceil(window / (PERIOD_DAYS[u.period] ?? 30)))));
  const cap = Number(d.maxCostPerCustomer) > 0 ? Number(d.maxCostPerCustomer) : caps.length ? Math.min(...caps) : NaN;

  let trigger: Incentive['trigger'];
  let costType: Incentive['costType'];
  let cost: Incentive['cost'];
  let mechanic: string;
  let maxCost: number;
  if (s.balance) {
    // Balance Builder (savings): a set amount when the balance target is met, or a share of the growth
    const b = s.balance;
    const per = b.period === 'CUSTOMER_WINDOW' ? window : ((BALANCE_PERIODS as Record<string, { days?: number }>)[b.period]?.days ?? window);
    const cycles = Math.max(1, Number(b.cycles) || 1);
    const growth = b.measure === 'NET_INFLOW' || b.basis === 'GROWTH';
    const amt = `₹${Number(b.threshold).toLocaleString('en-IN')}`;
    const target = b.measure === 'NET_INFLOW' ? `adding ${amt} net` : growth ? `growing the ${b.measure === 'AMB' ? 'average balance' : 'balance'} by ${amt}` : `keeping ${b.measure === 'AMB' ? 'an average balance' : 'a balance'} of ${amt}`;
    const when = b.period === 'CUSTOMER_WINDOW' ? `within ${window} days ${startWords}` : `in a ${String(b.period).toLowerCase().replace(/_/g, ' ')}`;
    trigger = { action: growth ? 'deposit' : 'balance_maintained', minAmount: Number(b.threshold), withinDays: Math.min(365, per) };
    if (c.type === 'FLAT') {
      const pay = Number(c.points) * v;
      costType = 'flat';
      cost = { perRedemption: Math.round(pay) };
      maxCost = Math.round(pay * cycles);
      mechanic = `${cash ? `₹${c.points} cashback` : `${c.points} ${unit}`} for ${target} ${when}.`;
    } else {
      const pct = cash ? Number(c.percent) : Number(c.percent) * v;
      const capOwn = c.type === 'LOWER_OF_PCT_OR_X' && Number(c.maxPoints) > 0 ? Number(c.maxPoints) * v * cycles : NaN;
      const most = [capOwn, cap].filter((x) => x > 0);
      if (!most.length) throw new Error('Not saved: a share of the balance growth needs a cap. Use LOWER_OF_PCT_OR_X with maxPoints, add a usage cap, or set maxCostPerCustomer with set_offer_details.');
      costType = 'pctOfBalanceGrowth';
      cost = { ratePct: Math.round(pct * 100) / 100, capPerCustomer: Math.round(Math.min(...most)) };
      maxCost = Math.round(Math.min(...most));
      mechanic = `${c.percent}% of the growth${cash ? '' : ` as ${unit}`} for ${target} ${when}, up to ₹${maxCost.toLocaleString('en-IN')}.`;
    }
  } else if (s.event) {
    // Event offer: a set amount for one thing the customer does
    const e = s.event;
    const meta = (EVENT_TYPES as Record<string, { label: string; action: Incentive['trigger']['action'] }>)[e.type];
    const pay = Number(c.points) * v;
    trigger = { action: meta.action, ...(Number(e.minAmount) > 0 ? { minAmount: Number(e.minAmount) } : {}), withinDays: Math.min(365, window) };
    costType = 'flat';
    cost = { perRedemption: Math.round(pay) };
    maxCost = Math.round(pay);
    mechanic = `${cash ? `₹${c.points} cashback` : `${c.points} ${unit}`} for ${meta.label.toLowerCase()}${Number(e.minAmount) > 0 ? ` of ₹${Number(e.minAmount).toLocaleString('en-IN')}+` : ''}${own ? ` within ${window} days ${startWords}` : ''}.`;
  } else if (s.milestone) {
    const m = s.milestone;
    const per = m.period === 'CUSTOMER_WINDOW' ? window : m.period ? (PERIOD_DAYS[m.period] ?? 30) : window;
    const pay = Number(c.points) * v;
    trigger = { action: debit ? 'debit_spend' : 'spend', ...(m.measure === 'SPEND' ? { minAmount: Number(m.threshold) } : {}), withinDays: Math.min(365, per), ...(mccList ? { category: mccList } : {}) };
    costType = 'flat';
    cost = { perRedemption: Math.round(pay) };
    maxCost = Math.round(pay);
    mechanic = `${cash ? `₹${c.points} cashback` : `${c.points} ${unit}`} on ${m.measure === 'COUNT' ? `${m.threshold} transactions` : `spending ₹${Number(m.threshold).toLocaleString('en-IN')}`} ${m.period === 'CUSTOMER_WINDOW' ? `within ${window} days ${startWords}` : `in a ${String(m.period ?? 'cycle').toLowerCase().replace(/_/g, ' ')}`}${mccList ? ` (${mccList})` : ''}.`;
  } else {
    const pctOf = (pct: number) => (cash ? pct : pct * v);
    let rate = 0;
    if (c.type === 'FLAT_MULTIPLIER') rate = ((Number(c.points) * v) / Number(c.perAmount)) * 100;
    else if (c.type === 'FLAT') rate = minAmount ? ((Number(c.points) * v) / minAmount) * 100 : 0;
    else if (c.type === 'SLAB') rate = Math.max(0, ...(c.slabs ?? []).map((sl: any) => (sl.percent != null ? pctOf(Number(sl.percent)) : sl.points && sl.from ? ((Number(sl.points) * v) / Math.max(1, Number(sl.from))) * 100 : 0)));
    else rate = pctOf(Number(c.percent) || 0);
    if (!(rate > 0)) throw new Error('Not saved: the reward per rupee spent could not be worked out from the calculation. Give a minimum transaction amount (TXN_AMOUNT GTE) for a flat reward, or use a multiplier or percentage.');
    if (!(cap > 0)) throw new Error('Not saved: this offer has no usage cap, so its cost per customer is unbounded. Add a cap (usageLimits) or set maxCostPerCustomer with set_offer_details.');
    trigger = { action: debit ? 'debit_spend' : 'spend', ...(minAmount ? { minAmount } : {}), withinDays: Math.min(365, window), ...(mccList ? { category: mccList } : {}) };
    costType = 'pctOfSpend';
    cost = { ratePct: Math.min(100, Math.round(rate * 100) / 100), capPerCustomer: Math.round(cap) };
    maxCost = Math.round(cap);
    mechanic = `${describeCalcShort(c, unit)}${mccList ? ` on ${mccList}` : ''}${minAmount ? ` (transactions of ₹${minAmount.toLocaleString('en-IN')}+)` : ''}${own ? `, for ${window} days ${startWords}` : ''}.`;
  }
  // Shown but not paid out (posting off, e.g. a lounge visit): what the customer gets is in their own line, not "₹N cashback".
  if (s.posting?.enabled === false && d.customerLine?.trim()) mechanic = d.customerLine.trim().replace(/\s*T&Cs apply\.?$/i, '');
  const lines = String(describeSpec(s)).split('\n');
  const elig = lines.find((l) => l.startsWith('Eligible transactions:'));
  return {
    id: o.incentiveId ?? `${slug(String(s.name))}_${randomBytes(2).toString('hex')}`,
    label: String(s.name ?? '').trim(),
    size: maxCost <= 300 ? 'small' : 'big',
    mechanic,
    trigger,
    costType,
    cost,
    maxCostPerCustomer: maxCost,
    requires: [],
    eligibility: [],
    unmatchedCriteria: elig && !/: all/.test(elig) ? [elig.replace('Eligible transactions: ', 'Only transactions where ')] : [],
    validFrom: from,
    validTo: to,
    startsOn: own ? (s.startsOn === 'OPT_IN' ? 'opt_in' : 'given') : 'fixed',
    ...(own && joinBy(s) ? { joinBy: joinBy(s) as string } : {}),
    terms: d.terms ?? '',
    offerLine: d.customerLine ?? '',
    ...(Number(d.budgetCap) > 0 ? { budgetCap: Number(d.budgetCap) } : {}),
    status: 'draft',
    scope: scopeOfPrograms(s.programs ?? [], logos),
    ...(line !== 'credit_card' ? { line } : {}),
    kind,
    spec: s,
    chatId,
    ...(o.replaces ? { replaces: o.replaces } : {}),
  };
}

function describeCalcShort(c: any, unit: string): string {
  switch (c.type) {
    case 'FLAT_MULTIPLIER':
      return `${c.points} ${unit} per ₹${c.perAmount} spent`;
    case 'FLAT':
      return `${c.points} ${unit} per transaction`;
    case 'SLAB':
      return `${unit} by spend band`;
    default:
      return `${c.percent}% back${unit === 'cashback' ? '' : ` as ${unit}`}`;
  }
}

/** One offer in a conversation, as the chat's preview panel shows it. */
function offerView(o: ChatOffer, t: TenantConfig) {
  const r = readiness(o);
  const lane = LANES[laneOf(o.spec)];
  return {
    key: o.id,
    name: o.spec.name || 'New offer',
    lane: lane?.label ?? null,
    supported: lane?.supported ?? true,
    outcome: OUTCOMES[o.spec.outcomeType]?.label ?? null,
    label: null as null,
    cards: (o.spec.programs ?? []).length ? scopeText(scopeOfPrograms(o.spec.programs, programsOfType(t, o.spec.programType)), programsOfType(t, o.spec.programType)) : null,
    summary: describeSpec(o.spec),
    customerLine: o.details?.customerLine ?? null,
    missing: r.missing,
    errors: r.errors,
    ready: r.ok,
    incentiveId: o.incentiveId ?? null,
    replaces: o.replaces ?? null,
    started: !!o.spec.offerType,
  };
}

export function chatView(s: Session) {
  const t = resolveTenant(s.tenantId)!;
  return { chatId: s.id, kind: s.kind ?? 'offer', turns: transcript(s), offers: s.offers.map((o) => offerView(o, t)), activeOffer: s.activeOfferId, saved: s.created ?? [] };
}

const running = new Set<string>();

/**
 * One turn of the conversation (a new one when chatId is empty). Yields each tool the agent uses, so the screen can
 * say what it is doing, and returns the conversation. A failed turn leaves the conversation as it was.
 */
/** A turn in progress, by chat id, so the person can stop it (the Stop button). A stopped turn is undone like a failed one. */
const stops = new Map<string, AbortController>();
export async function stopOfferTurn(chatId: string): Promise<boolean> {
  const c = stops.get(chatId);
  if (!c) return false;
  c.abort();
  // Answer once the turn has wound down (up to 5 s), so a message sent straight after isn't refused as "still answering".
  for (let i = 0; i < 100 && stops.has(chatId); i++) await new Promise((r) => setTimeout(r, 50));
  return true;
}

export async function* offerTurn(tenantId: string, chatId: string | null, text: string, by: string, kind: 'cvp' | 'offer' = 'offer'): AsyncGenerator<{ type: string; name?: string; id?: string }, ReturnType<typeof chatView>> {
  const t = resolveTenant(tenantId);
  if (!t?.incentives) throw new Error('This bank has no offer menu.');
  if (!chatId && !moduleOn(t, kind === 'cvp' ? 'benefits' : 'offers')) throw new Error(kind === 'cvp' ? 'This bank does not use Benefits / CVP.' : 'This bank does not use Offers.');
  let s = chatId ? loadChat(tenantId, chatId) : null;
  if (chatId && !s) throw new Error('That conversation no longer exists.');
  if (!s) {
    s = { ...newSession(`oc-${randomBytes(5).toString('hex')}`), tenantId, kind } as Session;
    selectTenant(s, { id: tenantId, name: t.displayName });
  }
  if (running.has(s.id)) throw new Error('The agent is still answering in this conversation.');
  running.add(s.id);
  const stop = new AbortController();
  stops.set(s.id, stop);
  const before = JSON.stringify(s);
  const queue: { type: string; name?: string; id?: string }[] = [];
  let wake: (() => void) | null = null;
  const logos = logosFor(t);
  const ctx = {
    signal: stop.signal,
    bankName: t.displayName,
    logos,
    programsOfType: (pt: string) => programsOfType(t, pt),
    cohorts: () => liveCohorts(t.tenantId).map(cohortBrief),
    findCohorts: async (q: string) => (await findCohorts(t.tenantId, q)).map(cohortBrief),
    cohortDetail: (id: string) => cohortDetail(t.tenantId, id),
    // The budgets an offer falls under (2026-12-03): its own cap and the bank, portfolio and program budgets over its programs.
    budgets: (spec: { name?: string; programType?: string; programs?: string[] }, cap: number | undefined, incentiveId?: string) => {
      const of = programsOfType(t, spec?.programType);
      const sc = scopeOfPrograms(spec?.programs ?? [], of);
      const products = 'logos' in sc ? sc.logos : of.map((l) => l.logo_id);
      return statusFor(t, products, Number(cap) > 0 ? { name: String(spec?.name ?? 'This offer'), cap: Number(cap) } : null, incentiveId);
    },
    setup: setupFor(t),
    existing: () => incentivesFor(t).filter((i) => kindOfIncentive(i) === (s!.kind ?? 'offer')),
    cardsText: (sc: Scope | undefined) => scopeText(sc ?? { all: true }, logos),
    saveDraft: (o: ChatOffer) => {
      const r = saveAgentDraft(t, specToIncentive(o, t, s!.id, s!.kind ?? 'offer'), by);
      if (!r.ok || !r.incentive) throw new Error(`Not saved: ${(r.problems ?? [r.error]).join(' ')}`);
      // The customer-facing display and its banner are NOT written on save (Nimit, 2026-12-03): the manager taps "Write
      // the display" or "Generate new image" on the offer's page (server/offerAgent/creative.ts). Until then it is blank.
      const saved = r.incentive;
      return saved;
    },
    onEvent: (e: { type: string; name?: string; id?: string }) => {
      queue.push(e);
      wake?.();
    },
  };
  let done = false;
  let failure: Error | null = null;
  const work = chatTurn(s, text, ctx)
    .then(() => saveChat(s!))
    .catch((e: Error) => {
      failure = e;
      Object.assign(s!, JSON.parse(before));
      // Stopped: the chat on file goes back to how it was before this message too (a new one was saved with it).
      if (stop.signal.aborted) saveChat(s!);
    })
    .finally(() => {
      done = true;
      stops.delete(s!.id);
      running.delete(s!.id);
      wake?.();
    });
  // Saved before the first reply, so a new conversation has an id the screen can come back to.
  if (!chatId) saveChat(s);
  yield { type: 'chat', id: s.id };
  while (!done || queue.length) {
    if (queue.length) {
      yield queue.shift()!;
      continue;
    }
    await new Promise<void>((r) => (wake = r));
    wake = null;
  }
  await work;
  if (failure) throw failure;
  return chatView(s);
}

export { detailsMissing };
