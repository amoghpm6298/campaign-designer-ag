// Seeds a refresh run of the Certified Cohorts by hand (server/cohorts.ts, refreshCohorts): no schedule runs them
// while this is a demo. Each run is one query per cohort on the bank's data (no model calls); it sets "last
// refreshed" and the size as of the data's last day.
//   npx vite-node scripts/refresh-cohorts.ts [--tenant TEN-YES] [--only dormant_cardholders,high_spenders]
import { listTenants } from '../server/tenants';
import { refreshCohorts } from '../server/cohorts';

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const only = arg('--only')?.split(',');
for (const t of arg('--tenant') ? [arg('--tenant')!] : listTenants().map((x) => x.tenantId)) {
  for (const r of await refreshCohorts(t, only)) console.log(`${t} ${r.id}: ${r.count.toLocaleString('en-IN')} as of ${r.asOf}`);
}
