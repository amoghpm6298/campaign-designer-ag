// What an item opens on (Nimit, 2026-12-02): a submitted journey or campaign, offer or benefit opens on its Overview
// (funnel split by group, against control, trends), fixed code from the results tables. A draft shows only its setup:
// no stats.
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { itemOverview } from '../../server/itemOverview';
import { incentiveOverview } from '../../server/incentiveOverview';
import { warehouseAvailable } from '../../server/warehouse';
import { listCampaigns, loadSubmission } from '../../server/campaignFiles';
import { incentivesFor } from '../../server/incentives';
import { resolveTenant } from '../../server/tenants';

const hasData = warehouseAvailable('yesbank');
const live = hasData ? listCampaigns('TEN-YES').find((c) => loadSubmission(c.sessionId) && c.state !== 'scheduled') : undefined;
const draft = listCampaigns('TEN-YES').find((c) => c.state === 'draft' && c.buckets > 0);

describe('the Overview of a journey or campaign', () => {
  it.skipIf(!draft)('a draft has no stats: nothing is read from the results', () => {
    const o = itemOverview(draft!.sessionId, 'TEN-YES');
    expect(o.mode).toBe('none');
    expect(o.funnel).toEqual([]);
  });

  it.skipIf(!live)('a live item: the funnel narrows top to bottom, each stage the sum of its groups, the control group apart', () => {
    const o = itemOverview(live!.sessionId, 'TEN-YES');
    expect(o.mode).toBe('actual');
    expect(o.funnel.map((s) => s.name)).toEqual(['Joined', 'Reached', 'Opened', 'Clicked', 'Converted']);
    for (const s of o.funnel) expect(s.total).toBe(Object.values(s.byBucket).reduce((a, b) => a + b, 0));
    for (let i = 1; i < o.funnel.length; i++) expect(o.funnel[i].total).toBeLessThanOrEqual(o.funnel[i - 1].total);
    // joined counts everyone, the held-back control group included; the funnel follows those messaged
    expect(o.headline.joined).toBe(o.funnel[0].total + o.headline.heldBack);
    expect(o.headline.converted).toBe(o.funnel[o.funnel.length - 1].total);
    if (o.headline.heldBack) expect(o.buckets.some((b) => b.control)).toBe(true);
    expect(o.trends?.length).toBe(2);
  }, 120_000);
});

describe('the Overview of an offer or benefit', () => {
  const tenant = resolveTenant('TEN-YES')!;
  const items = incentivesFor(tenant);
  const draftOffer = items.find((i) => i.status === 'draft');
  const benefit = items.find((i) => i.kind === 'cvp' && i.status === 'live' && i.id === 'annual_fee_waiver');

  it.skipIf(!draftOffer)('a draft has no stats', () => {
    expect(incentiveOverview(draftOffer!.id, 'TEN-YES').mode).toBe('none');
  });

  it.skipIf(!hasData || !benefit || !existsSync('data'))('a benefit: holders then earners, split by card, in whole months only', () => {
    const o = incentiveOverview(benefit!.id, 'TEN-YES');
    expect(o.mode).toBe('actual');
    expect(o.funnel).toHaveLength(2);
    expect(o.funnel[0].name).toBe('Hold the card');
    for (const s of o.funnel) expect(s.total).toBe(Object.values(s.byBucket).reduce((a, b) => a + b, 0));
    // a month cut short by the data's first or last day is never shown (it would read as a fall in cost)
    const last = o.window!.to.slice(0, 7);
    if (Number(o.window!.to.slice(8, 10)) < 28) for (const t of o.trends ?? []) expect(t.rows.map((r) => String(r.week).slice(0, 7))).not.toContain(last);
    expect(o.tiles[0].label).toMatch(/^earned it in [A-Z][a-z]+ \d{4}$/);
  }, 120_000);
});
