// The Budgets tab's demo set (server/budgets.ts): bank, portfolio and program budgets for Yes Bank, sized on its
// results so the page shows every state (on track, running out, alerts crossed, spent, pending approval).
// No model calls. Re-runnable: a budget that already exists is skipped. On production, copy data/budgets/ instead.
//   npx vite-node scripts/seed-budgets.ts
import { approveBudget, budgetsFor, saveBudget, viewOf, spendOf } from '../server/budgets';
import { resolveTenant } from '../server/tenants';

const T = 'TEN-YES';
const tenant = resolveTenant(T)!;
const by = 'Starter set';
// [name, level, ref, amount ₹, from, to, alerts, state]
const SET: [string, 'bank' | 'portfolio' | 'program', string, number, string, string, number[], 'approved' | 'pending'][] = [
  ['FY 2026-27 rewards', 'bank', '', 36_00_00_000, '2026-04-01', '2027-03-31', [50, 80, 100], 'approved'],
  ['Q1 FY27 rewards', 'bank', '', 9_00_00_000, '2026-04-01', '2026-06-30', [50, 80, 100], 'approved'],
  ['Credit cards Q1 FY27', 'portfolio', 'credit_card', 6_50_00_000, '2026-04-01', '2026-06-30', [50, 80, 100], 'approved'],
  ['CASA Q1 FY27', 'portfolio', 'casa', 3_50_00_000, '2026-04-01', '2026-06-30', [50, 75, 90, 100], 'approved'],
  ['Marquee Q1 FY27', 'program', 'yes_marquee', 30_00_000, '2026-04-01', '2026-06-30', [50, 80, 100], 'approved'],
  ['Debit Mastercard May', 'program', 'yes_dc_mastercard', 70_00_000, '2026-05-01', '2026-05-31', [50, 80, 100], 'approved'],
  ['ACE Q1 FY27', 'program', 'yes_ace', 40_00_000, '2026-04-01', '2026-06-30', [50, 80, 100], 'approved'],
  ['Diwali 2026 credit cards', 'portfolio', 'credit_card', 4_00_00_000, '2026-10-01', '2026-11-15', [50, 80, 100], 'pending'],
  ['Elite Plus Q1 FY27', 'program', 'yes_elite_plus', 60_00_000, '2026-04-01', '2026-06-30', [50, 80, 100], 'pending'],
  ['CASA June', 'portfolio', 'casa', 1_00_00_000, '2026-06-01', '2026-06-30', [50, 80, 100], 'pending'],
];

const have = new Set(budgetsFor(T).map((b) => b.name));
for (const [name, level, ref, amount, from, to, alerts, state] of SET) {
  if (have.has(name)) continue;
  const r = saveBudget(tenant, { name, level, ref, amount, from, to, alerts }, by);
  if (!r.ok || !r.budget) {
    console.log(`${name}: not seeded (${r.error})`);
    continue;
  }
  const b = r.budget;
  if (state === 'approved') approveBudget(T, b.id, by);
  const spend = spendOf(T);
  const v = spend ? viewOf(b, spend) : null;
  console.log(`${name}: ${state}${v ? `, ${v.used}% used, ${v.health}` : ''}`);
}
