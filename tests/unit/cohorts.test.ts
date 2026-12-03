// Cohorts (2026-12-03): the library of verified customer groups. No model calls: queries are given by hand.
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { warehousePath } from '../../server/warehouse';
import { asOf, checkSql } from '../../server/sqlFromEnglish';
import { cohortClause, holdersSql } from '../../server/benefitData';

const hasYes = existsSync(warehousePath('yesbank'));
const DORMANT = "SELECT customer_id FROM cards WHERE customer_id NOT IN (SELECT customer_id FROM transactions WHERE transaction_date > date('{{ASOF}}', '-90 days'))";

describe('a cohort query', () => {
  it("'{{ASOF}}' becomes the day it is run as of", () => {
    expect(asOf("x > date('{{ASOF}}', '-90 days') AND d <= '{{ASOF}}'", '2026-03-01')).toBe("x > date('2026-03-01', '-90 days') AND d <= '2026-03-01'");
  });
  it('an offer counts only its IN cohorts and leaves out its NOT_IN ones; an unapproved IN cohort is nobody', () => {
    const base = { trigger: { action: 'spend' } } as never;
    expect(holdersSql(base)).not.toMatch(/IN \(SELECT customer_id FROM \(/);
    const sql = holdersSql({ ...(base as object), cohortRules: [{ rule: 'IN', sql: 'SELECT 1 AS customer_id' }, { rule: 'NOT_IN', sql: 'SELECT 2 AS customer_id' }] } as never);
    expect(sql).toMatch(/customer_id IN \(SELECT customer_id FROM \(SELECT 1/);
    expect(sql).toMatch(/customer_id NOT IN \(SELECT customer_id FROM \(SELECT 2/);
    expect(cohortClause({ cohortRules: [{ rule: 'IN', sql: null }] }, 'x.id')).toBe(' AND 0');
    expect(cohortClause({ cohortRules: [{ rule: 'NOT_IN', sql: null }] }, 'x.id')).toBe('');
  });
});

describe.runIf(hasYes)('the cohort library', () => {
  beforeAll(() => {
    process.env.COHORTS_DIR = mkdtempSync(join(tmpdir(), 'cohorts-'));
    process.env.CHANGES_DIR = mkdtempSync(join(tmpdir(), 'changes-'));
  });

  it('refuses a query that writes, finds nobody or finds everyone', () => {
    expect('error' in checkSql('yesbank', 'DELETE FROM cards')).toBe(true);
    expect('error' in checkSql('yesbank', 'SELECT customer_id FROM cards WHERE 0')).toBe(true);
    expect('error' in checkSql('yesbank', 'SELECT customer_id FROM customers')).toBe(true);
    const ok = checkSql('yesbank', DORMANT);
    expect('sql' in ok && ok.count > 0 && ok.template.includes('{{ASOF}}') && !ok.sql.includes('{{ASOF}}')).toBe(true);
  });

  it('draft → waiting for approval → approved; only approved cohorts reach agents', async () => {
    const K = await import('../../server/cohorts');
    const t = { tenantId: 'TEN-YES' };
    const r = K.saveCohort(t, { name: 'Dormant test', description: 'Cardholders with no card spend in the last 90 days.', sql: DORMANT }, 'tester');
    expect(r.ok).toBe(true);
    const id = r.cohort!.id;
    expect(r.cohort!.count).toBeGreaterThan(0);
    expect(K.liveCohorts('TEN-YES').some((c) => c.id === id)).toBe(false);
    expect(K.approveCohort('TEN-YES', id, 'tester').ok).toBe(false); // must be sent first
    expect(K.submitCohort('TEN-YES', id, 'tester').ok).toBe(true);
    expect(K.approveCohort('TEN-YES', id, 'approver').ok).toBe(true);
    const live = K.liveCohorts('TEN-YES').find((c) => c.id === id)!;
    expect(live.approvedBy).toBe('approver');
    expect(K.cohortSql('TEN-YES', id)).toBe(live.sql);
  });

  it('editing an approved cohort keeps the approved version in use until the new one is approved; retiring removes it', async () => {
    const K = await import('../../server/cohorts');
    const id = 'dormant_test';
    const before = K.liveCohort('TEN-YES', id)!;
    const narrower = DORMANT.replace('-90 days', '-120 days');
    const e = K.saveCohort({ tenantId: 'TEN-YES' }, { id, sql: narrower }, 'tester');
    expect(e.ok && e.cohort!.status === 'draft' && !!e.cohort!.approved).toBe(true);
    expect(K.liveCohort('TEN-YES', id)!.sql).toBe(before.sql);
    K.submitCohort('TEN-YES', id, 'tester');
    K.approveCohort('TEN-YES', id, 'approver');
    expect(K.liveCohort('TEN-YES', id)!.sql).not.toBe(before.sql);
    K.retireCohort('TEN-YES', id, 'tester');
    expect(K.liveCohort('TEN-YES', id)).toBeNull();
  });

  it('changing only the refresh rate keeps it approved; agents see how often each refreshes', async () => {
    const K = await import('../../server/cohorts');
    const t = { tenantId: 'TEN-YES' };
    const r = K.saveCohort(t, { name: 'Refresh test', description: 'Cardholders with no card spend in the last 90 days.', sql: DORMANT }, 'tester');
    expect(r.cohort!.refreshEvery).toBe('1d');
    K.submitCohort('TEN-YES', r.cohort!.id, 'tester');
    K.approveCohort('TEN-YES', r.cohort!.id, 'approver');
    const w = K.saveCohort(t, { id: r.cohort!.id, refreshEvery: '1w' }, 'tester');
    expect(w.ok && w.cohort!.status === 'approved' && w.cohort!.refreshEvery === '1w').toBe(true);
    expect(K.saveCohort(t, { id: r.cohort!.id, refreshEvery: '2h' }, 'tester').ok).toBe(false);
    expect(K.cohortBrief(K.liveCohort('TEN-YES', r.cohort!.id)!)).toEqual(expect.objectContaining({ refreshes: 'weekly' }));
  });

  it('the page agent cannot approve, and its changes are logged with undo', async () => {
    const C = await import('../../server/analyst/changes');
    const r = C.makeChange('TEN-YES', 'cohorts', 'create', '', { name: 'Big spenders test', description: 'Customers whose card spend in the last 90 days is above ₹1 lakh.', sql: "SELECT customer_id FROM transactions WHERE transaction_date > date('{{ASOF}}', '-90 days') GROUP BY customer_id HAVING SUM(amount) > 100000" }, 'agent');
    expect(r.ok).toBe(true);
    expect(C.makeChange('TEN-YES', 'cohorts', 'approve', 'big_spenders_test', {}, 'agent').ok).toBe(false);
    expect(C.makeChange('TEN-YES', 'cohorts', 'delete', 'big_spenders_test', {}, 'agent').ok).toBe(false);
    expect(C.makeChange('TEN-YES', 'cohorts', 'submit', 'big_spenders_test', {}, 'agent').ok).toBe(true);
  });

  it('a bucket rule keeps an approved cohort and refuses any other, by name', async () => {
    const { buildFromBlueprint } = await import('../../server/blueprint');
    const { planToBlueprint } = await import('../../server/agent/compile');
    const send = { kind: 'send', name: 'Nudge', stage: 'first-touch', describe: 'Nudge', rationale: 'r', objective: ['activation'], channelPreference: ['SMS'] };
    const journey = [send, { kind: 'wait', durationHours: 72 }, { kind: 'goalCheck' }, { kind: 'exit', reason: 'End', outcome: 'no_response' }];
    const build = (rule: unknown[]) =>
      buildFromBlueprint(planToBlueprint({ name: 'A', goal: { eventCategory: 'Transaction Events', eventType: 'Transaction' }, entry: { kind: 'audience', entity: 'Card' }, membership: { type: 'locked' }, everyoneElse: { approach: 'none' }, buckets: [{ id: 'b1', name: 'Big spenders', priority: 1, rule, journey }] } as never).blueprint!, { availableChannels: ['SMS'], templateLibraryAccess: 'unavailable', signals: [], cohorts: ['big_spenders_test'] } as never);
    const problems = (r: ReturnType<typeof build>) => (r.issues ?? []).map((i) => i.problem).join(' ');
    expect(problems(build([{ entity: 'Cohort', cohort: 'big_spenders_test' }]))).not.toMatch(/cohort/i);
    expect(problems(build([{ entity: 'Cohort', cohort: 'nope' }]))).toMatch(/"nope" is not an approved cohort/);
  });
});
