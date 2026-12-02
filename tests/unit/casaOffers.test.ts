// Smart Engage is bank-wide (Nimit, 2026-12-02). Stages 2 and 3: flows and campaigns for savings accounts and debit
// cards (intents, goals, the designer's guidance), and their offers and benefits (triggers, cost types, matching an
// offer to an item's product types, the starting menu, and the offer agent's Balance Builder and event offers).
import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAMPAIGN_INTENTS } from '../../server/agent/types';
import { INTENT_LABEL, INTENT_LINE, productLineBlock } from '../../server/agent/intent';
import { EVENT_CATEGORIES } from '../../src/data/sharedConstants';
import { checkIncentive, coversScope, fitsLines, incentivesFor, lineOfIncentive, type Incentive } from '../../server/incentives';
import { signalsFor } from '../../server/signals';
import { logosFor, lineOf } from '../../server/logos';
import { resolveTenant } from '../../server/tenants';
import { specToIncentive } from '../../server/offerAgent/index';
// @ts-expect-error untyped JS module
import { validateSpec, mergeSpec, emptySpec } from '../../server/offerAgent/offerSpec.js';

const YES = resolveTenant('TEN-YES')!;
const sav = logosFor(YES).filter((l) => lineOf(l) === 'savings');
const deb = logosFor(YES).filter((l) => lineOf(l) === 'debit_card');

beforeEach(() => {
  process.env.INCENTIVES_DIR = mkdtempSync(join(tmpdir(), 'cd-casa-'));
});

describe('flows and campaigns: intents and goals per product type', () => {
  it('savings and debit intents exist, each with its product type and a label', () => {
    for (const k of ['deposits', 'salary', 'reactivate', 'autopay', 'term_deposit', 'debit_activation', 'debit_usage'] as const) {
      expect(CAMPAIGN_INTENTS).toContain(k);
      expect(INTENT_LABEL[k]).toBeTruthy();
    }
    expect(INTENT_LINE.deposits).toBe('savings');
    expect(INTENT_LINE.debit_usage).toBe('debit_card');
    expect(INTENT_LINE.usage).toBe('credit_card');
    expect(INTENT_LINE.adoption).toBeUndefined();
  });

  it('savings and debit outcomes are goal events', () => {
    expect(EVENT_CATEGORIES['Account Events'].events).toEqual(expect.arrayContaining(['Balance Reached', 'Salary Credited', 'Account Reactivated', 'Mandate Set Up', 'FD/RD Opened']));
    expect(EVENT_CATEGORIES['Debit Card Events'].events).toEqual(['Debit Card Activated', 'Debit Card Transaction']);
  });

  it('the designer gets savings or debit guidance for an item of that type, and nothing new for a credit card item', () => {
    const block = (c: object) => productLineBlock({ name: '', buckets: [], ...c } as never);
    expect(block({ scope: { logos: [sav[0].logo_id] } })).toMatch(/Savings accounts in this item[\s\S]*average monthly balance/);
    expect(block({ scope: { logos: [deb[0].logo_id] } })).toMatch(/Debit cards in this item/);
    expect(block({ intent: 'reactivate' })).toMatch(/inoperative account/);
    expect(block({ scope: { logos: ['yes_ace'] } })).toBe('');
    expect(block({ intent: 'usage' })).toBe('');
    expect(block({ scope: { all: true } })).toBe('');
  });
});

