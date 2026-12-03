// Budgets (2026-12-03): guardrails on what rewards cost, at the bank, portfolio and program levels. No model calls.
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { warehousePath } from '../../server/warehouse';
import { resultsPath } from '../../server/results/simulate';

const hasYes = existsSync(warehousePath('yesbank')) && existsSync(resultsPath('TEN-YES'));

describe.runIf(hasYes)('budgets', () => {
  beforeAll(() => {
    process.env.BUDGETS_DIR = mkdtempSync(join(tmpdir(), 'budgets-'));
    process.env.CHANGES_DIR = mkdtempSync(join(tmpdir(), 'changes-'));
  });
  const T = { tenantId: 'TEN-YES' };
  const terms = (over: Record<string, unknown> = {}) => ({ name: 'B', level: 'bank' as const, ref: '', amount: 1e9, from: '2026-04-01', to: '2026-06-30', alerts: [50, 80, 100], ...over });

  it('spend splits by level: the bank is every portfolio together, a portfolio every one of its products', async () => {
    const B = await import('../../server/budgets');
    const s = B.spendOf('TEN-YES')!;
    const bank = B.viewOf(terms(), s).spent;
    const cc = B.viewOf(terms({ level: 'portfolio', ref: 'credit_card' }), s).spent;
    const casa = B.viewOf(terms({ level: 'portfolio', ref: 'casa' }), s).spent;
    expect(bank).toBeGreaterThan(0);
    expect(Math.abs(bank - cc - casa)).toBeLessThanOrEqual(2);
    const programs = ['yes_ace', 'yes_elite_plus', 'yes_klick', 'yes_marquee', 'yes_prosperity_edge', 'yes_reserv', 'yes_paisasave'].map((p) => B.viewOf(terms({ level: 'program', ref: p }), s).spent);
    expect(programs.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(cc + 7);
  });

  it('thresholds are crossed on the day they are reached; a spent budget says so; projection runs to its end', async () => {
    const B = await import('../../server/budgets');
    const s = B.spendOf('TEN-YES')!;
    const spent = B.viewOf(terms(), s).spent;
    const v = B.viewOf(terms({ amount: Math.round(spent / 0.9) }), s);
    expect(v.crossed.map((c) => c.at)).toEqual([50, 80]);
    expect(v.crossed[0].on <= v.crossed[1].on).toBe(true);
    expect(B.viewOf(terms({ amount: Math.round(spent / 2) }), s).health).toBe('spent');
    expect(v.projected).toBeGreaterThan(v.spent);
    expect(B.viewOf(terms({ from: '2027-01-01', to: '2027-03-31' }), s).phase).toBe('scheduled');
  });

  it('saving sends it for approval (no drafts); approved is active; an edit keeps the approved version in force; several budgets on one scope', async () => {
    const B = await import('../../server/budgets');
    const { resolveTenant } = await import('../../server/tenants');
    const t = resolveTenant('TEN-YES')!;
    const a = B.saveBudget(t, { name: 'Annual bank', level: 'bank', ref: '', amount: 3e8, from: '2026-04-01', to: '2027-03-31', alerts: [50, 80, 100] }, 'tester');
    expect(a.ok && a.budget!.status === 'pending').toBe(true);
    expect(B.inForce(a.budget!)).toBeNull();
    expect(B.approveBudget('TEN-YES', a.budget!.id, 'approver').ok).toBe(true);
    const e = B.saveBudget(t, { id: a.budget!.id, amount: 4e8 }, 'tester');
    expect(e.budget!.status).toBe('pending');
    expect(B.inForce(e.budget!)!.amount).toBe(3e8);
    const q = B.saveBudget(t, { name: 'Quarter bank', level: 'bank', ref: '', amount: 1e8, from: '2026-04-01', to: '2026-06-30' }, 'tester');
    B.submitBudget('TEN-YES', q.budget!.id, 'tester');
    B.approveBudget('TEN-YES', q.budget!.id, 'approver');
    const st = B.scopeBudgetStatus('TEN-YES', { all: true });
    expect(st.all.map((l) => l.name).sort()).toEqual(['Annual bank', 'Quarter bank']);
    expect(B.saveBudget(t, { name: 'Bad', level: 'program', ref: 'nope', amount: 1, from: '2026-01-01', to: '2026-02-01' }, 'tester').ok).toBe(false);
    expect(B.saveBudget(t, { name: 'Bad', level: 'bank', ref: '', amount: 1, from: '2026-03-01', to: '2026-02-01' }, 'tester').ok).toBe(false);
  });

  it('a spent program budget stops an offer for that product only; a spent bank budget stops everything', async () => {
    const B = await import('../../server/budgets');
    const { resolveTenant } = await import('../../server/tenants');
    const t = resolveTenant('TEN-YES')!;
    const p = B.saveBudget(t, { name: 'ACE tiny', level: 'program', ref: 'yes_ace', amount: 1000, from: '2026-04-01', to: '2026-06-30' }, 'tester');
    B.submitBudget('TEN-YES', p.budget!.id, 'tester');
    B.approveBudget('TEN-YES', p.budget!.id, 'approver');
    expect(B.statusFor(t, ['yes_ace'], null).status).toBe('spent');
    const wide = B.statusFor(t, ['yes_ace', 'yes_marquee'], null);
    expect(wide.status).not.toBe('spent');
    expect(B.budgetBrief(wide)!.stoppedFor).toBeTruthy();
    // Its own cap: any item that has spent something, with a cap of ₹1, is spent (whatever this machine's menu holds).
    const spender = B.spendOf('TEN-YES')!.rows.find((r) => r.net > 1)!.item;
    expect(B.statusFor(t, ['yes_marquee'], { name: 'Own', cap: 1 }, spender).status).toBe('spent');
  });

  it('the page agent cannot approve or delete a budget, and its changes are logged with undo', async () => {
    const C = await import('../../server/analyst/changes');
    const r = C.makeChange('TEN-YES', 'budgets', 'create', '', { name: 'Agent budget', level: 'portfolio', ref: 'casa', amount: 5e7, from: '2026-04-01', to: '2026-06-30' }, 'agent');
    expect(r.ok).toBe(true);
    expect(C.makeChange('TEN-YES', 'budgets', 'approve', 'agent_budget', {}, 'agent').ok).toBe(false);
    expect(C.makeChange('TEN-YES', 'budgets', 'delete', 'agent_budget', {}, 'agent').ok).toBe(false);
    expect(C.makeChange('TEN-YES', 'budgets', 'submit', 'agent_budget', {}, 'agent').ok).toBe(true);
    expect(C.undoChange('TEN-YES', 'budgets', 'last', 'agent').ok).toBe(true);
  });
});
