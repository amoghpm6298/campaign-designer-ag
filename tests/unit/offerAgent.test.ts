// The offer creation agent inside the app (server/offerAgent): its tools work on this bank's world (card logos,
// its reward currency), it saves DRAFTS only, and a person's Approve is the one way an offer goes live. Offers carry
// the cards they are for, and a flow or campaign may only use one that covers all of its cards.
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTenant } from '../../server/tenants';
import { logosFor } from '../../server/logos';
import { approveIncentive, coversScope, incentivesFor, saveAgentDraft, saveIncentive, setIncentiveStatus, type Incentive } from '../../server/incentives';
import { specToIncentive } from '../../server/offerAgent/index';
// @ts-expect-error untyped JS module
import { SYSTEM, _runToolForTests, readiness } from '../../server/offerAgent/agent.js';
// @ts-expect-error untyped JS module
import { newSession } from '../../server/offerAgent/session.js';

const YES = resolveTenant('TEN-YES')!;
const logos = logosFor(YES);
const names = (ids: string[]) => ids.map((id) => logos.find((l) => l.logo_id === id)!.name);

beforeEach(() => {
  process.env.INCENTIVES_DIR = mkdtempSync(join(tmpdir(), 'cd-oa-'));
  process.env.CAMPAIGN_DIR = mkdtempSync(join(tmpdir(), 'cd-oa-c-'));
});

const dining = {
  offerType: 'TRANSACTION',
  name: 'KLICK Dining 5X',
  description: '5X points on dining for KLICK',
  startAt: '2026-12-01T00:00',
  endAt: '2027-02-28T23:59',
  eligibilityLevel: 'ACCOUNT',
  issuer: 'Yes Bank',
  programType: 'CREDIT_CARD',
  programs: names(['yes_klick']),
  outcomeType: 'REWARDS',
  transactionEligibility: { processingDate: 'TRANSACTION_DATE', groups: [[{ attribute: 'MCC', operator: 'IN', list: 'Dining', listItems: ['5812', '5814'] }]] },
  calculation: { type: 'FLAT_MULTIPLIER', points: 5, perAmount: 100 },
  rewardCurrency: 'YES Rewardz points',
  usageLimits: [{ period: 'MONTH', maxPoints: 1000 }],
  posting: { enabled: true, mode: 'SCHEDULED', daysAfter: 0, trigger: 'BILLING', expiryDays: 1095, narration: 'Dining 5X', reversalNarration: 'Dining 5X reversed' },
};
const details = { label: 'cvp' as const, customerLine: 'Earn 5X points on dining with your KLICK card. T&Cs apply.', terms: '5 points per ₹100 on dining, up to 1,000 points a month.' };

describe('from the agent\'s configuration to an offer on the page', () => {
  it('works out what the customer gets, what earns it and what it costs, for the cards it names', () => {
    const i = specToIncentive({ id: 'o1', spec: dining, details }, YES, 'oc-abcdef1');
    expect(i.scope).toEqual({ logos: ['yes_klick'] });
    expect(i.kind).toBe('cvp');
    expect(i.status).toBe('draft');
    expect(i.costType).toBe('pctOfSpend');
    expect(i.cost).toEqual({ ratePct: 1.25, capPerCustomer: 750 }); // 5 points per ₹100 at ₹0.25 = 1.25%; 1,000 points a month for 3 months
    expect(i.trigger).toMatchObject({ action: 'spend', category: 'Dining' });
    expect(i.mechanic).toMatch(/5 YES Rewardz points per ₹100 spent on Dining/);
    expect(i.spec).toEqual(dining);
  });

  it('a milestone pays a fixed amount once it is reached; every card logo means all cards', () => {
    const ms = { ...dining, offerType: 'MILESTONE', outcomeType: 'CASHBACK', programs: logos.map((l) => l.name), milestone: { measure: 'SPEND', comparator: 'GTE', threshold: 20000, period: 'CALENDAR_MONTH', cycles: 3 }, calculation: { type: 'FLAT', points: 500 }, usageLimits: [], rewardCurrency: '', fundingAccount: 'YES BANK Cashback Pool' };
    const i = specToIncentive({ id: 'o1', spec: ms, details }, YES, 'oc-abcdef1');
    expect(i.scope).toEqual({ all: true });
    expect(i).toMatchObject({ costType: 'flat', cost: { perRedemption: 500 }, trigger: { minAmount: 20000, withinDays: 30 } });
  });

  it('refuses an offer whose cost per customer has no limit, saying how to fix it', () => {
    expect(() => specToIncentive({ id: 'o1', spec: { ...dining, usageLimits: [] }, details }, YES, 'oc-abcdef1')).toThrow(/no usage cap.*maxCostPerCustomer/);
    expect(specToIncentive({ id: 'o1', spec: { ...dining, usageLimits: [] }, details: { ...details, maxCostPerCustomer: 400 } }, YES, 'oc-abcdef1').cost).toMatchObject({ capPerCustomer: 400 });
  });
});

