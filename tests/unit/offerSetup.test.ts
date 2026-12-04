// The translation layer for offers and benefits (Nimit, 2026-12-03): one view model for the Setup page and the app
// preview, from the offer agent's full spec or from an ops-made offer's flat fields.
import { describe, expect, it } from 'vitest';
import { conditionValue, offerSetup, termPoints, type OfferLike } from '../../src/data/offerSetup';

const base: OfferLike = {
  id: 'x',
  label: 'Dining cashback',
  offerLine: 'Get 5% back on dining, up to ₹200 a month. T&Cs apply.',
  terms: 'Valid on dining spends.',
  mechanic: '5% back on dining, up to ₹200 a month',
  line: 'credit_card',
  validFrom: '2026-12-01',
  validTo: '2027-03-31',
  trigger: { action: 'spend', minAmount: 500, withinDays: 30, category: 'dining' },
  eligibility: [],
  requires: [],
  maxCostPerCustomer: 600,
};
const ctx = { bankName: 'Yes Bank', cards: ['All cards'], costText: '5% of spend, capped at ₹200' };
const step = (s: ReturnType<typeof offerSetup>, key: string) => s.steps.find((x) => x.key === key)!;
const group = (s: ReturnType<typeof offerSetup>, title: string) => step(s, 'setup').groups.find((g) => g.title === title);

describe('offer setup translation', () => {
  // 2026-12-03: display content not written yet stays blank (no stand-in words), and the Setup says so.
  it('an ops-made offer (no spec) still reads as every step, with its unwritten display left blank', () => {
    const s = offerSetup(base, ctx);
    expect(s.steps.map((x) => x.title)).toEqual(['Basic details', 'Set-up offer', 'Display elements', 'Full terms']);
    expect(group(s, 'Transaction eligibility')!.rows[0].value).toEqual({ kind: 'text', text: 'Spend of ₹500 or more on dining, within 30 days' });
    expect(s.display.title).toBe('');
    expect(s.display.about).toEqual([]);
    expect(s.display.defaulted).toEqual(expect.arrayContaining(['title', 'bannerTitle', 'about']));
  });

  it('transaction conditions read as rules with Allowed / Denied, groups as alternatives', () => {
    expect(conditionValue({ attribute: 'MCC', operator: 'IN', list: 'Dining', listItems: ['5812', '5814'] })).toEqual({ kind: 'rule', subject: 'Merchant category (MCC)', verb: 'in', chips: ['Dining', '5812', '5814'], tag: 'allowed' });
    expect(conditionValue({ attribute: 'MID', operator: 'NOT_IN', values: ['AGG1'] })).toMatchObject({ tag: 'denied', chips: ['AGG1'] });
    expect(conditionValue({ attribute: 'TXN_AMOUNT', operator: 'GTE', value: 5000 })).toEqual({ kind: 'rule', subject: 'Transaction value', verb: 'at least', chips: ['₹5,000'] });
    const s = offerSetup({ ...base, spec: { offerType: 'TRANSACTION', outcomeType: 'CASHBACK', calculation: { type: 'PERCENTAGE', percent: 5 }, transactionEligibility: { processingDate: 'POSTING_DATE', groups: [[{ attribute: 'MCC', operator: 'IN', values: ['5812'] }], [{ attribute: 'MID', operator: 'IN', values: ['M1'] }]] } } }, ctx);
    const te = group(s, 'Transaction eligibility')!;
    expect(te.joiner).toBe('or');
    expect(te.rows.map((r) => r.label)).toEqual(['Group 1', 'Group 2', 'Counted on']);
    expect(s.lane).toBe('Transaction offer');
  });

  it('a milestone offer shows its target, slabs, limits and posting, and feeds the preview its progress bar', () => {
    const spec = {
      offerType: 'MILESTONE',
      outcomeType: 'REWARDS',
      rewardCurrency: 'YES Rewardz',
      milestone: { measure: 'SPEND', comparator: 'GTE', threshold: 10000, period: 'QUARTER', cycles: 1 },
      calculation: { type: 'FLAT', points: 500 },
      usageLimits: [{ period: 'MONTH', maxCount: 3, maxAmount: 500 }],
      posting: { enabled: true, mode: 'SCHEDULED', daysAfter: 5, expiryDays: 90, narration: 'Milestone bonus' },
      display: { title: 'Spend ₹10,000, get 500 points', about: ['a', 'b', 'c'], displayColor: '#123456', illustrationUrl: '/api/offer-assets/T/x-banner.png' },
    };
    const s = offerSetup({ ...base, spec }, ctx);
    expect(group(s, 'Milestone')!.rows.find((r) => r.label === 'Threshold')!.value).toEqual({ kind: 'text', text: 'At least ₹10,000' });
    // Capping (2026-12-03): the usage limit, and the bank's caps always stated.
    expect(group(s, 'Capping')!.rows[0].value).toEqual({ kind: 'text', text: 'Up to 3 times and ₹500 a month' });
    expect(group(s, 'Capping')!.rows.at(-1)!.value).toEqual({ kind: 'text', text: "Follows the bank's caps" });
    expect(group(s, 'Posting')!.rows.map((r) => r.label)).toEqual(['Posting', 'Expires', 'Statement line']);
    expect(s.display).toMatchObject({ title: 'Spend ₹10,000, get 500 points', color: '#123456', imageUrl: '/api/offer-assets/T/x-banner.png', milestone: { threshold: 10000, measure: 'SPEND' } });
    expect(s.display.defaulted).not.toContain('title');
  });

  it('slab calculations become a table', () => {
    const s = offerSetup({ ...base, spec: { offerType: 'TRANSACTION', outcomeType: 'CASHBACK', calculation: { type: 'SLAB', slabs: [{ from: 0, to: 4999, percent: 2 }, { from: 5000, percent: 5 }] } } }, ctx);
    const slabs = group(s, 'Offer calculation')!.rows.find((r) => r.label === 'Slabs')!.value;
    expect(slabs).toEqual({ kind: 'slabs', rows: [{ range: '₹0 – ₹4,999', reward: '2%' }, { range: '₹5,000 – and above', reward: '5%' }] });
  });
});

// Terms are always points, one sentence each (Nimit, 2026-12-04), never one paragraph.
describe('termPoints', () => {
  it('splits a paragraph into its sentences, without breaking on "Rs." or "e.g."', () => {
    expect(termPoints('Spend Rs. 500 or more. Counts e.g. dining spends. Cashback does not expire.')).toEqual(['Spend Rs. 500 or more.', 'Counts e.g. dining spends.', 'Cashback does not expire.']);
  });
  it('reads terms written one per line, dropping bullets and numbers', () => {
    expect(termPoints('- First point.\n• Second point.\n3. Third point.')).toEqual(['First point.', 'Second point.', 'Third point.']);
    expect(termPoints('')).toEqual([]);
  });
});
