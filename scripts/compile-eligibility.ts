// Turns each cross-sell product's English eligibility into a checked query on the bank's data (server/
// productEligibility.ts). COSTS MONEY: one Sonnet call per product (two if the first query fails its check).
// Run once after the 2026-12-03 change (Nimit approved ~50 calls); after that, saves do it one product at a time.
//   npx vite-node scripts/compile-eligibility.ts [--tenant TEN-YES] [--only id,id] [--force]
import { listTenants, resolveTenant } from '../server/tenants';
import { eligibilityText, productEligibility, productsDir, productsFor } from '../server/products';
import { compileEligibility } from '../server/productEligibility';

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const only = arg('--only')?.split(',');
const force = process.argv.includes('--force');
const ids = arg('--tenant') ? [arg('--tenant')!] : listTenants().map((t) => t.tenantId);
let calls = 0;
for (const id of ids) {
  const tenant = resolveTenant(id);
  if (!tenant) continue;
  for (const p of productsFor(tenant)) {
    if (only && !only.includes(p.product_id)) continue;
    if (!force && productEligibility(tenant, p)) continue;
    const c = await compileEligibility(tenant, productsDir(), { product_id: p.product_id, product_name: p.product_name, text: eligibilityText(p) });
    calls++;
    console.log(`${id} ${p.product_id}: ${c.sql ? `${c.count} of ${c.total} eligible${c.notChecked?.length ? ` · couldn't check: ${c.notChecked.join('; ')}` : ''}` : c.error}`);
  }
}
console.log(`${calls} product${calls === 1 ? '' : 's'} checked.`);