describe('offers and benefits for savings and debit', () => {
  const base = { label: 'x', mechanic: 'x', terms: 'x', offerLine: 'x. T&Cs apply.', size: 'small', validFrom: '2026-12-01', validTo: '2027-03-31' } as Partial<Incentive>;
  const sig = signalsFor(YES);

  it('a balance build is checked: a share of the growth, capped, on a deposit trigger; it is a savings offer serving deposit goals', () => {
    const r = checkIncentive({ ...base, id: 'bb', trigger: { action: 'deposit', minAmount: 25000, withinDays: 90 }, costType: 'pctOfBalanceGrowth', cost: { ratePct: 1, capPerCustomer: 500 } }, sig);
    expect(r.problems).toEqual([]);
    expect(r.incentive!.line).toBe('savings');
    expect(r.incentive!.maxCostPerCustomer).toBe(500);
    expect(r.incentive!.fitsGoals).toEqual(['Deposit Made', 'Balance Reached']);
  });

  it('cost types must suit the trigger, and an action must suit the product type', () => {
    const bad = (x: Partial<Incentive>) => checkIncentive({ ...base, id: 'b', ...x }, sig).problems.join(' ');
    expect(bad({ trigger: { action: 'spend', withinDays: 30 }, costType: 'pctOfBalanceGrowth', cost: { ratePct: 1, capPerCustomer: 500 } })).toMatch(/needs a deposit or balance trigger/);
    expect(bad({ trigger: { action: 'salary_credit', withinDays: 30 }, costType: 'cardFee', cost: { feeByCardType: { A: 499 } } })).toMatch(/card fee waiver is for credit cards/);
    expect(bad({ trigger: { action: 'spend', withinDays: 30 }, line: 'savings', costType: 'flat', cost: { perRedemption: 100 } })).toMatch(/is a credit card action/);
    expect(bad({ trigger: { action: 'deposit', withinDays: 30 }, costType: 'rateBonus', cost: { bonusBps: 900, capPerCustomer: 300 } })).toMatch(/at most 500/);
    // debit spend earns a share of spend, like a card
    expect(checkIncentive({ ...base, id: 'debit_cb', trigger: { action: 'debit_spend', withinDays: 30 }, costType: 'pctOfSpend', cost: { ratePct: 5, capPerCustomer: 200 } }, sig).incentive!.line).toBe('debit_card');
  });

  it('an offer goes only to items of its product type; an item for all products takes any; old card offers are unchanged', () => {
    const card = { trigger: { action: 'spend', withinDays: 30 } } as Incentive;
    const savings = { trigger: { action: 'deposit', withinDays: 90 }, line: 'savings' } as Incentive;
    expect(lineOfIncentive(card)).toBe('credit_card');
    expect(fitsLines(card, { logos: ['yes_ace'] })).toBe(true);
    expect(fitsLines(savings, { logos: ['yes_ace'] })).toBe(false);
    expect(fitsLines(card, { logos: [sav[0].logo_id] })).toBe(false);
    expect(fitsLines(savings, { logos: [sav[0].logo_id] })).toBe(true);
    expect(fitsLines(savings, { all: true })).toBe(true);
    expect(coversScope(savings, { logos: ['yes_ace'] })).toBe(false);
    expect(coversScope(card, { logos: ['yes_ace'] })).toBe(true);
  });

  it('the starting menu has savings and debit offers and benefits, once each, beside the card ones', () => {
    const menu = incentivesFor(YES);
    const ids = menu.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(['annual_fee_waiver', 'balance_build_quarter', 'salary_credit_250', 'autopay_cashback_100', 'debit_activation_50', 'debit_lounge']));
    expect(menu.filter((i) => lineOfIncentive(i) === 'savings').length).toBeGreaterThanOrEqual(5);
    expect(menu.find((i) => i.id === 'debit_lounge')!.kind).toBe('cvp');
    // every example passes the same checks ops' own offers do
    for (const i of menu.filter((x) => x.line)) expect(checkIncentive(i, signalsFor(YES)).problems, i.id).toEqual([]);
  });
});

