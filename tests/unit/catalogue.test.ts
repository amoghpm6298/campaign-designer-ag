// The Accounts & cards agent (Nimit, 2026-12-02): the bank's products added, edited, retired and removed live, every
// change kept with its before and after (undo, versions), applied on top of the shipped catalogue everywhere it is read.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeChange, undoChange, versionsOf } from '../../server/analyst/changes';
import { logosFor, scopeBlock } from '../../server/logos';
import { lineOfId } from '../../server/productLines';
import { resolveTenant } from '../../server/tenants';
import { TOOLSETS, analystTurn, setAnalystStream } from '../../server/analyst/agent';
import { warehouseAvailable } from '../../server/warehouse';
import { analystPrompt } from '../../server/analyst/prompt';

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
beforeAll(() => {
  process.env.CATALOGUE_DIR = tmp('cd-cat-');
  process.env.CHANGES_DIR = tmp('cd-chg-');
  process.env.CAMPAIGN_DIR = tmp('cd-camp-');
  process.env.INCENTIVES_DIR = tmp('cd-inc-');
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const YES = () => resolveTenant('TEN-YES')!;
const family = { name: 'YES BANK Savings Family', line: 'savings', tier: 'family', min_balance: 25000, interest_rate: 3.25, debit_card: 'yes_dc_rupay', key_benefits: ['Up to 4 accounts in one family', 'Free debit cards for all'] };

describe('Accounts & cards: changes, live and kept', () => {
  it('adds a savings account linked to a debit card: live everywhere, with 0 holders, and its type known', () => {
    const r = makeChange('TEN-YES', 'catalogue', 'create', 'yes_sa_family', family, 'Accounts & cards agent');
    expect(r.ok).toBe(true);
    expect(r.change?.summary).toBe('Added');
    const l = logosFor(YES()).find((x) => x.logo_id === 'yes_sa_family');
    expect(l).toMatchObject({ name: 'YES BANK Savings Family', line: 'savings', min_balance: 25000, debit_card: 'yes_dc_rupay', key_benefits: ['Up to 4 accounts in one family', 'Free debit cards for all'] });
    if (l?.cards !== undefined) expect(l.cards).toBe(0);
    expect(lineOfId('yes_sa_family')).toBe('savings');
  });

  it('checks what a product needs, for its type', () => {
    expect(makeChange('TEN-YES', 'catalogue', 'create', 'yes_sa_bad', { ...family, name: 'Another', debit_card: 'yes_ace' }, 't').error).toMatch(/not one of this bank's debit cards/);
    expect(makeChange('TEN-YES', 'catalogue', 'create', 'yes_sa_family', family, 't').error).toMatch(/already exists/);
    expect(makeChange('TEN-YES', 'catalogue', 'create', 'yes_x', { name: 'X', line: 'savings', tier: 't', interest_rate: 40 }, 't').error).toMatch(/interest rate/);
    expect(makeChange('TEN-YES', 'catalogue', 'edit', 'yes_sa_family', { line: 'credit_card' }, 't').error).toMatch(/type can't change/);
    expect(makeChange('TEN-YES', 'catalogue', 'edit', 'yes_sa_family', { colour: 'blue' }, 't').error).toMatch(/Unknown field colour/);
  });

  it('edits, retires (out of new choices, still there) and puts back in use', () => {
    const e = makeChange('TEN-YES', 'catalogue', 'edit', 'yes_sa_family', { min_balance: 20000 }, 't');
    expect(e.change?.summary).toBe('Changed min balance');
    expect(logosFor(YES()).find((x) => x.logo_id === 'yes_sa_family')?.min_balance).toBe(20000);
    expect(makeChange('TEN-YES', 'catalogue', 'retire', 'yes_sa_family', {}, 't').ok).toBe(true);
    expect(logosFor(YES()).find((x) => x.logo_id === 'yes_sa_family')?.status).toBe('retired');
    expect(scopeBlock({ scope: null }, YES())).not.toMatch(/Savings Family/);
    expect(makeChange('TEN-YES', 'catalogue', 'unretire', 'yes_sa_family', {}, 't').change?.summary).toBe('Back in use');
    expect(scopeBlock({ scope: null }, YES())).toMatch(/Savings Family/);
  });

  it('refuses to remove a product something links to; removes one nothing uses; undo brings it back', () => {
    expect(makeChange('TEN-YES', 'catalogue', 'delete', 'yes_dc_rupay', {}, 't').error).toMatch(/Not removed: it is used by[\s\S]*Savings Family/);
    // customers holding it in the data count too (where the bank has data)
    if ((logosFor(YES()).find((x) => x.logo_id === 'yes_ace')?.cards ?? 0) > 0) expect(makeChange('TEN-YES', 'catalogue', 'delete', 'yes_ace', {}, 't').error).toMatch(/customers who hold it/);
    const d = makeChange('TEN-YES', 'catalogue', 'delete', 'yes_sa_family', {}, 't');
    expect(d.ok).toBe(true);
    expect(logosFor(YES()).some((x) => x.logo_id === 'yes_sa_family')).toBe(false);
    expect(undoChange('TEN-YES', 'catalogue', d.change!.id, 't').ok).toBe(true);
    expect(logosFor(YES()).find((x) => x.logo_id === 'yes_sa_family')?.min_balance).toBe(20000);
    expect(versionsOf('TEN-YES', 'catalogue', 'yes_sa_family').length).toBeGreaterThanOrEqual(5);
  });

  it('a shipped product edited and put back exactly needs no override; the agent is an Ops agent with live changes', () => {
    const before = logosFor(YES()).find((x) => x.logo_id === 'yes_ace')!;
    const e = makeChange('TEN-YES', 'catalogue', 'edit', 'yes_ace', { annual_fee: 999 }, 't');
    expect(logosFor(YES()).find((x) => x.logo_id === 'yes_ace')?.annual_fee).toBe(999);
    undoChange('TEN-YES', 'catalogue', e.change!.id, 't');
    expect(logosFor(YES()).find((x) => x.logo_id === 'yes_ace')?.annual_fee).toBe(before.annual_fee);
    expect(TOOLSETS.catalogue).toEqual(expect.arrayContaining(['make_change', 'undo_change', 'list_changes', 'restore_version', 'run_sql_query']));
    expect(TOOLSETS.catalogue).not.toContain('draft_item');
    // the agent only adds and edits; retiring and removing are an admin's, by hand on the page
    expect(analystPrompt('catalogue', null, 'YES')).toMatch(/This tab: Accounts & cards[\s\S]*You add and edit products only[\s\S]*done by an admin, by hand on this page/);
  });

  // Nimit, 2026-12-02: "only add or edit; removal can only be done manually by an admin".
  it.skipIf(!warehouseAvailable('yesbank'))('the agent can\'t retire or remove a product, directly or by undoing its own add', async () => {
    const run = async (calls: { name: string; input: object }[]) => {
      const results: string[] = [];
      let round = 0;
      setAnalystStream(async function* (req: { messages: { content: unknown }[] }) {
        const last = req.messages[req.messages.length - 1]?.content;
        if (Array.isArray(last)) for (const b of last as { type: string; content?: string }[]) if (b.type === 'tool_result') results.push(String(b.content));
        const c = calls[round++];
        if (c) {
          const u = { id: `t${round}`, ...c };
          yield { toolUse: u };
          yield { done: { content: [{ type: 'tool_use', ...u }], text: '' } };
          return;
        }
        yield { done: { content: [{ type: 'text', text: 'ok' }], text: 'ok' } };
      } as never);
      const gen = analystTurn('TEN-YES', 'catalogue', null, 'go');
      let r = await gen.next();
      while (!r.done) r = await gen.next();
      setAnalystStream(null);
      return results;
    };
    const [retire, del] = await run([
      { name: 'make_change', input: { action: 'retire', id: 'yes_sa_family' } },
      { name: 'make_change', input: { action: 'delete', id: 'yes_sa_family' } },
    ]);
    expect(retire).toMatch(/Not changed: Retiring or removing a product is done by an admin/);
    expect(del).toMatch(/Not changed: Retiring or removing/);
    expect(logosFor(YES()).find((x) => x.logo_id === 'yes_sa_family')?.status).toBeUndefined();
    // the agent adds one, then tries to undo the add (which would remove it): refused
    const [add, undo] = await run([
      { name: 'make_change', input: { action: 'create', id: 'yes_dc_kids', fields: { name: 'YES BANK Kids Debit', line: 'debit_card', tier: 'kids' } } },
      { name: 'undo_change', input: { changeId: 'last' } },
    ]);
    expect(add).toMatch(/Done, live now: Added/);
    expect(undo).toMatch(/Not undone: that would remove "YES BANK Kids Debit"/);
    expect(logosFor(YES()).some((x) => x.logo_id === 'yes_dc_kids')).toBe(true);
  });
});

describe('declining is not a claimed change (2026-12-02)', () => {
  it('"haven\'t added" and "isn\'t an event" read as nothing done', async () => {
    const { SAYS_NOTHING_DONE } = await import('../../server/analyst/agent');
    expect(SAYS_NOTHING_DONE.test("Account Opened is an account-level fact, so I haven't added it.")).toBe(true);
    expect(SAYS_NOTHING_DONE.test('Salary Credited isn\'t an event here.')).toBe(true);
  });
});
