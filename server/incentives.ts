// The incentive menu: special offers a campaign may use, on top of what the
// customer is already eligible for, each with its cost to the bank. The agent
// picks by id and never invents one. Features the customer already has (EMI
// conversion at the standard rate, the virtual card, points already earned)
// are not incentives: they are things to talk about in messages.
//
// The menu lives in one file per bank, managed by the bank's ops team on the
// Offers page:
//
//   <CAMPAIGN_DIR>/../incentives/<tenantId>.json
//
// Until a bank's ops team saves its first change, the bank gets the example
// menu below (standard credit card offers with dummy figures), marked as such.
// Offers are never deleted, only paused: campaigns refer to them by id.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { campaignDir } from './campaignFiles';
import { moduleOn, type TenantConfig } from './tenants';
import { canonicalCondition, conditionSql, signalConditionProblem, signalConditionText, signalsFor, type Signal, type SignalCondition } from './signals';
import { runWarehouseQuery, warehouseAvailable } from './warehouse';
import { bankHasLine, linesOfScope, type ProductLine } from './productLines';
import { scopeContext, type Scope } from './logos';

/**
 * How an offer costs the bank: a fixed amount; a share of spend; an EMI interest discount; a card fee waived; and, for
 * savings (since 2026-12-02), a share of the growth in balance (a balance build) or extra interest on the balance.
 */
export type CostType = 'flat' | 'pctOfSpend' | 'interest' | 'cardFee' | 'pctOfBalanceGrowth' | 'rateBonus';
/** What the customer must do to earn it. Card: spend, first spend, EMI. Savings and debit since 2026-12-02. */
export type TriggerAction = 'spend' | 'first_spend' | 'emi_conversion' | 'deposit' | 'balance_maintained' | 'salary_credit' | 'mandate_setup' | 'first_funding' | 'reactivation' | 'debit_activation' | 'debit_spend';
/** The product type each action belongs to. */
export const ACTION_LINE: Record<TriggerAction, ProductLine> = {
  spend: 'credit_card', first_spend: 'credit_card', emi_conversion: 'credit_card',
  deposit: 'savings', balance_maintained: 'savings', salary_credit: 'savings', mandate_setup: 'savings', first_funding: 'savings', reactivation: 'savings',
  debit_activation: 'debit_card', debit_spend: 'debit_card',
};

export interface Incentive {
  id: string;
  label: string;
  /** small or big: its rung on the cost ladder (0 is messages only, so never an incentive). */
  size: 'small' | 'big';
  /** What the customer gets. */
  mechanic: string;
  /** What the customer must do to earn it. */
  trigger: { action: TriggerAction; minAmount?: number; withinDays: number; category?: string };
  /** Campaign goal events this trigger serves (a spend goal needs a spend-triggered offer). */
  fitsGoals: string[];
  /** How its cost to the bank is worked out (by code, in the cost calculator). */
  costType: CostType;
  cost: { perRedemption?: number; ratePct?: number; capPerCustomer?: number; interestDiscountPctPa?: number; feeByCardType?: Record<string, number>; bonusBps?: number };
  /** The most one customer can cost the bank, for ordering the menu. */
  maxCostPerCustomer: number;
  /** Its own budget (₹, over its whole life; optional): once spent, new issuing stops (server/budgets.ts). */
  budgetCap?: number | null;
  /** Product eligibility it depends on: set by the bank's policy, never granted by a campaign. */
  requires: SignalCondition[];
  /** Who the offer is meant for, beyond what it requires. */
  eligibility: SignalCondition[];
  /**
   * Eligibility rules that can't be written in signals: the engine checks them when it issues the offer.
   * They only ever narrow who qualifies, so design-time counts and costs are an upper bound.
   */
  unmatchedCriteria: string[];
  validFrom: string;
  validTo: string;
  /**
   * When each customer's window (trigger.withinDays) starts: on the offer's own dates (fixed), when the customer opts in
   * (opt_in: the message must carry an "Opt in" button), or when a flow or campaign gives it (given). Absent: given, as
   * offers set up before this was a choice always counted withinDays from the message.
   */
  startsOn?: 'fixed' | 'opt_in' | 'given';
  /** Opt-in or given offers: the last day ("YYYY-MM-DD") a customer can join, withinDays before validTo, so everyone gets the full window. */
  joinBy?: string;
  /** Exact terms, to be quoted in messages. */
  terms: string;
  /**
   * The offer as the customer reads it, exactly. The agent never writes it:
   * it attaches the offer by id and the system puts this line into the
   * message (after the copy, before the CTA/link), like a link.
   */
  offerLine: string;
  /** live: the designer may use it · paused: kept, but not offered to new or existing campaigns · draft: being set up. */
  status: 'live' | 'paused' | 'draft';
  /** Example data, not the bank's real offer. */
  mock?: boolean;
  /** Which products it is for (absent = all of its type). A flow or campaign may use it only if it covers all of theirs. */
  scope?: Scope;
  /** The product type it is for (absent: credit cards, as every offer was before 2026-12-02). */
  line?: ProductLine;
  /** A soft label: a CVP (a standing benefit of the card) or an offer (targeted or time-bound). Nothing works differently. */
  kind?: 'cvp' | 'offer';
  /** The full configuration from the offer creation agent (server/offerAgent): lane, outcome, calculation, milestone, eligibility. */
  spec?: Record<string, unknown>;
  /** Who made it: the offer creation agent saves drafts only; a person approves them. */
  madeBy?: 'agent' | 'ops';
  /** The agent conversation it came from, to continue in chat. */
  chatId?: string;
  /** A draft that changes a live offer: approving it puts its content on that offer (same id, so flows keep it). */
  replaces?: string;
  approvedAt?: string;
  approvedBy?: string;
  updatedAt?: string;
  updatedBy?: string;
}

const VALID = { validFrom: '2026-11-01', validTo: '2027-03-31' };

