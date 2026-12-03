// A cross-sell product's eligibility: English in, a checked query out (2026-12-03). No model calls here.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentCheck, textHash } from '../../server/productEligibility';
import { eligibleShare } from '../../server/products';
import { buildFromBlueprint, type BpStep } from '../../server/blueprint';
import { planToBlueprint } from '../../server/agent/compile';
import type { CampaignObject } from '../../server/agent/types';

describe('the stored check follows the English', () => {
  it('is current only for the text it was made from (spacing and case aside)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cd-elig-'));
    writeFileSync(join(dir, 'TEN-X-eligibility.json'), JSON.stringify({ fd: { textHash: textHash('Over ₹1 lakh idle.  No FD.'), at: '', sql: 'SELECT customer_id FROM customers', count: 5, total: 10 } }));
    expect(currentCheck(dir, 'TEN-X', 'fd', 'over ₹1 lakh idle. no fd.')?.count).toBe(5);
    // The English changed: the old query no longer counts, until it is generated again.
    expect(currentCheck(dir, 'TEN-X', 'fd', 'Over ₹2 lakh idle. No FD.')).toBeNull();
  });
  it('fails closed: no query, no one counted as eligible', () => {
    expect(eligibleShare('yesbank', 'SELECT customer_id FROM customers', null)).toEqual(expect.objectContaining({ error: expect.any(String) }));
  });
});

describe('a bucket can target the customers eligible for a product', () => {
  const send = { kind: 'send', name: 'Nudge', stage: 'first-touch', describe: 'Nudge', rationale: 'r', objective: ['activation'], channelPreference: ['SMS'] };
  const journey = [send, { kind: 'wait', durationHours: 72 }, { kind: 'goalCheck' }, { kind: 'exit', reason: 'End', outcome: 'no_response' }] as unknown as BpStep[];
  const campaign = (rule: unknown[]): CampaignObject =>
    ({ name: 'A', goal: { eventCategory: 'Product Events', eventType: 'Product Signed Up' }, entry: { kind: 'audience', entity: 'Card' }, membership: { type: 'locked' }, everyoneElse: { approach: 'none' }, buckets: [{ id: 'b1', name: 'FD prospects', priority: 1, rule, journey }] }) as unknown as CampaignObject;
  const build = (rule: unknown[]) => buildFromBlueprint(planToBlueprint(campaign(rule)).blueprint!, { availableChannels: ['SMS'], templateLibraryAccess: 'unavailable', signals: [], products: ['fixed_deposit'] });

  it('a Product block naming a live product builds and is kept on the rule', () => {
    const r = build([{ entity: 'Product', product: 'fixed_deposit' }]);
    expect(JSON.stringify(r.issues ?? [])).not.toMatch(/product/i);
    const g = r.graph as { nodes: Record<string, { _config?: { audienceGroups?: { entity: string; product?: string }[] } }> };
    expect(Object.values(g.nodes).some((n) => n._config?.audienceGroups?.some((x) => x.entity === 'Product' && x.product === 'fixed_deposit'))).toBe(true);
  });
  it('an unknown product is refused, by name', () => {
    expect((build([{ entity: 'Product', product: 'gold_card' }]).issues ?? []).map((i) => i.problem).join(' ')).toMatch(/"gold_card" is not a live product/);
  });
});
