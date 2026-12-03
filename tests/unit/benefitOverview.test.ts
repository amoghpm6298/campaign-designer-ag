// A benefit's Overview (2026-12-03): Spend impact → Engagement → Cost & payouts → Split by product.
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { benefitShape, postingDate, purchasesSql, refundOf, takesBack } from '../../server/benefitData';
import { benefitOverview } from '../../server/benefitOverview';
import { incentivesFor, type Incentive } from '../../server/incentives';
import { resolveTenant } from '../../server/tenants';
import { resultsPath } from '../../server/results/simulate';
import { runWithResults, warehousePath } from '../../server/warehouse';

const hasYes = existsSync(warehousePath('yesbank'));

describe('what a benefit is earned on', () => {
  it('reads its type from the offer agent spec, else its cost type', () => {
    expect(benefitShape({ costType: 'pctOfSpend', trigger: { action: 'spend', withinDays: 30 } } as never)).toBe('transaction');
    expect(benefitShape({ costType: 'cardFee', trigger: { action: 'spend', minAmount: 50000, withinDays: 90 } } as never)).toBe('threshold');
    expect(benefitShape({ costType: 'flat', trigger: { action: 'debit_spend', minAmount: 10000, withinDays: 90 } } as never)).toBe('milestone');
    expect(benefitShape({ costType: 'pctOfSpend', trigger: { action: 'spend' }, spec: { offerType: 'MILESTONE' } } as never)).toBe('milestone');
    expect(benefitShape({ costType: 'pctOfBalanceGrowth', trigger: { action: 'balance_maintained' } } as never)).toBe('balance');
  });
  it('a debit benefit reads debit card purchases, a card benefit card transactions', () => {
    expect(purchasesSql({ trigger: { action: 'debit_spend' } } as never, null, '2026-01-01', '2026-01-31')).toMatch(/account_txns/);
    const card = purchasesSql({ trigger: { action: 'spend' } } as never, 'dining', '2026-01-01', '2026-01-31');
    expect(card).toMatch(/FROM transactions/);
    expect(card).toMatch(/x\.cat = 'dining'/);
  });
  it('posts on its rule: next statement by default, after N days, at once, or never when display-only', () => {
    expect(postingDate({}, '2026-03-14')).toBe('2026-04-05');
    expect(postingDate({ spec: { posting: { trigger: 'TRANSACTION', daysAfter: 3 } } }, '2026-03-14')).toBe('2026-03-17');
    expect(postingDate({ spec: { posting: { mode: 'IMMEDIATELY' } } }, '2026-03-14')).toBe('2026-03-14');
    expect(postingDate({ spec: { posting: { enabled: false } } }, '2026-03-14')).toBeNull();
    expect(takesBack({ spec: { allowReversal: false } })).toBe(false);
    expect(takesBack({})).toBe(true);
  });
  it('refunds are seeded and never after the data ends', () => {
    let n = 0;
    for (let k = 0; k < 4000; k++) {
      const r = refundOf(`T${k}`, '2026-04-20', 1000, 'online_shopping', '2026-05-05');
      expect(refundOf(`T${k}`, '2026-04-20', 1000, 'online_shopping', '2026-05-05')).toEqual(r);
      if (r) {
        n++;
        expect(r.day <= '2026-05-05').toBe(true);
      }
    }
    expect(n / 4000).toBeGreaterThan(0.02);
    expect(n / 4000).toBeLessThan(0.08);
  });
});

describe.runIf(hasYes)('the numbers reconcile on the demo data', () => {
  const tenant = resolveTenant('TEN-YES')!;
  const live = () => incentivesFor(tenant).filter((i: Incentive) => i.kind === 'cvp' && i.status === 'live');
  it('every live benefit: participating ≤ eligible, bands add up, and earned = pending + posted + clawed back', () => {
    // Reads the results file as it is (never rebuilds it: analyst.test.ts checks a build isn't repeated, in parallel).
    const file = resultsPath('TEN-YES');
    if (!existsSync(file)) return;
    for (const i of live()) {
      const b = benefitOverview(tenant, i, file);
      if (!b) continue;
      expect(b.engagement.started).toBeLessThanOrEqual(b.engagement.eligible);
      for (const m of b.engagement.months) expect(Object.values(m.values).reduce((s, x) => s + x, 0)).toBeLessThanOrEqual(b.engagement.eligible);
      if (b.shape === 'milestone' || b.shape === 'threshold') for (const m of b.engagement.months) expect(Object.values(m.values).reduce((s, x) => s + x, 0)).toBe(b.engagement.eligible);
      const last = b.payouts.series[b.payouts.series.length - 1];
      expect(last.pending).toBe(b.payouts.pending);
      expect(last.clawback).toBe(b.payouts.clawback);
      for (const r of b.payouts.series) expect(r.pending).toBeGreaterThanOrEqual(0);
      // Everything earned in the window is pending, posted or clawed back (to within rounding).
      const earned = Number(runWithResults('yesbank', `SELECT COALESCE(SUM(cost), 0) AS c FROM benefit_payouts WHERE benefit_id = '${i.id}'`, file).rows[0].c);
      if (!b.payouts.postingOff) expect(Math.abs(earned - (b.payouts.pending + b.payouts.posted + b.payouts.clawback))).toBeLessThan(5);
    }
  }, 120_000);
});
