// The offer creation agent inside the app (server/offerAgent): its tools work on this bank's world (card logos,
// its reward currency), it saves DRAFTS only, and a person's Approve is the one way an offer goes live. Offers carry
// the cards they are for, and a flow or campaign may only use one that covers all of its cards.
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTenant } from '../../server/tenants';
import { logosFor } from '../../server/logos';
import { approveIncentive, benefitsBlock, coversScope, incentivesFor, kindOfIncentive, offersFor, saveAgentDraft, saveIncentive, setIncentiveStatus, type Incentive } from '../../server/incentives';
import { moduleOn } from '../../server/tenants';
import { specToIncentive } from '../../server/offerAgent/index';
// @ts-expect-error untyped JS module
import { MODULES, SYSTEM, _runToolForTests, readiness } from '../../server/offerAgent/agent.js';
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
const details = { earnsOn: 'dining', customerLine: 'Earn 5X points on dining with your KLICK card. T&Cs apply.', terms: '5 points per ₹100 on dining, up to 1,000 points a month.' };

describe('from the agent\'s configuration to an offer on the page', () => {
  it('works out what the customer gets, what earns it and what it costs, for the cards it names', () => {
    const i = specToIncentive({ id: 'o1', spec: dining, details }, YES, 'oc-abcdef1', 'cvp');
    expect(i.scope).toEqual({ logos: ['yes_klick'] });
    expect(i.kind).toBe('cvp');
    expect(i.status).toBe('draft');
    expect(i.costType).toBe('pctOfSpend');
    expect(i.cost).toEqual({ ratePct: 1.25, capPerCustomer: 750 }); // 5 points per ₹100 at ₹0.25 = 1.25%; 1,000 points a month for 3 months
    expect(i.trigger).toMatchObject({ action: 'spend', category: 'dining' });
    // In plain words, never the list's internal name ("…on KLICK Dining 5X Rewards - MCC" in a live test).
    expect(i.mechanic).toMatch(/5 YES Rewardz points per ₹100 spent on dining/);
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

  it('programs are the bank\'s programs of the offer\'s type (card logos for a credit card offer); an unknown card is refused', async () => {
    const s = newSession('t');
    await _runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'REWARDS' }, s, ctx());
    await expect(_runToolForTests('update_offer_spec', { patch: { programs: ['Platinum Aura'] } }, s, ctx())).rejects.toThrow(/not one of Yes Bank's credit card programs/);
    const r = await _runToolForTests('update_offer_spec', { patch: { programs: ['yes bank klick (rupay)'] } }, s, ctx());
    expect(r.spec.programs).toEqual(['YES BANK KLICK (RuPay)']);
    await expect(_runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'ACCELERATED_REWARDS' }, s, ctx())).rejects.toThrow(/REWARDS or CASHBACK/);
  });

  it('warnings written for the Hyperface dashboard are not passed on: there is no dashboard here', async () => {
    const s = newSession('t');
    await _runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'REWARDS' }, s, ctx());
    await _runToolForTests('update_offer_spec', { patch: { ...dining, posting: { ...dining.posting, mode: 'IMMEDIATELY' } } }, s, ctx());
    expect(readiness(s.offers[0]).warnings.join(' ')).not.toMatch(/dashboard|verified/i);
    // A weekly milestone: the alignment rule stays, its dashboard reason and the "not yet verified live" warning go.
    await _runToolForTests('start_offer', { offerType: 'MILESTONE', outcomeType: 'CASHBACK', changeActiveOffer: true }, s, ctx());
    await _runToolForTests('update_offer_spec', { patch: { startAt: '2026-12-15T00:00', endAt: '2027-01-31T23:59', milestone: { measure: 'SPEND', comparator: 'GTE', threshold: 2000, period: 'WEEK', cycles: 7 }, calculation: { type: 'FLAT', points: 200 }, fundingAccount: 'YES BANK Cashback Pool', usageLimits: [], posting: { enabled: true, mode: 'SCHEDULED', daysAfter: 0, trigger: 'SUBSCRIPTION_END', narration: 'x', reversalNarration: 'y' } } }, s, ctx());
    const r = readiness(s.offers[0]);
    expect([...r.errors, ...r.warnings].join(' ')).not.toMatch(/dashboard|verified/i);
  });

  it('save_draft only works once the offer and its page details are complete', async () => {
    const s = newSession('t');
    const saved: unknown[] = [];
    await _runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'REWARDS' }, s, ctx(saved));
    await _runToolForTests('update_offer_spec', { patch: dining }, s, ctx(saved));
    await expect(_runToolForTests('save_draft', {}, s, ctx(saved))).rejects.toThrow(/line the customer reads.*full terms.*what it earns on/);
    await _runToolForTests('set_offer_details', { customerLine: details.customerLine, terms: details.terms, earnsOn: 'dining' }, s, ctx(saved));
    expect(readiness(s.offers[0]).ok).toBe(true);
    const r = await _runToolForTests('save_draft', {}, s, ctx(saved));
    expect(r.saved).toEqual({ id: 'klick_dining_5x_ab12', name: 'KLICK Dining 5X', status: 'draft' });
    expect(saved).toHaveLength(1);
  });

  it('the agent is told it can never make anything live, and gets the brief of the tab it was opened from', () => {
    expect(SYSTEM).toMatch(/You can't make anything live, pause or delete anything/);
    // bank-wide since 2026-12-02: products (credit cards, debit cards, savings accounts) first, one type per offer
    expect(SYSTEM).toMatch(/PRODUCTS FIRST/);
    expect(SYSTEM).toMatch(/^\{\{MODULE\}\}/);
    // A live test saved without asking; another called calendar weeks "rolling".
    expect(SYSTEM).toMatch(/ask "Save it as a draft\?"\. Call save_draft only after the manager says yes/);
    // A window from when the customer gets the offer is now real (startsOn OPT_IN / GIVEN); calendar cycles are never "rolling".
    expect(SYSTEM).toMatch(/startsOn OPT_IN or GIVEN with windowDays[\s\S]*never call them "rolling"/);
    expect(MODULES.cvp).toMatch(/BENEFIT: a standing feature of the product[\s\S]*EVERY holder[\s\S]*Don't ask for an end date: set it 10 years from the start[\s\S]*belongs on the Offers tab/);
    expect(MODULES.offer).toMatch(/OFFER: a targeted or time-bound reward[\s\S]*Each customer gets their own window[\s\S]*belongs on the Benefits \/ CVP tab/);
  });
});