describe('the offer agent: savings and debit programs', () => {
  const spec = (p: object) => mergeSpec(emptySpec(), { name: 'x', description: 'y', issuer: 'Yes Bank', startAt: '2027-01-01T00:00', endAt: '2027-04-01T00:00', fundingAccount: 'F', outcomeType: 'CASHBACK', ...p });
  const post = { mode: 'SCHEDULED', daysAfter: 0, trigger: 'SUBSCRIPTION_END', narration: 'n', reversalNarration: 'r' };
  const bb = { offerType: 'BALANCE_BUILDER', programType: 'SAVINGS_ACCOUNT', programs: sav.map((l) => l.name), balance: { measure: 'AMB', basis: 'GROWTH', threshold: 50000, period: 'QUARTER', cycles: 1 }, calculation: { type: 'LOWER_OF_PCT_OR_X', percent: 1, maxPoints: 500 }, posting: post };

  it('a Balance Builder is complete for savings accounts, and refused for credit cards', () => {
    expect(validateSpec(spec(bb)).errors).toEqual([]);
    expect(validateSpec(spec({ ...bb, programType: 'CREDIT_CARD' })).errors.join(' ')).toMatch(/isn't for credit card programs/);
    expect(validateSpec(spec({ ...bb, endAt: '2027-05-01T00:00' })).errors.join(' ')).toMatch(/set endAt to 2027-04-01T00:00/);
    expect(validateSpec(spec({ ...bb, balance: { ...bb.balance, basis: 'LEVEL' } })).errors.join(' ')).toMatch(/must be FLAT/);
  });

  it('an event offer: activation is a debit card event, salary a savings one', () => {
    const ev = (type: string, programType: string) => spec({ offerType: 'EVENT_BASED', programType, programs: ['p'], event: { type }, calculation: { type: 'FLAT', points: 50 }, posting: { ...post, trigger: 'TRANSACTION' } });
    expect(validateSpec(ev('DEBIT_ACTIVATION', 'DEBIT_CARD')).errors).toEqual([]);
    expect(validateSpec(ev('DEBIT_ACTIVATION', 'SAVINGS_ACCOUNT')).errors.join(' ')).toMatch(/debit card event/);
    expect(validateSpec(ev('FIRST_FUNDING', 'SAVINGS_ACCOUNT')).missing).toContain('event.minAmount');
  });

  it('the card checks still hold, and a debit card has no bill', () => {
    const tx = { offerType: 'TRANSACTION', programType: 'DEBIT_CARD', programs: ['p'], calculation: { type: 'PERCENTAGE', percent: 5 }, posting: { ...post, trigger: 'BILLING', expiryDays: 0 } };
    expect(validateSpec(spec(tx)).errors.join(' ')).toMatch(/Only a credit card has a bill/);
  });

  it('a saved Balance Builder becomes a savings offer costed on balance growth, for the savings accounts named', () => {
    const i = specToIncentive({ id: 'o1', spec: spec(bb), details: { customerLine: 'Grow your balance. T&Cs apply.', terms: 't' } } as never, YES, 'oc-abc1234');
    expect(i.line).toBe('savings');
    expect(i.trigger).toMatchObject({ action: 'deposit', minAmount: 50000, withinDays: 91 });
    expect(i.costType).toBe('pctOfBalanceGrowth');
    expect(i.cost).toEqual({ ratePct: 1, capPerCustomer: 500 });
    expect(i.scope).toEqual({ logos: sav.map((l) => l.logo_id) });
    expect(checkIncentive(i, signalsFor(YES)).problems).toEqual([]);
  });

  it('a debit card spend offer is earned by debit spend', () => {
    const tx = spec({ offerType: 'TRANSACTION', programType: 'DEBIT_CARD', programs: [deb[0].name], calculation: { type: 'PERCENTAGE', percent: 5 }, usageLimits: [{ period: 'MONTH', maxAmount: 200 }], posting: { ...post, trigger: 'TRANSACTION' } });
    const i = specToIncentive({ id: 'o1', spec: tx, details: { customerLine: 'x. T&Cs apply.', terms: 't' } } as never, YES, 'oc-abc1234');
    expect(i.line).toBe('debit_card');
    expect(i.trigger!.action).toBe('debit_spend');
    expect(i.scope).toEqual({ logos: [deb[0].logo_id] });
  });

  it('a benefit shown but not paid out (a lounge visit) is described by its customer line, not as cashback', () => {
    const ms = spec({ offerType: 'MILESTONE', programType: 'DEBIT_CARD', programs: [deb[0].name], milestone: { measure: 'SPEND', threshold: 10000, period: 'QUARTER', cycles: 1 }, calculation: { type: 'FLAT', points: 1200 }, posting: { enabled: false } });
    const i = specToIncentive({ id: 'o1', spec: ms, details: { customerLine: 'Spend ₹10,000 a quarter and get a free lounge visit. T&Cs apply.', terms: 't' } } as never, YES, 'oc-abc1234', 'cvp');
    expect(i.mechanic).toBe('Spend ₹10,000 a quarter and get a free lounge visit.');
    expect(i.trigger!.action).toBe('debit_spend');
  });
});