function mockLibrary(feeByCardType: Record<string, number>): Incentive[] {
  return [
    {
      id: 'emi_fee_waiver',
      label: 'EMI processing fee waiver',
      size: 'small',
      mechanic: 'No processing fee when converting a purchase to EMI.',
      trigger: { action: 'emi_conversion', minAmount: 5000, withinDays: 30 },
      fitsGoals: ['EMI conversion', 'Transaction'],
      costType: 'flat',
      cost: { perRedemption: 199 },
      maxCostPerCustomer: 199,
      requires: [{ attribute: 'emi_eligible', operator: 'Is', value: 'true' }],
      eligibility: [],
      unmatchedCriteria: ['Not given an EMI fee waiver in the last 12 months (the engine checks).'],
      ...VALID,
      terms: 'Zero processing fee (usually ₹199 + GST) on converting a purchase of ₹5,000 or more to EMI within 30 days. One conversion per customer.',
      offerLine: 'Zero processing fee when you convert ₹5,000+ to EMI within 30 days. T&Cs apply.',
      status: 'live',
    },
    {
      id: 'points_2x_category',
      label: '2x reward points on a category',
      size: 'small',
      mechanic: 'Double reward points on spends in one category for 30 days.',
      trigger: { action: 'spend', withinDays: 30 },
      fitsGoals: ['Transaction'],
      costType: 'pctOfSpend',
      cost: { ratePct: 0.25, capPerCustomer: 200 },
      maxCostPerCustomer: 200,
      requires: [],
      eligibility: [],
      unmatchedCriteria: [],
      ...VALID,
      terms: '2x reward points on spends in the chosen category for 30 days from the offer date. Extra points capped at 800 (worth ₹200).',
      offerLine: '2x reward points on this category for 30 days (up to 800 extra points). T&Cs apply.',
      status: 'live',
    },
    {
      id: 'cashback_first_spend_100',
      label: '₹100 cashback on first spend',
      size: 'small',
      mechanic: '₹100 cashback on a first spend after a gap.',
      trigger: { action: 'first_spend', minAmount: 1000, withinDays: 14 },
      fitsGoals: ['Transaction'],
      costType: 'flat',
      cost: { perRedemption: 100 },
      maxCostPerCustomer: 100,
      requires: [],
      eligibility: [{ attribute: 'days_since_last_txn', operator: 'Greater than', value: '60' }],
      unmatchedCriteria: [],
      ...VALID,
      terms: '₹100 cashback on your first card spend of ₹1,000 or more within 14 days. Credited within 30 days. One per customer.',
      offerLine: 'Get ₹100 cashback on your first spend of ₹1,000+ within 14 days. T&Cs apply.',
      status: 'live',
    },
    {
      id: 'milestone_25k_voucher_500',
      label: 'Spend milestone: ₹500 voucher',
      size: 'big',
      mechanic: 'A ₹500 voucher for spending ₹25,000 in 30 days.',
      trigger: { action: 'spend', minAmount: 25000, withinDays: 30 },
      fitsGoals: ['Transaction'],
      costType: 'flat',
      cost: { perRedemption: 500 },
      maxCostPerCustomer: 500,
      requires: [],
      eligibility: [{ attribute: 'spend_90d', operator: 'Less than', value: '75000' }],
      unmatchedCriteria: [],
      ...VALID,
      terms: 'Spend ₹25,000 or more on your card within 30 days and get a ₹500 shopping voucher. Excludes fuel, rent and wallet loads. One per customer.',
      offerLine: 'Spend ₹25,000 in 30 days and get a ₹500 voucher. T&Cs apply.',
      status: 'live',
    },
    {
      id: 'annual_fee_waiver',
      label: 'Annual fee waiver',
      size: 'big',
      mechanic: "Next year's annual fee waived for spending ₹50,000 in 90 days.",
      trigger: { action: 'spend', minAmount: 50000, withinDays: 90 },
      fitsGoals: ['Transaction'],
      costType: 'cardFee',
      cost: { feeByCardType },
      maxCostPerCustomer: Math.max(0, ...Object.values(feeByCardType)),
      requires: [],
      eligibility: [],
      unmatchedCriteria: ['Not given a fee waiver in the last 12 months (the engine checks).'],
      ...VALID,
      terms: "Spend ₹50,000 or more within 90 days and next year's annual fee is waived. Not valid with any other fee waiver in the same year.",
      offerLine: "Spend ₹50,000 in 90 days and next year's annual fee is waived. T&Cs apply.",
      status: 'live',
    },
    {
      id: 'emi_rate_discount',
      label: 'EMI interest discount',
      size: 'big',
      mechanic: 'EMI at 13% a year instead of the standard 16%.',
      trigger: { action: 'emi_conversion', minAmount: 10000, withinDays: 30 },
      fitsGoals: ['EMI conversion', 'Transaction'],
      costType: 'interest',
      cost: { interestDiscountPctPa: 3 },
      maxCostPerCustomer: 1500,
      requires: [
        { attribute: 'emi_eligible', operator: 'Is', value: 'true' },
        { attribute: 'max_emi_amount', operator: 'Greater than', value: '9999' },
      ],
      eligibility: [],
      unmatchedCriteria: [],
      ...VALID,
      terms: 'Convert a purchase of ₹10,000 or more to EMI within 30 days at 13% p.a. (standard 16% p.a.). Tenures 3 to 12 months. Processing fee applies.',
      offerLine: 'EMI at 13% p.a. (usually 16%) on ₹10,000+ converted within 30 days. T&Cs apply.',
      status: 'live',
    },
    {
      id: 'no_cost_emi_electronics',
      label: 'No-cost EMI on electronics',
      size: 'big',
      mechanic: 'Zero-interest EMI on electronics purchases; the bank pays the interest.',
      trigger: { action: 'emi_conversion', minAmount: 10000, withinDays: 30, category: 'electronics' },
      fitsGoals: ['EMI conversion', 'Transaction'],
      costType: 'interest',
      cost: { interestDiscountPctPa: 16 },
      maxCostPerCustomer: 5000,
      requires: [
        { attribute: 'emi_eligible', operator: 'Is', value: 'true' },
        { attribute: 'max_emi_amount', operator: 'Greater than', value: '9999' },
      ],
      eligibility: [{ attribute: 'top_category', operator: 'Equals', value: 'electronics' }],
      unmatchedCriteria: [],
      ...VALID,
      terms: 'No-cost EMI (0% interest) on electronics purchases of ₹10,000 or more converted within 30 days, for 3 or 6 months. Processing fee applies.',
      offerLine: 'No-cost EMI on electronics of ₹10,000+ for 3 or 6 months. T&Cs apply.',
      status: 'live',
    },
  ];
}