describe('only a person makes an offer live', () => {
  const draft = () => saveAgentDraft(YES, specToIncentive({ id: 'o1', spec: dining, details }, YES, 'oc-abcdef1'), 'agent');

  it('the agent saves a draft, and nothing it saves is live', () => {
    const r = draft();
    expect(r.ok).toBe(true);
    expect(r.incentive).toMatchObject({ status: 'draft', madeBy: 'agent' });
    expect(saveAgentDraft(YES, { ...r.incentive!, status: 'live' }, 'agent').incentive?.status).toBe('draft');
  });

  it('a save or a status change cannot turn a draft live; Approve can', () => {
    const d = draft().incentive!;
    expect(saveIncentive(YES, { ...d, status: 'live' }).ok).toBe(false);
    expect(setIncentiveStatus(YES, d.id, 'live').ok).toBe(false);
    expect(approveIncentive(YES, d.id, 'Campaign manager')).toEqual({ ok: true, id: d.id });
    expect(incentivesFor(YES).find((i) => i.id === d.id)).toMatchObject({ status: 'live', approvedBy: 'Campaign manager' });
    expect(saveAgentDraft(YES, d, 'agent').ok).toBe(false); // once live, the agent can't touch it
  });

  it('a change to a live offer waits as a draft; approving it updates the live offer under the same id', () => {
    const live = draft().incentive!;
    approveIncentive(YES, live.id, 'm');
    const change = saveAgentDraft(YES, { ...specToIncentive({ id: 'o2', spec: { ...dining, calculation: { type: 'FLAT_MULTIPLIER', points: 10, perAmount: 100 } }, details, replaces: live.id }, YES, 'oc-abcdef1') }, 'agent').incentive!;
    expect(incentivesFor(YES).find((i) => i.id === live.id)?.cost).toMatchObject({ ratePct: 1.25 }); // still running as it was
    expect(approveIncentive(YES, change.id, 'm')).toEqual({ ok: true, id: live.id });
    const menu = incentivesFor(YES);
    expect(menu.find((i) => i.id === live.id)).toMatchObject({ status: 'live', cost: { ratePct: 2.5 } });
    expect(menu.some((i) => i.id === change.id)).toBe(false);
  });
});

describe('which cards an offer is for', () => {
  const ace = { scope: { logos: ['yes_ace'] } } as Incentive;
  it('an offer covers a flow only if it is for all of the flow\'s cards', () => {
    expect(coversScope(ace, { logos: ['yes_ace'] })).toBe(true);
    expect(coversScope(ace, { logos: ['yes_ace', 'yes_elite_plus'] })).toBe(false);
    expect(coversScope(ace, { all: true })).toBe(false);
    expect(coversScope({} as Incentive, { logos: ['yes_klick'] })).toBe(true); // no scope = all cards
  });
});

describe('the agent\'s tools', () => {
  const ctx = (saved: unknown[] = []) => ({
    bankName: 'Yes Bank',
    logos,
    setup: { rewardCurrencies: [{ name: 'YES Rewardz points', valueInRupees: 0.25, defaultExpiryDays: 1095 }], fundingAccounts: [{ name: 'YES BANK Cashback Pool' }] },
    existing: () => [],
    cardsText: () => 'All cards',
    saveDraft: (o: unknown) => (saved.push(o), { id: 'klick_dining_5x_ab12', label: 'KLICK Dining 5X' }),
  });

  it('programs are the bank\'s card logos; an unknown card is refused', async () => {
    const s = newSession('t');
    await _runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'REWARDS' }, s, ctx());
    await expect(_runToolForTests('update_offer_spec', { patch: { programs: ['Platinum Aura'] } }, s, ctx())).rejects.toThrow(/not one of Yes Bank's card logos/);
    const r = await _runToolForTests('update_offer_spec', { patch: { programs: ['yes bank klick (rupay)'] } }, s, ctx());
    expect(r.spec.programs).toEqual(['YES BANK KLICK (RuPay)']);
    await expect(_runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'ACCELERATED_REWARDS' }, s, ctx())).rejects.toThrow(/REWARDS or CASHBACK/);
  });

  it('save_draft only works once the offer and its page details are complete', async () => {
    const s = newSession('t');
    const saved: unknown[] = [];
    await _runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'REWARDS' }, s, ctx(saved));
    await _runToolForTests('update_offer_spec', { patch: dining }, s, ctx(saved));
    await expect(_runToolForTests('save_draft', {}, s, ctx(saved))).rejects.toThrow(/CVP or Offer.*line the customer reads.*full terms/);
    await _runToolForTests('set_offer_details', { label: 'cvp', customerLine: details.customerLine, terms: details.terms }, s, ctx(saved));
    expect(readiness(s.offers[0]).ok).toBe(true);
    const r = await _runToolForTests('save_draft', {}, s, ctx(saved));
    expect(r.saved).toEqual({ id: 'klick_dining_5x_ab12', name: 'KLICK Dining 5X', status: 'draft' });
    expect(saved).toHaveLength(1);
  });

  it('the agent is told it can never make anything live', () => {
    expect(SYSTEM).toMatch(/You can't make anything live, pause or delete offers/);
    expect(SYSTEM).toMatch(/CARDS FIRST/);
  });
});
