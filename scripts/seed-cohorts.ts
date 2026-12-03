// The Cohorts tab's starter set (server/cohorts.ts): 8 common customer groups per bank with data, each written as a
// checked query from its English and marked approved as "Starter set". COSTS MONEY: one Sonnet call per cohort (two
// if the first query fails its check). Nimit approved one run on 2026-12-03 (~16 calls). Re-runnable: a cohort that
// already exists is skipped. On production, copy the seeded files rather than running it again.
//   npx vite-node scripts/seed-cohorts.ts [--tenant TEN-YES]
import { listTenants, resolveTenant } from '../server/tenants';
import { cohortsFor, putCohort, type Cohort } from '../server/cohorts';
import { englishToSql } from '../server/sqlFromEnglish';
import { warehouseAvailable, warehouseSchema } from '../server/warehouse';

const STARTER: [string, string, string][] = [
  ['dormant_cardholders', 'Dormant cardholders', 'Credit cardholders with no card purchase in the last 90 days.'],
  ['high_spenders', 'High spenders', 'Credit cardholders whose card spend in the last 90 days is in the top 10% of cardholders.'],
  ['emi_eligible', 'EMI-ready spenders', 'Credit cardholders with at least one single card purchase of ₹10,000 or more in the last 90 days that was not converted to EMI.'],
  ['salary_customers', 'Salary customers', 'Savings account holders with a salary credit in the last 60 days.'],
  ['inactive_savings', 'Inactive savings accounts', 'Savings account holders with no customer-initiated debit or credit in the last 180 days.'],
  ['debit_only', 'Debit card only', 'Customers with a debit card and no credit card.'],
  ['new_cardholders', 'New cardholders', 'Customers whose first credit card was issued in the last 60 days.'],
  ['near_credit_limit', 'Near their credit limit', 'Credit cardholders whose outstanding balance is at least 80% of their credit limit.'],
];

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const ids = arg('--tenant') ? [arg('--tenant')!] : listTenants().map((t) => t.tenantId);
let calls = 0;
for (const tid of ids) {
  const bank = resolveTenant(tid)?.warehouse?.bank;
  if (!bank || !warehouseAvailable(bank)) continue;
  const have = new Set(cohortsFor(tid).map((c) => c.id));
  for (const [id, name, description] of STARTER) {
    if (have.has(id)) continue;
    calls++;
    const r = await englishToSql(bank, 'Cohort', name, description);
    const now = new Date().toISOString();
    if ('error' in r) {
      console.log(`${tid} ${id}: not seeded (${r.error})`);
      continue;
    }
    const c: Cohort = {
      id, name, description, sql: r.sql, template: r.template, count: r.count, total: r.total, notChecked: r.notChecked,
      countAsOf: warehouseSchema(bank).dataAsOf, status: 'approved', version: 1, source: 'Starter set',
      createdBy: 'Starter set', createdAt: now, updatedBy: 'Starter set', updatedAt: now, approvedBy: 'Starter set', approvedAt: now,
    };
    putCohort(tid, id, c);
    console.log(`${tid} ${id}: ${r.count.toLocaleString('en-IN')} of ${r.total.toLocaleString('en-IN')}${r.notChecked.length ? ` (not checked: ${r.notChecked.join('; ')})` : ''}`);
  }
}
console.log(`${calls} cohorts written (one or two model calls each).`);