const VALID_CVP = { validFrom: '2026-11-01', validTo: '2036-10-31' };
const casaOffer = (o: Omit<Incentive, 'fitsGoals' | 'requires' | 'eligibility' | 'status' | 'validFrom' | 'validTo'> & Partial<Incentive>): Incentive => ({
  requires: [],
  eligibility: [],
  status: 'live',
  ...(o.kind === 'cvp' ? VALID_CVP : VALID),
  fitsGoals: goalsFor(o.trigger.action),
  ...o,
});

/**
 * Savings account and debit card examples (bank-wide since 2026-12-02), modelled on what Indian banks run (research,
 * 2025-26: DBS balance build, IndusInd Golden Ticket, HDFC salary and debit offers, ICICI dormancy, debit lounge access).
 * For every savings account or debit card of the bank (no scope = all of the type).
 */
function casaLibrary(): Incentive[] {
  return [
    casaOffer({
      id: 'balance_build_quarter', label: 'Balance build reward', size: 'big', line: 'savings',
      mechanic: '1% of the growth in average monthly balance over 90 days, up to ₹500.',
      trigger: { action: 'deposit', minAmount: 25000, withinDays: 90 },
      costType: 'pctOfBalanceGrowth', cost: { ratePct: 1, capPerCustomer: 500 }, maxCostPerCustomer: 500,
      unmatchedCriteria: ['Growth is measured on the average monthly balance, against the month before the window. Money moved out and back in does not count (the engine checks).'],
      terms: 'Grow your average monthly balance by ₹25,000 or more within 90 days and get 1% of the growth as cashback, up to ₹500. Measured on the average monthly balance against the month before you start. Paid within 30 days of the window ending.',
      offerLine: 'Grow your balance by ₹25,000+ in 90 days and get 1% of the growth back, up to ₹500. T&Cs apply.',
    }),
    casaOffer({
      id: 'first_funding_150', label: 'First funding reward', size: 'small', line: 'savings',
      mechanic: '₹150 for adding ₹50,000 to a new account within 30 days.',
      trigger: { action: 'first_funding', minAmount: 50000, withinDays: 30 },
      costType: 'flat', cost: { perRedemption: 150 }, maxCostPerCustomer: 150,
      unmatchedCriteria: ['Accounts opened in the last 60 days only (the engine checks).'],
      terms: 'Add ₹50,000 or more to your new savings account within 30 days and get ₹150 cashback. Once per customer. The balance must stay for 30 days.',
      offerLine: 'Add ₹50,000 to your new account within 30 days and get ₹150 back. T&Cs apply.',
    }),
    casaOffer({
      id: 'salary_credit_250', label: 'Salary credit reward', size: 'small', line: 'savings',
      mechanic: '₹250 voucher when salary is credited within 60 days.',
      trigger: { action: 'salary_credit', minAmount: 25000, withinDays: 60 },
      costType: 'flat', cost: { perRedemption: 250 }, maxCostPerCustomer: 250,
      unmatchedCriteria: ['A salary credit of ₹25,000 or more from an employer (the engine checks the credit is tagged as salary).'],
      terms: 'Get your salary of ₹25,000 or more credited to this account within 60 days and get a ₹250 shopping voucher. Once per customer.',
      offerLine: 'Get your salary credited here within 60 days and get a ₹250 voucher. T&Cs apply.',
    }),
    casaOffer({
      id: 'autopay_cashback_100', label: 'Autopay cashback', size: 'small', line: 'savings',
      mechanic: '₹100 cashback for setting up autopay for a bill, SIP or subscription within 30 days.',
      trigger: { action: 'mandate_setup', withinDays: 30 },
      costType: 'flat', cost: { perRedemption: 100 }, maxCostPerCustomer: 100,
      unmatchedCriteria: ['The first debit under the mandate must go through (the engine checks).'],
      terms: 'Set up UPI AutoPay, NACH or a standing instruction from this account within 30 days and get ₹100 cashback after the first payment goes through. Once per customer.',
      offerLine: 'Set up autopay for a bill or SIP within 30 days and get ₹100 back. T&Cs apply.',
    }),
    casaOffer({
      id: 'reactivation_100', label: 'Welcome back reward', size: 'small', line: 'savings',
      mechanic: '₹100 for making a transaction from a quiet account within 30 days.',
      trigger: { action: 'reactivation', withinDays: 30 },
      costType: 'flat', cost: { perRedemption: 100 }, maxCostPerCustomer: 100,
      unmatchedCriteria: ['Accounts with no transaction by the customer for 6 months or more (the engine checks).'],
      terms: 'Make any payment or deposit from your account within 30 days and get ₹100 cashback. Reactivating an account is free. Once per customer.',
      offerLine: 'Make one payment from your account in 30 days and get ₹100 back. T&Cs apply.',
    }),
    casaOffer({
      id: 'balance_rate_bonus', label: 'Bonus interest', size: 'big', line: 'savings',
      mechanic: '0.25% a year extra interest for 90 days on a balance kept above ₹1 lakh, up to ₹300.',
      trigger: { action: 'balance_maintained', minAmount: 100000, withinDays: 90 },
      costType: 'rateBonus', cost: { bonusBps: 25, capPerCustomer: 300 }, maxCostPerCustomer: 300,
      unmatchedCriteria: [],
      terms: 'Keep an average monthly balance of ₹1 lakh or more and earn 0.25% a year extra interest for 90 days, up to ₹300. Paid with the quarterly interest.',
      offerLine: 'Keep ₹1 lakh+ in your account and earn 0.25% extra interest for 90 days. T&Cs apply.',
    }),
    casaOffer({
      id: 'debit_activation_50', label: 'Debit card first purchase', size: 'small', line: 'debit_card',
      mechanic: '₹50 for activating the debit card and making a first purchase within 21 days.',
      trigger: { action: 'debit_activation', withinDays: 21 },
      costType: 'flat', cost: { perRedemption: 50 }, maxCostPerCustomer: 50,
      unmatchedCriteria: ['Debit cards not yet activated (the engine checks).'],
      terms: 'Activate your debit card and make a purchase in a shop or online within 21 days and get ₹50 cashback. Once per customer.',
      offerLine: 'Activate your debit card and shop within 21 days to get ₹50 back. T&Cs apply.',
    }),
    casaOffer({
      id: 'debit_online_5pct', label: 'Debit card online cashback', size: 'small', line: 'debit_card',
      mechanic: '5% cashback on debit card shop and online purchases for 30 days, up to ₹200.',
      trigger: { action: 'debit_spend', withinDays: 30 },
      costType: 'pctOfSpend', cost: { ratePct: 5, capPerCustomer: 200 }, maxCostPerCustomer: 200,
      unmatchedCriteria: [],
      terms: 'Get 5% cashback on purchases with your debit card in shops and online for 30 days, up to ₹200. UPI and ATM withdrawals do not count.',
      offerLine: 'Get 5% back on debit card shopping for 30 days, up to ₹200. T&Cs apply.',
    }),
    casaOffer({
      id: 'debit_rewards_1pct', label: 'Debit card rewards', size: 'small', line: 'debit_card', kind: 'cvp',
      mechanic: '1% back on debit card purchases, up to ₹500 a month.',
      trigger: { action: 'debit_spend', withinDays: 30 },
      costType: 'pctOfSpend', cost: { ratePct: 1, capPerCustomer: 500 }, maxCostPerCustomer: 500,
      unmatchedCriteria: [],
      terms: 'Earn 1% back on purchases with your debit card in shops and online, up to ₹500 a month. UPI, ATM, wallet loads and fuel do not count.',
      offerLine: 'Your debit card gives 1% back on shopping, up to ₹500 a month. T&Cs apply.',
    }),
    casaOffer({
      id: 'debit_lounge', label: 'Debit card lounge access', size: 'big', line: 'debit_card', kind: 'cvp',
      mechanic: 'One airport lounge visit a quarter after spending ₹10,000 on the debit card in the quarter before.',
      trigger: { action: 'debit_spend', minAmount: 10000, withinDays: 90 },
      costType: 'flat', cost: { perRedemption: 1200 }, maxCostPerCustomer: 1200,
      unmatchedCriteria: ['Signature and Mastercard World debit cards (the engine checks the card variant).'],
      terms: 'Spend ₹10,000 or more on your debit card in a quarter and get one free domestic airport lounge visit in the next quarter.',
      offerLine: 'Spend ₹10,000 a quarter on your debit card and get a free lounge visit. T&Cs apply.',
    }),
  ];
}