describe('Benefits / CVP and Offers: two tabs, two modules', () => {
  const benefit = () => specToIncentive({ id: 'o1', spec: dining, details }, YES, 'oc-abcdef1', 'cvp');
  it('each item belongs to one tab; the fee waiver on spend is a benefit', () => {
    expect(benefit().kind).toBe('cvp');
    expect(specToIncentive({ id: 'o1', spec: dining, details }, YES, 'oc-abcdef1').kind).toBe('offer');
    expect(incentivesFor(YES).find((i) => i.id === 'annual_fee_waiver')?.kind).toBe('cvp');
    expect(kindOfIncentive({})).toBe('offer');
  });

  // Nimit, 2026-12-02: a flow or campaign can attach anything live, benefit or offer, and both are costed the same.
  it('flows and campaigns attach benefits and offers alike; benefits are also listed for them to mention', () => {
    const d = saveAgentDraft(YES, benefit(), 'agent').incentive!;
    approveIncentive(YES, d.id, 'm');
    expect(offersFor(YES).some((i) => i.id === d.id)).toBe(true);
    expect(offersFor(YES).some((i) => i.id === 'annual_fee_waiver')).toBe(true);
    expect(offersFor(YES).some((i) => kindOfIncentive(i) === 'offer')).toBe(true);
    const block = benefitsBlock({ scope: { logos: ['yes_klick'] } }, YES, '2026-12-01');
    expect(block).toMatch(/Benefits these cardholders already have \(mention them when they help, or attach one like an offer\)/);
    expect(block).toMatch(/KLICK Dining 5X: "Earn 5X points on dining/);
    expect(benefitsBlock({ scope: { logos: ['yes_ace'] } }, YES, '2026-12-01')).not.toMatch(/KLICK Dining/); // a KLICK benefit is not an ACE holder's
  });

  it('a bank without a module has no such tab, and nothing of that kind can be saved or approved', () => {
    const noOffers = { ...YES, modules: { offers: false } };
    expect(moduleOn(noOffers, 'offers')).toBe(false);
    expect(moduleOn(noOffers, 'benefits')).toBe(true);
    expect(offersFor(noOffers).every((i) => kindOfIncentive(i) === 'cvp')).toBe(true); // benefits only, no offers
    expect(saveAgentDraft(noOffers, specToIncentive({ id: 'o1', spec: dining, details }, YES, 'oc-abcdef1'), 'agent')).toMatchObject({ ok: false, error: 'This bank does not use Offers.' });
    expect(saveAgentDraft(noOffers, benefit(), 'agent').ok).toBe(true);
    const noBenefits = { ...YES, modules: { benefits: false } };
    expect(saveAgentDraft(noBenefits, benefit(), 'agent')).toMatchObject({ ok: false, error: 'This bank does not use Benefits / CVP.' });
  });
});

// Offers start per customer: when they opt in, or when a flow or campaign gives it. Joining closes one window before
// the end date, so everyone who joins gets the full window. Benefits are always on (fixed dates, no opt-in).
describe('per-customer windows: opt-in and given offers', () => {
  const winBack = {
    ...dining,
    name: 'KLICK Win-back',
    startAt: '2026-12-14T00:00',
    endAt: '2027-02-01T00:00',
    startsOn: 'OPT_IN',
    windowDays: 7,
    usageLimits: [],
    outcomeType: 'CASHBACK',
    rewardCurrency: '',
    fundingAccount: 'YES BANK Cashback Pool',
    offerType: 'MILESTONE',
    transactionEligibility: { processingDate: 'TRANSACTION_DATE', groups: [] },
    milestone: { measure: 'SPEND', comparator: 'GTE', threshold: 2000, period: 'CUSTOMER_WINDOW', cycles: 1 },
    calculation: { type: 'FLAT', points: 200 },
    posting: { enabled: true, mode: 'SCHEDULED', daysAfter: 0, trigger: 'SUBSCRIPTION_END', narration: 'Win-back', reversalNarration: 'Win-back reversed' },
  };
  const line = { customerLine: 'Opt in and get ₹200 cashback when you spend ₹2,000 within 7 days. T&Cs apply.', terms: '₹200 once, on ₹2,000 spend within 7 days of opting in.' };

  it('a milestone over the customer\'s own window is valid, and opt-ins close 7 days before the end', () => {
    const r = readiness({ id: 'o1', spec: winBack, details: line });
    expect(r.errors).toEqual([]);
    const i = specToIncentive({ id: 'o1', spec: winBack, details: line }, YES, 'oc-abcdef1', 'offer');
    expect(i.startsOn).toBe('opt_in');
    expect(i.joinBy).toBe('2027-01-25');
    expect(i.trigger).toMatchObject({ minAmount: 2000, withinDays: 7 });
    expect(i.mechanic).toMatch(/within 7 days of opting in/);
  });

  it('a calendar period on a per-customer offer, a window longer than the offer, or a window on fixed dates is refused', () => {
    const errs = (spec: object) => readiness({ id: 'o1', spec, details: line }).errors.join(' | ');
    expect(errs({ ...winBack, milestone: { ...winBack.milestone, period: 'WEEK' } })).toMatch(/set milestone.period to CUSTOMER_WINDOW/);
    expect(errs({ ...winBack, endAt: '2026-12-18T00:00' })).toMatch(/nobody could join/);
    expect(errs({ ...dining, windowDays: 7 })).toMatch(/windowDays only applies when startsOn is OPT_IN or GIVEN/);
    expect(readiness({ id: 'o1', spec: { ...winBack, windowDays: null }, details: line }).missing).toContain('windowDays');
  });

  it('a transaction offer given by a flow earns over each customer\'s window, not the offer\'s dates', () => {
    const spec = { ...dining, startsOn: 'GIVEN', windowDays: 14 };
    const i = specToIncentive({ id: 'o1', spec, details }, YES, 'oc-abcdef1', 'offer');
    expect(i.startsOn).toBe('given');
    expect(i.trigger.withinDays).toBe(14);
    expect(i.mechanic).toMatch(/for 14 days of getting the offer/);
  });

  it('a benefit can\'t be opt-in or per customer', async () => {
    expect(() => specToIncentive({ id: 'o1', spec: { ...dining, startsOn: 'OPT_IN', windowDays: 7 }, details }, YES, 'oc-abcdef1', 'cvp')).toThrow(/always on for every holder/);
    const s = { ...newSession('t'), kind: 'cvp' };
    const ctx = { bankName: 'Yes Bank', logos, setup: { rewardCurrencies: [], fundingAccounts: [] }, existing: () => [], cardsText: () => 'All cards', saveDraft: () => ({}) };
    await _runToolForTests('start_offer', { offerType: 'TRANSACTION', outcomeType: 'REWARDS' }, s, ctx);
    await expect(_runToolForTests('update_offer_spec', { patch: { startsOn: 'OPT_IN', windowDays: 7 } }, s, ctx)).rejects.toThrow(/belongs on the Offers tab/);
  });

  it('a flow can give it only until joinBy, and an opt-in offer needs an opt-in call to action', async () => {
    const { validFor, startsOnText } = await import('../../server/incentives');
    const inc = { status: 'live', validFrom: '2026-12-14', validTo: '2027-02-01', joinBy: '2027-01-25', startsOn: 'opt_in', trigger: { action: 'spend', withinDays: 7 } } as unknown as Incentive;
    expect(validFor(inc, { startDate: '2026-12-20', endDate: '2027-01-25' }, '2026-12-01')).toBe(true);
    expect(validFor(inc, { startDate: '2026-12-20', endDate: '2027-01-30' }, '2026-12-01')).toBe(false);
    expect(startsOnText(inc)).toMatch(/Opt-in: each customer gets 7 days from when they opt in. Opt-ins close on 2027-01-25/);
    expect(MODULES.offer).toMatch(/startsOn OPT_IN[\s\S]*close windowDays before the end date/);
    expect(SYSTEM).not.toMatch(/There is no window that starts when a customer receives the offer/);
  });
});
