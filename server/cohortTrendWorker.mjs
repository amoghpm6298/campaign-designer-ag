// A cohort's size on each of the last 91 days (server/cohorts.ts, cohortTrend), in its own process: one query per day
// on one open connection, so the server never waits on it. Plain JavaScript: Node runs it directly.
import { DatabaseSync } from 'node:sqlite';

try {
  const { path, template, days } = JSON.parse(process.argv[2]);
  const db = new DatabaseSync(path, { readOnly: true });
  const lit = (d) => `'${d}'`;
  const out = [];
  for (const day of days) {
    const sql = template.replace(/'\{\{ASOF\}\}'/g, lit(day)).replace(/\{\{ASOF\}\}/g, day);
    let count = 0;
    try {
      count = Number(db.prepare(`SELECT COUNT(DISTINCT customer_id) AS n FROM (${sql})`).get().n);
    } catch {
      count = 0;
    }
    out.push({ day, count });
  }
  process.stdout.write(JSON.stringify(out));
} catch (e) {
  process.stderr.write(e instanceof Error ? e.message : String(e));
  process.exit(2);
}