/** Annual fees per card variant: assumed for the mock (the mock data has card variants, not fees). */
const MOCK_FEES: Record<string, Record<string, number>> = {
  yesbank: { 'Yes Prosperity Edge': 499, 'Yes First Preferred': 999, 'Yes First Exclusive': 2499 },
  indusind: { 'IndusInd Nexxt': 499, 'IndusInd Platinum Aura': 999, 'IndusInd Legend': 1499, 'IndusInd Pinnacle': 2499 },
};

export function incentivesDir(): string {
  return process.env.INCENTIVES_DIR ? resolve(process.env.INCENTIVES_DIR) : resolve(dirname(campaignDir()), 'incentives');
}

const fileFor = (tenantId: string, dir: string) => {
  if (!/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid tenant id.');
  return join(dir, `${tenantId}.json`);
};

type MenuTenant = Pick<TenantConfig, 'tenantId' | 'incentives' | 'warehouse'> & Partial<Pick<TenantConfig, 'modules'>>;

/** The example menu a bank starts with, marked as example data. */
/** The savings and debit examples, for a bank whose catalogue has savings accounts. */
const casaExamples = (tenant: MenuTenant): Incentive[] => (tenant.warehouse?.bank && bankHasLine(tenant.warehouse.bank, 'savings') ? casaLibrary().map((i) => ({ ...i, mock: true })) : []);
const exampleMenu = (tenant: MenuTenant): Incentive[] => [...mockLibrary(MOCK_FEES[tenant.warehouse?.bank ?? ''] ?? { Standard: 499 }).map((i) => settleKind({ ...i, mock: true })), ...casaExamples(tenant)];

/** Benefits / CVP or Offers: which tab an item lives on. The fee waiver on spend is a standing card benefit. */
export const kindOfIncentive = (i: Pick<Incentive, 'kind'>): 'cvp' | 'offer' => (i.kind === 'cvp' ? 'cvp' : 'offer');
function settleKind(i: Incentive): Incentive {
  return !i.kind && i.id === 'annual_fee_waiver' ? { ...i, kind: 'cvp' } : i;
}
/** The module an item belongs to. */
const moduleOf = (i: Pick<Incentive, 'kind'>) => (kindOfIncentive(i) === 'cvp' ? 'benefits' : 'offers');
const NO_MODULE = { benefits: 'This bank does not use Benefits / CVP.', offers: 'This bank does not use Offers.' } as const;

/** Whether a flow or campaign has anything to attach: the bank uses Benefits / CVP, Offers or both. */
export const rewardsOn = (tenant: MenuTenant | null | undefined) => moduleOn(tenant, 'offers') || moduleOn(tenant, 'benefits');

/** What a flow or campaign may attach to a message: benefits and offers alike, from whichever modules the bank uses. */
export function offersFor(tenant: MenuTenant | null | undefined, dir = incentivesDir()): Incentive[] {
  return incentivesFor(tenant, dir).filter((i) => moduleOn(tenant, moduleOf(i)));
}

/** The incentive menu for a bank, paused and draft offers included. Empty when it has none. */
export function incentivesFor(tenant: MenuTenant | null | undefined, dir = incentivesDir()): Incentive[] {
  if (!tenant?.incentives) return [];
  // Without a bank id there is no file to read: the starting menu.
  if (!tenant.tenantId) return exampleMenu(tenant);
  const p = fileFor(tenant.tenantId, dir);
  if (existsSync(p)) {
    try {
      const saved = (JSON.parse(readFileSync(p, 'utf8')) as Incentive[]).map(settleKind);
      // A menu saved before savings and debit existed gets their examples added. Only then: a menu that already has a
      // savings or debit offer of its own has chosen its own (2026-12-03: deleted examples stayed deleted).
      if (saved.some((i) => (i.line ?? 'credit_card') !== 'credit_card')) return saved;
      const have = new Set(saved.map((i) => i.id));
      return [...saved, ...casaExamples(tenant).filter((i) => !have.has(i.id))];
    } catch {
      /* a broken file falls back to the example menu */
    }
  }
  return exampleMenu(tenant);
}

export function writeMenu(tenantId: string, menu: Incentive[], dir: string): void {
  const p = fileFor(tenantId, dir);
  mkdirSync(dir, { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(menu, null, 1));
  renameSync(tmp, p);
}

const ID = /^[a-z][a-z0-9_]{1,40}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ACTIONS = Object.keys(ACTION_LINE) as TriggerAction[];
const COST_TYPES: CostType[] = ['flat', 'pctOfSpend', 'interest', 'cardFee', 'pctOfBalanceGrowth', 'rateBonus'];
const num = (v: unknown) => (v === '' || v == null ? NaN : Number(v));
const pos = (v: unknown) => Number.isFinite(num(v)) && num(v) > 0;

/** The goals an offer serves follow from what the customer must do. */
const GOALS: Record<TriggerAction, string[]> = {
  spend: ['Transaction'],
  first_spend: ['Transaction'],
  emi_conversion: ['EMI conversion', 'Transaction'],
  deposit: ['Deposit Made', 'Balance Reached'],
  balance_maintained: ['Balance Reached', 'Deposit Made'],
  first_funding: ['Deposit Made', 'Balance Reached'],
  salary_credit: ['Salary Credited'],
  mandate_setup: ['Mandate Set Up'],
  reactivation: ['Account Reactivated'],
  debit_activation: ['Debit Card Activated', 'Debit Card Transaction'],
  debit_spend: ['Debit Card Transaction'],
};
const goalsFor = (action: TriggerAction) => GOALS[action] ?? ['Transaction'];

/** The product type an offer is for. */
export const lineOfIncentive = (i: Pick<Incentive, 'line' | 'trigger'>): ProductLine => i.line ?? ACTION_LINE[i.trigger?.action] ?? 'credit_card';
/** Whether an offer fits an item's products: its product type is one the item covers (an item for all products takes any). */
export function fitsLines(i: Pick<Incentive, 'line' | 'trigger'>, scope: Scope | null | undefined): boolean {
  if (!scope || 'all' in scope) return true;
  return linesOfScope(scope).includes(lineOfIncentive(i));
}

/**
 * Checks an offer as ops entered it and returns it cleaned (cost fields that
 * don't belong to its cost type dropped, conditions spelled canonically, the
 * most it can cost per customer worked out), or the problems, in plain words.
 */
export function checkIncentive(input: Partial<Incentive>, signals: Signal[]): { incentive?: Incentive; problems: string[] } {
  const problems: string[] = [];
  const str = (v: unknown) => String(v ?? '').trim();
  const id = str(input.id);
  if (!ID.test(id)) problems.push('The reference is lower-case letters, digits and underscores, starting with a letter (e.g. cashback_first_spend_100).');
  for (const [k, name] of [['label', 'a name'], ['mechanic', 'what the customer gets'], ['terms', 'the full terms'], ['offerLine', 'the line the customer reads']] as const) if (!str(input[k])) problems.push(`Give the offer ${name}.`);
  const offerLine = str(input.offerLine);
  if (offerLine.length > 160) problems.push(`The line the customer reads is ${offerLine.length} characters. Keep it to 160: it goes into SMS.`);
  if (/https?:\/\/|www\./i.test(offerLine)) problems.push('The line the customer reads cannot carry a link. Links are added from the Links list.');
  const size = input.size === 'big' ? 'big' : input.size === 'small' ? 'small' : null;
  if (!size) problems.push('Say whether the offer is small or big.');

  const t = (input.trigger ?? {}) as Partial<Incentive['trigger']>;
  const action = ACTIONS.find((a) => a === t.action);
  if (!action) problems.push('Say what the customer must do: spend, make a first spend, convert to EMI; for savings: deposit, keep a balance, get salary credited, set up autopay, fund a new account, reactivate; for debit: activate, or spend.');
  if (!(Number.isInteger(num(t.withinDays)) && num(t.withinDays) >= 1 && num(t.withinDays) <= 365)) problems.push('The window to earn it is a whole number of days, 1 to 365.');
  if (t.minAmount != null && String(t.minAmount) !== '' && !(Number.isFinite(num(t.minAmount)) && num(t.minAmount) >= 0)) problems.push('The minimum amount must be a number of rupees.');
  const trigger: Incentive['trigger'] = {
    action: action ?? 'spend',
    ...(pos(t.minAmount) ? { minAmount: num(t.minAmount) } : {}),
    withinDays: num(t.withinDays),
    ...(str(t.category) ? { category: str(t.category) } : {}),
  };

  const costType = COST_TYPES.find((c) => c === input.costType);
  const c = (input.cost ?? {}) as Incentive['cost'];
  let cost: Incentive['cost'] = {};
  let maxCost = NaN;
  // Its product type: as given, else from what the customer must do.
  const line: ProductLine = input.line === 'savings' || input.line === 'debit_card' || input.line === 'credit_card' ? input.line : ACTION_LINE[action ?? 'spend'];
  if (action && ACTION_LINE[action] !== line) problems.push(`"${action.replace(/_/g, ' ')}" is a ${ACTION_LINE[action].replace('_', ' ')} action, but the offer is for ${line.replace('_', ' ')}s.`);
  if (!costType) problems.push('Say how the offer costs the bank: a fixed amount, a share of spend, an interest discount, a card fee, a share of balance growth, or extra interest on the balance.');
  else if (costType === 'flat') {
    if (!pos(c.perRedemption)) problems.push('A fixed-cost offer needs its cost per customer who earns it, in rupees.');
    cost = { perRedemption: num(c.perRedemption) };
    maxCost = num(c.perRedemption);
  } else if (costType === 'pctOfSpend') {
    if (action && !['spend', 'first_spend', 'debit_spend'].includes(action)) problems.push('A share-of-spend cost needs a spend trigger.');
    if (!(pos(c.ratePct) && num(c.ratePct) <= 100)) problems.push('A share-of-spend offer needs its cost as a % of spend, above 0 and at most 100.');
    if (!pos(c.capPerCustomer)) problems.push('A share-of-spend offer needs a cap per customer, in rupees.');
    cost = { ratePct: num(c.ratePct), capPerCustomer: num(c.capPerCustomer) };
    maxCost = num(c.capPerCustomer);
  } else if (costType === 'interest') {
    if (action !== 'emi_conversion') problems.push('An interest discount only works with an EMI conversion trigger.');
    if (!(pos(c.interestDiscountPctPa) && num(c.interestDiscountPctPa) <= 50)) problems.push('An interest discount needs the points a year the bank gives up, above 0 and at most 50.');
    if (!pos(input.maxCostPerCustomer)) problems.push('An interest discount needs the most it can cost the bank per customer, in rupees.');
    cost = { interestDiscountPctPa: num(c.interestDiscountPctPa) };
    maxCost = num(input.maxCostPerCustomer);
  } else if (costType === 'pctOfBalanceGrowth') {
    if (action && !['deposit', 'balance_maintained', 'first_funding'].includes(action)) problems.push('A share of balance growth needs a deposit or balance trigger.');
    if (!(pos(c.ratePct) && num(c.ratePct) <= 10)) problems.push('A balance-build reward needs its cost as a % of the balance growth, above 0 and at most 10.');
    if (!pos(c.capPerCustomer)) problems.push('A balance-build reward needs a cap per customer, in rupees.');
    cost = { ratePct: num(c.ratePct), capPerCustomer: num(c.capPerCustomer) };
    maxCost = num(c.capPerCustomer);
  } else if (costType === 'rateBonus') {
    if (action && !['deposit', 'balance_maintained'].includes(action)) problems.push('Extra interest needs a deposit or balance trigger.');
    if (!(pos(c.bonusBps) && num(c.bonusBps) <= 500)) problems.push('Extra interest needs the bonus in basis points a year, above 0 and at most 500.');
    if (!pos(c.capPerCustomer)) problems.push('Extra interest needs a cap per customer, in rupees.');
    cost = { bonusBps: num(c.bonusBps), capPerCustomer: num(c.capPerCustomer) };
    maxCost = num(c.capPerCustomer);
  } else {
    if (line !== 'credit_card') problems.push('A card fee waiver is for credit cards.');
    const fees = Object.entries(c.feeByCardType ?? {}).map(([k, v]) => [k.trim(), num(v)] as const).filter(([k]) => k);
    if (!fees.length) problems.push('A card-fee offer needs the annual fee for each card type.');
    if (fees.some(([, v]) => !(Number.isFinite(v) && v >= 0))) problems.push('Each card fee must be a number of rupees.');
    cost = { feeByCardType: Object.fromEntries(fees) };
    maxCost = Math.max(0, ...fees.map(([, v]) => v));
  }

  const conds = (list: unknown, what: string): SignalCondition[] =>
    (Array.isArray(list) ? list : []).map((raw) => {
      const cond = canonicalCondition(signals, raw as SignalCondition);
      const p = signalConditionProblem(signals, cond, 'eligibility');
      if (p) problems.push(`${what}: ${p.replace(/ Use list_signals;.*$/, '')}`);
      return cond;
    });
  const requires = conds(input.requires, 'Product rule');
  const eligibility = conds(input.eligibility, 'Meant for');
  const unmatchedCriteria = (Array.isArray(input.unmatchedCriteria) ? input.unmatchedCriteria : []).map(str).filter(Boolean);

  const validFrom = str(input.validFrom);
  const validTo = str(input.validTo);
  if (!DATE.test(validFrom) || !DATE.test(validTo)) problems.push('Give the dates the offer is valid, from and to.');
  else if (validFrom > validTo) problems.push('The offer ends before it starts.');
  const status = input.status === 'paused' || input.status === 'draft' ? input.status : 'live';

  if (problems.length) return { problems };
  return {
    problems,
    incentive: {
      id,
      label: str(input.label),
      size: size!,
      mechanic: str(input.mechanic),
      trigger,
      fitsGoals: goalsFor(trigger.action),
      costType: costType!,
      cost,
      maxCostPerCustomer: maxCost,
      requires,
      eligibility,
      unmatchedCriteria,
      validFrom,
      validTo,
      ...(input.startsOn === 'fixed' || input.startsOn === 'opt_in' || input.startsOn === 'given' ? { startsOn: input.startsOn } : {}),
      ...(input.startsOn !== 'fixed' && typeof input.joinBy === 'string' && DATE.test(input.joinBy) ? { joinBy: input.joinBy } : {}),
      terms: str(input.terms),
      offerLine,
      status,
      ...(input.scope ? { scope: input.scope } : {}),
      ...(line !== 'credit_card' ? { line } : {}),
      ...(input.kind === 'cvp' || input.kind === 'offer' ? { kind: input.kind } : {}),
      ...(Number(input.budgetCap) > 0 ? { budgetCap: Math.round(Number(input.budgetCap)) } : {}),
    },
  };
}

/** Adds or changes an offer. Its reference, once created, never changes. Saving turns the example menu into the bank's own. */
export function saveIncentive(tenant: MenuTenant & Pick<TenantConfig, 'warehouse'>, input: Partial<Incentive>, by = 'ops', dir = incentivesDir()): { ok: boolean; error?: string; problems?: string[]; incentive?: Incentive } {
  if (!tenant.incentives) return { ok: false, error: 'This bank has no offer menu.' };
  if (!moduleOn(tenant, moduleOf(input))) return { ok: false, error: NO_MODULE[moduleOf(input)] };
  const { incentive, problems } = checkIncentive(input, signalsFor(tenant));
  if (!incentive) return { ok: false, error: problems[0], problems };
  const menu = incentivesFor(tenant, dir);
  const prev = menu.find((i) => i.id === incentive.id);
  if (prev?.status === 'draft' && incentive.status === 'live') return { ok: false, error: 'A draft goes live only through Approve and go live on its page.', problems: ['A draft goes live only through Approve and go live on its page.'] };
  const keep = prev ? { startsOn: prev.startsOn, joinBy: prev.joinBy, spec: prev.spec, madeBy: prev.madeBy, chatId: prev.chatId, replaces: prev.replaces, approvedAt: prev.approvedAt, approvedBy: prev.approvedBy } : {};
  const saved: Incentive = JSON.parse(JSON.stringify({ ...keep, ...incentive, updatedAt: new Date().toISOString(), updatedBy: by }));
  writeMenu(tenant.tenantId, prev ? menu.map((i) => (i.id === saved.id ? saved : i)) : [...menu, saved], dir);
  return { ok: true, incentive: saved };
}

/**
 * Saves an offer's customer-facing display block (2026-12-03, server/offerAgent/creative.ts) into its spec. Never
 * touches the offer's mechanics or status. An offer made before the agent gets a spec holding only its display.
 */
export function setIncentiveDisplay(tenant: MenuTenant, id: string, display: Record<string, unknown>, dir = incentivesDir()): { ok: boolean; error?: string } {
  const menu = incentivesFor(tenant, dir);
  const cur = menu.find((i) => i.id === id);
  if (!cur) return { ok: false, error: `No offer "${id}".` };
  const spec = { ...(cur.spec ?? {}), display: { ...((cur.spec as { display?: object } | undefined)?.display ?? {}), ...display } };
  writeMenu(tenant.tenantId, menu.map((i) => (i.id === id ? { ...i, spec } : i)), dir);
  return { ok: true };
}

/**
 * Sets or clears an offer or benefit's own budget (₹ over its life; server/budgets.ts). A cap only ever limits spend,
 * so it takes effect at once, without a new approval. Never touches anything else.
 */
export function setIncentiveBudgetCap(tenant: MenuTenant, id: string, cap: number | null, dir = incentivesDir()): { ok: boolean; error?: string } {
  const menu = incentivesFor(tenant, dir);
  if (!menu.some((i) => i.id === id)) return { ok: false, error: `No offer "${id}".` };
  if (cap != null && !(Number(cap) > 0)) return { ok: false, error: 'A budget is in rupees and more than zero. Leave it empty for none.' };
  writeMenu(tenant.tenantId, menu.map((i) => (i.id === id ? { ...i, budgetCap: cap == null ? null : Math.round(Number(cap)) } : i)), dir);
  return { ok: true };
}

/** Pauses, resumes or drafts an offer. */
export function setIncentiveStatus(tenant: MenuTenant, id: string, status: Incentive['status'], by = 'ops', dir = incentivesDir()): { ok: boolean; error?: string } {
  if (!['live', 'paused', 'draft'].includes(status)) return { ok: false, error: 'Unknown status.' };
  const menu = incentivesFor(tenant, dir);
  const cur = menu.find((i) => i.id === id);
  if (!cur) return { ok: false, error: `No offer "${id}".` };
  // Going live is approval's job alone (approveIncentive): a draft can't be switched on here.
  if (status === 'live' && cur.status === 'draft') return { ok: false, error: 'A draft goes live only through Approve and go live on its page.' };
  writeMenu(tenant.tenantId, menu.map((i) => (i.id === id ? { ...i, status, updatedAt: new Date().toISOString(), updatedBy: by } : i)), dir);
  return { ok: true };
}

/**
 * Saves a draft made by the offer creation agent. Always a draft: there is no way to pass a status. A second save of
 * the same conversation's offer updates its draft, never a live offer.
 */
export function saveAgentDraft(tenant: MenuTenant & Pick<TenantConfig, 'warehouse'>, input: Partial<Incentive>, by: string, dir = incentivesDir()): { ok: boolean; error?: string; problems?: string[]; incentive?: Incentive } {
  if (!tenant.incentives) return { ok: false, error: 'This bank has no offer menu.' };
  if (!moduleOn(tenant, moduleOf(input))) return { ok: false, error: NO_MODULE[moduleOf(input)] };
  const menu = incentivesFor(tenant, dir);
  const prev = menu.find((i) => i.id === input.id);
  if (prev && prev.status !== 'draft') return { ok: false, error: `"${prev.label}" is ${prev.status}; the agent can only change drafts.` };
  const { incentive, problems } = checkIncentive({ ...input, status: 'draft' }, signalsFor(tenant));
  if (!incentive) return { ok: false, error: problems[0], problems };
  const saved: Incentive = JSON.parse(JSON.stringify({ ...incentive, status: 'draft', madeBy: 'agent', spec: input.spec, chatId: input.chatId, replaces: input.replaces, updatedAt: new Date().toISOString(), updatedBy: by }));
  writeMenu(tenant.tenantId, prev ? menu.map((i) => (i.id === saved.id ? saved : i)) : [...menu, saved], dir);
  return { ok: true, incentive: saved };
}

/**
 * The only way an offer goes live: a person taps Approve and go live on a draft. A draft that changes a live offer
 * puts its content on that offer (same id, so flows and campaigns that use it keep it) and is then removed.
 */
export function approveIncentive(tenant: MenuTenant, id: string, by: string, dir = incentivesDir()): { ok: boolean; error?: string; id?: string } {
  const menu = incentivesFor(tenant, dir);
  const d = menu.find((i) => i.id === id);
  if (!d) return { ok: false, error: `No offer "${id}".` };
  if (d.status !== 'draft') return { ok: false, error: `"${d.label}" is not a draft.` };
  if (!moduleOn(tenant, moduleOf(d))) return { ok: false, error: NO_MODULE[moduleOf(d)] };
  const now = new Date().toISOString();
  const target = d.replaces ? menu.find((i) => i.id === d.replaces) : undefined;
  if (target) {
    const merged: Incentive = { ...d, id: target.id, replaces: undefined, status: 'live', approvedAt: now, approvedBy: by, updatedAt: now, updatedBy: by };
    writeMenu(tenant.tenantId, menu.filter((i) => i.id !== d.id).map((i) => (i.id === target.id ? merged : i)), dir);
    return { ok: true, id: target.id };
  }
  writeMenu(tenant.tenantId, menu.map((i) => (i.id === id ? { ...i, status: 'live' as const, approvedAt: now, approvedBy: by, updatedAt: now, updatedBy: by } : i)), dir);
  return { ok: true, id };
}

/**
 * The live benefits these cardholders already have, for the designer's status block: to mention in messages,
 * or to attach like an offer. A benefit counts when it is for any of the item's cards.
 */
export function benefitsBlock(c: { scope?: Scope | null }, tenant: MenuTenant | null | undefined, today: string): string {
  if (!moduleOn(tenant, 'benefits') || !c.scope) return '';
  const live = incentivesFor(tenant).filter((i) => kindOfIncentive(i) === 'cvp' && i.status === 'live' && i.validTo >= today);
  const mine = 'all' in c.scope ? null : new Set(c.scope.logos);
  const hits = live.filter((i) => !i.scope || 'all' in i.scope || !mine || i.scope.logos.some((l) => mine.has(l)));
  if (!hits.length) return '';
  return [
    '## Benefits these cardholders already have (mention them when they help, or attach one like an offer)',
    ...hits.map((i) => `- ${i.label}: "${i.offerLine}"${i.scope && !('all' in i.scope) ? ` (for ${i.scope.logos.join(', ')} only)` : ''}. Runs to ${i.validTo}.`),
  ].join('\n');
}

/** Whether an offer covers every card logo of a flow's or campaign's scope (an offer with no scope is for all cards). */
export function coversScope(i: Incentive, scope: Scope | null | undefined): boolean {
  // A savings offer never goes to a credit card item, and the other way round (bank-wide since 2026-12-02).
  if (!fitsLines(i, scope)) return false;
  if (!i.scope || 'all' in i.scope) return true;
  if (!scope) return true; // scope not settled yet: the build refuses without one
  if ('all' in scope) return false;
  const mine = new Set(i.scope.logos);
  return scope.logos.every((l) => mine.has(l));
}

/** Valid for the campaign's dates (spend is each campaign's own budget, not the offer's): live, and running at least over the whole window (or, with no dates, live today). */
export function validFor(i: Incentive, dates: { startDate?: string; endDate?: string } | null | undefined, today: string): boolean {
  if (i.status !== 'live') return false;
  const from = dates?.startDate ?? today;
  const to = dates?.endDate ?? from;
  // An opt-in or given offer can be handed out until joinBy (each customer then gets their full window); a fixed one until it ends.
  return i.validFrom <= from && (i.joinBy ?? i.validTo) >= to;
}

/** How a customer's window starts, in the designer's and the page's words. */
export function startsOnText(i: Pick<Incentive, 'startsOn' | 'trigger' | 'joinBy' | 'validTo'>): string {
  if (i.startsOn === 'opt_in') return `Opt-in: each customer gets ${i.trigger.withinDays} days from when they opt in. Opt-ins close on ${i.joinBy ?? i.validTo}.`;
  if (i.startsOn === 'fixed') return `Fixed dates: everyone earns until ${i.validTo}.`;
  return `Each customer gets ${i.trigger.withinDays} days from when the message gives them the offer${i.joinBy ? `. It can be given until ${i.joinBy}` : ''}.`;
}

/** Problems with an incentive's own conditions against this bank's signals (e.g. a signal the bank doesn't have). */
export function incentiveProblems(i: Incentive, signals: Signal[]): string[] {
  return [...i.requires, ...i.eligibility].map((c) => signalConditionProblem(signals, c, 'eligibility')).filter((x): x is string => !!x);
}

/** How many of a group's customers meet the offer's requirements, and its targeting. Needs the warehouse. */
export function qualifyingShare(bank: string, signals: Signal[], groupSql: string, i: Incentive, scope?: Scope | null): { size: number; meetRequires: number; qualify: number; checkedBy: string[] } | { error: string } {
  if (!warehouseAvailable(bank)) return { error: 'No data access for this bank.' };
  const ctx = scopeContext(scope);
  const conds = (list: SignalCondition[]) => list.map((c) => conditionSql(signals, c, ctx)).filter((x): x is string => !!x);
  const req = conds(i.requires);
  const all = [...req, ...conds(i.eligibility)];
  const inner = groupSql.trim().replace(/;+\s*$/, '');
  const count = (filters: string[]) =>
    Number(runWarehouseQuery(bank, `SELECT COUNT(DISTINCT g.customer_id) AS n FROM (${inner}) g${filters.length ? ` WHERE ${filters.map((f) => `g.customer_id IN (${f})`).join(' AND ')}` : ''}`).rows[0]?.n ?? 0);
  try {
    return { size: count([]), meetRequires: count(req), qualify: count(all), checkedBy: [...i.requires, ...i.eligibility].map((c) => signalConditionText(signals, c)) };
  } catch (e) {
    return { error: `Could not count: ${(e as Error).message}` };
  }
}

/** The menu as the agent sees it. */
export function incentiveForAgent(i: Incentive, signals: Signal[]) {
  return {
    id: i.id,
    tab: kindOfIncentive(i) === 'cvp' ? 'Benefit' : 'Offer',
    label: i.label,
    size: i.size,
    mechanic: i.mechanic,
    trigger: i.trigger,
    fitsGoals: i.fitsGoals,
    costToBank: i.cost,
    costType: i.costType,
    maxCostPerCustomer: i.maxCostPerCustomer,
    requires: i.requires.map((c) => signalConditionText(signals, c)),
    meantFor: i.eligibility.map((c) => signalConditionText(signals, c)),
    checkedByTheEngineOnly: i.unmatchedCriteria,
    validFrom: i.validFrom,
    validTo: i.validTo,
    startsOn: startsOnText(i),
    ...(i.startsOn === 'opt_in' ? { optIn: 'The customer must opt in: the message giving it needs an "Opt in" call to action, and only those who opt in can earn it.' } : {}),
    terms: i.terms,
    offerLine: i.offerLine,
    offerLineLength: i.offerLine.length,
  };
}
