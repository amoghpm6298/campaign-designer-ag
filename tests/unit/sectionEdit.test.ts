// Per-section Edit on an offer or benefit's Setup (2026-12-04): saved straight onto the item (no approval flow yet),
// after the same checks as any save, with its cost worked out again and the version before kept. No model calls.
import { describe, it, expect } from 'vitest';
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SRC = join(__dirname, '../../data/incentives/TEN-YES.json');

describe.runIf(existsSync(SRC))('section edit', () => {
  const setup = async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inc-'));
    copyFileSync(SRC, join(dir, 'TEN-YES.json'));
    const E = await import('../../server/offerAgent/sectionEdit');
    const I = await import('../../server/incentives');
    const { resolveTenant } = await import('../../server/tenants');
    const t = resolveTenant('TEN-YES')!;
    const menu = () => I.incentivesFor(t, dir);
    return { dir, E, menu };
  };

  it('a milestone threshold change saves onto the live item and rewrites its mechanic; the version before is kept', async () => {
    const { dir, E, menu } = await setup();
    const m = menu().find((i) => i.status === 'live' && (i.spec as { milestone?: unknown })?.milestone)!;
    const th = Number((m.spec as { milestone: { threshold: number } }).milestone.threshold) + 1000;
    const r = E.editIncentiveSection('TEN-YES', m.id, [{ path: 'spec.milestone.threshold', value: th }], 'test', dir);
    expect(r.ok).toBe(true);
    const after = menu().find((i) => i.id === m.id)!;
    expect(after.status).toBe('live');
    expect(after.mechanic).toContain(th.toLocaleString('en-IN'));
    expect(readFileSync(join(dir, 'history', 'TEN-YES', `${m.id}.jsonl`), 'utf8')).toContain('spec.milestone.threshold');
  });

  it('a usage cap change works out the most one customer can cost again', async () => {
    const { dir, E, menu } = await setup();
    const o = menu().find((i) => i.status === 'live' && (i.spec as { usageLimits?: { maxAmount?: number }[] })?.usageLimits?.[0]?.maxAmount && i.costType === 'pctOfSpend')!;
    const lim = (o.spec as { usageLimits: { period: string; maxAmount: number }[] }).usageLimits;
    const r = E.editIncentiveSection('TEN-YES', o.id, [{ path: 'spec.usageLimits', value: [{ ...lim[0], maxAmount: lim[0].maxAmount * 2 }] }], 'test', dir);
    expect(r.ok).toBe(true);
    expect(menu().find((i) => i.id === o.id)!.maxCostPerCustomer).toBeGreaterThan(o.maxCostPerCustomer);
  });

  it('refuses a bad value in words, a field outside its sections, and saves nothing', async () => {
    const { dir, E, menu } = await setup();
    const o = menu().find((i) => i.status === 'live' && (i.spec as { calculation?: { type: string } })?.calculation?.type === 'PERCENTAGE')!;
    const bad = E.editIncentiveSection('TEN-YES', o.id, [{ path: 'spec.calculation', value: { type: 'PERCENTAGE', percent: null } }], 'test', dir);
    expect(bad.ok).toBe(false);
    expect(bad.error).not.toMatch(/calculation\./);
    expect(E.editIncentiveSection('TEN-YES', o.id, [{ path: 'status', value: 'paused' }], 'test', dir).ok).toBe(false);
    expect(E.editIncentiveSection('TEN-YES', o.id, [{ path: 'spec.programs', value: [] }], 'test', dir).ok).toBe(false);
    expect(JSON.stringify(menu().find((i) => i.id === o.id))).toBe(JSON.stringify(o));
  });
});
