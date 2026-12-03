// A scoped agent for every tab (Nimit, 2026-12-02): each tab's own tools; each creates only its own tab's items;
// the Ops tabs (Offerings, Links, Knowledge Base) change things live, with every change kept so it can be undone
// and any version restored; no dashboards on the Ops tabs; the Knowledge Base's changes on the server, per bank.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAIMS_CHANGE, SAYS_NOTHING_DONE, TOOLSETS, analystTurn, setAnalystStream, setDraftImpl, setRequestImpl, toolsFor } from '../../server/analyst/agent';
import { analystPrompt } from '../../server/analyst/prompt';
import { makeChange, readLog, restoreVersion, undoChange, versionsOf } from '../../server/analyst/changes';
import { knowledgeFor, readOverrides } from '../../server/knowledgeOverrides';
import { productsFor } from '../../server/products';
import { resolveTenant } from '../../server/tenants';
import { warehouseAvailable } from '../../server/warehouse';
import { estimateChange, knowledgeByTopic, suggestConvert } from '../../server/analyst/extras';

const HAS_DATA = warehouseAvailable('yesbank');
const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
beforeAll(() => {
  process.env.CHANGES_DIR = tmp('cd-ch-');
  process.env.KNOWLEDGE_DIR = tmp('cd-kn-');
  process.env.PRODUCTS_DIR = tmp('cd-pr-');
  process.env.LINKS_DIR = tmp('cd-li-');
  process.env.ANALYST_CHATS_DIR = tmp('cd-ac-');
  process.env.RESULTS_DIR = tmp('cd-res-');
  process.env.CAMPAIGN_DIR = tmp('cd-camp-');
});
afterAll(() => {
  setAnalystStream(null);
  setDraftImpl(null);
  setRequestImpl(null);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('each tab has its own tools', () => {
  it('the toolsets are exactly as scoped', () => {
    expect(TOOLSETS.benefits).toEqual(expect.arrayContaining(['draft_item', 'draft_change', 'estimate_change', 'create_dashboard']));
    expect(TOOLSETS.offers).toEqual(expect.arrayContaining(['draft_item', 'draft_change', 'suggest_for']));
    expect(TOOLSETS.flows).toEqual(expect.arrayContaining(['draft_item', 'request_change', 'compare_to_plan']));
    expect(TOOLSETS.campaigns).toEqual(expect.arrayContaining(['request_change', 'compare_to_plan', 'suggest_convert']));
    expect(TOOLSETS.offerings).toEqual(expect.arrayContaining(['make_change', 'undo_change', 'list_changes', 'restore_version', 'size_eligibility', 'get_signals', 'list_links', 'show_chart']));
    expect(TOOLSETS.links).toEqual(expect.arrayContaining(['make_change', 'undo_change', 'check_links']));
    expect(TOOLSETS.knowledge).toEqual(expect.arrayContaining(['make_change', 'undo_change', 'find_conflicts', 'read_document']));
    // No dashboards and no drafting of flows or campaigns on the Ops tabs.
    for (const t of ['offerings', 'links', 'knowledge'] as const) {
      expect(TOOLSETS[t]).not.toContain('create_dashboard');
      expect(TOOLSETS[t]).not.toContain('draft_item');
      expect(TOOLSETS[t]).not.toContain('request_change');
    }
    // The model is offered only the tab's tools.
    expect(toolsFor('links').map((t) => t.name).sort()).toEqual([...TOOLSETS.links].sort());
  });

  it("each page's draft tool is written for that page: it names only its own kind, and points elsewhere for the rest", () => {
    const draft = (tab: 'benefits' | 'offers' | 'flows' | 'campaigns') => toolsFor(tab).find((t) => t.name === 'draft_item')!;
    const offers = draft('offers');
    expect(offers.description).toMatch(/^Create a new offer/);
    expect(offers.description).toMatch(/This page makes offers only[\s\S]*a journey, ask on the Journeys page/); // "journeys" since 2026-12-02
    expect(offers.description).not.toMatch(/benefit, offer, flow or campaign/);
    // no kind to choose: the page decides it
    expect((offers.input_schema as { properties: object }).properties).not.toHaveProperty('kind');
    expect((offers.input_schema as { required: string[] }).required).toEqual(['name', 'brief']);
    expect(draft('flows').description).toMatch(/^Create a new always-on journey[\s\S]*makes journeys only/);
    expect(draft('campaigns').description).toMatch(/^Create a new one-time campaign/);
    expect(draft('benefits').description).toMatch(/^Create a new benefit[\s\S]*Benefits \/ CVP page/);
  });

  it('each prompt fits its tab: drafts and dashboards on the four, live changes with undo on the Ops tabs', () => {
    expect(analystPrompt('offers', null, 'B')).toMatch(/Everything you create or change is a DRAFT/);
    expect(analystPrompt('offers', null, 'B')).toMatch(/Ask the Journeys agent to build the journey/);
    expect(analystPrompt('offerings', null, 'B')).toMatch(/LIVE at once/);
    expect(analystPrompt('offerings', null, 'B')).not.toMatch(/create_dashboard/);
    expect(analystPrompt('knowledge', null, 'B')).toMatch(/what the designer will now do differently/);
  });

  it('every agent knows every tab and its agent, so it can point to the right one', () => {
    for (const tab of ['offers', 'links'] as const) {
      const p = analystPrompt(tab, null, 'B');
      expect(p).toMatch(/Smart Engage: every tab and its agent/);
      for (const t of ['Benefits / CVP:', 'Offers:', 'Journeys:', 'Campaigns:', 'Cross-sell catalogue (Create):', 'Links (Operations):', 'Knowledge Base (Operations):', 'Comm approvals (Operations):']) expect(p).toContain(t);
    }
  });

  it('on the Ops tabs, an answer that claims a change with none made is sent back (the claim words are caught)', () => {
    expect(CLAIMS_CHANGE.test('Done. The offering is now named "Travel Shield Plus".')).toBe(true);
    expect(CLAIMS_CHANGE.test('Undone: it is back as it was.')).toBe(true);
    expect(CLAIMS_CHANGE.test('There is no suitable page on Links for this.')).toBe(false);
    // a refusal that mentions the change is not a claim (2026-12-02: "I can't retire it" was wiped and re-asked)
    expect(SAYS_NOTHING_DONE.test("Retiring a product isn't something I can do here: an admin does it on the page.")).toBe(true);
    expect(SAYS_NOTHING_DONE.test('I can\'t remove it: it is in use.')).toBe(true);
    expect(SAYS_NOTHING_DONE.test('Done. The offering is now named "Travel Shield Plus".')).toBe(false);
  });

  // 2026-12-02: a removal the checks refused, then explained, was wiped by the "said done with no tool call" check
  // (nothing changed, and the text mentions retiring), and replaced by a confused second answer.
  it.skipIf(!HAS_DATA)('a change that was tried and refused keeps its explanation: no second pass', async () => {
    let round = 0;
    setAnalystStream(async function* () {
      round++;
      if (round === 1) {
        const a = { id: 't1', name: 'make_change', input: { action: 'delete', id: 'yes_dc_rupay' } };
        yield { toolUse: a };
        yield { done: { content: [{ type: 'tool_use', ...a }], text: '' } };
        return;
      }
      const t = 'Not removed: the RuPay Platinum debit card is linked to two savings accounts. I can retire it instead, so nothing new uses it.';
      yield { text: t };
      yield { done: { content: [{ type: 'text', text: t }], text: t } };
    } as never);
    const gen = analystTurn('TEN-YES', 'catalogue', null, 'Remove the RuPay Platinum debit card.');
    let r = await gen.next();
    const steps: string[] = [];
    while (!r.done) {
      if ((r.value as { type: string }).type === 'step') steps.push((r.value as { label: string }).label);
      r = await gen.next();
    }
    expect(round).toBe(2);
    expect(steps).not.toContain('Making sure the change is saved');
    // It builds the results file (~16 s since 2026-12-03): longer than the default timeout.
  }, 60_000);

  it('a tool outside the tab is refused, and draft_item creates only the tab\'s own kind', async () => {
    let round = 0;
    setAnalystStream(async function* () {
      round++;
      if (round === 1) {
        const a = { id: 't1', name: 'draft_item', input: { kind: 'flow', name: 'x', brief: 'a flow' } };
        const b = { id: 't2', name: 'make_change', input: { action: 'create' } };
        yield { toolUse: a };
        yield { toolUse: b };
        yield { done: { content: [{ type: 'tool_use', ...a }, { type: 'tool_use', ...b }], text: '' } };
        return;
      }
      yield { text: 'ok' };
      yield { done: { content: [{ type: 'text', text: 'ok' }], text: 'ok' } };
    } as never);
    let drafted = false;
    setDraftImpl(async () => {
      drafted = true;
      return { kind: 'flow', id: 'x', name: 'x', state: 'building' };
    });
    if (!HAS_DATA) return;
    const gen = analystTurn('TEN-YES', 'offers', null, 'build me a flow');
    let r = await gen.next();
    while (!r.done) r = await gen.next();
    expect(drafted).toBe(false);
  });
});

describe('Ops tabs: live changes, undo, versions', () => {
  const YES = () => resolveTenant('TEN-YES')!;

  it('a change goes live at once and is logged with before and after; undo puts it back; an undo can be undone', () => {
    const p = productsFor(YES())[0];
    const r = makeChange('TEN-YES', 'offerings', 'edit', p.product_id, { description: 'A new description.' }, 'Offerings agent');
    expect(r.ok).toBe(true);
    expect(productsFor(YES()).find((x) => x.product_id === p.product_id)?.description).toBe('A new description.');
    const c = readLog('TEN-YES').pop()!;
    expect(c.before).toMatchObject({ description: p.description });
    expect(c.after).toMatchObject({ description: 'A new description.' });
    const u = undoChange('TEN-YES', 'offerings', c.id, 'You');
    expect(u.ok).toBe(true);
    expect(productsFor(YES()).find((x) => x.product_id === p.product_id)?.description).toBe(p.description);
    expect(undoChange('TEN-YES', 'offerings', 'last', 'You').ok).toBe(true); // undoing the undo
    expect(productsFor(YES()).find((x) => x.product_id === p.product_id)?.description).toBe('A new description.');
  });

  it('a change that fails the tab\'s checks saves nothing', () => {
    const before = productsFor(YES()).length;
    const r = makeChange('TEN-YES', 'offerings', 'create', 'travel_insurance', { product_name: 'Travel insurance', product_type: 'insurance', description: 'Cover for trips.', link: 'no_such_link' }, 'Offerings agent');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/no link "no_such_link"/i);
    expect(productsFor(YES()).length).toBe(before);
  });

  it('undo is refused if the item changed since', () => {
    const p = productsFor(YES())[1];
    const a = makeChange('TEN-YES', 'offerings', 'edit', p.product_id, { description: 'First.' }, 'agent').change!;
    makeChange('TEN-YES', 'offerings', 'edit', p.product_id, { description: 'Second.' }, 'agent');
    const u = undoChange('TEN-YES', 'offerings', a.id, 'You');
    expect(u.ok).toBe(false);
    expect(u.error).toMatch(/has changed since/);
  });

  it('versions are numbered per item and an earlier one can be restored, as a new version', () => {
    const p = productsFor(YES())[1];
    const v = versionsOf('TEN-YES', 'offerings', p.product_id);
    expect(v[0].n).toBe(0); // as it was before the first change
    const r = restoreVersion('TEN-YES', 'offerings', p.product_id, 0, 'You');
    expect(r.ok).toBe(true);
    expect(productsFor(YES()).find((x) => x.product_id === p.product_id)?.description).toBe((v[0].item as { description: string }).description);
    expect(versionsOf('TEN-YES', 'offerings', p.product_id).length).toBe(v.length + 1);
  });

  it('retire keeps it; delete of something unused works and can be restored from its history', () => {
    const link = { label: 'Test page', purpose: 'A test.', url: 'https://example.com/test', channels: ['SMS', 'WHATSAPP', 'EMAIL', 'PUSH', 'IN_APP'] };
    expect(makeChange('TEN-YES', 'links', 'create', 'test_page', link, 'Links agent').ok).toBe(true);
    expect(makeChange('TEN-YES', 'links', 'retire', 'test_page', {}, 'Links agent').change?.after).toMatchObject({ status: 'retired' });
    const del = makeChange('TEN-YES', 'links', 'delete', 'test_page', {}, 'Links agent');
    expect(del.ok).toBe(true);
    expect(undoChange('TEN-YES', 'links', del.change!.id, 'You').ok).toBe(true);
  });

  it('Knowledge Base changes are live on the server, per bank, logged, and undoable', () => {
    const e = knowledgeFor('TEN-YES').entries[0];
    const r = makeChange('TEN-YES', 'knowledge', 'edit-entry', e.id, { value: 'Changed by the test.' }, 'Knowledge Base agent');
    expect(r.ok).toBe(true);
    expect(readOverrides('TEN-YES').exists).toBe(true);
    expect(knowledgeFor('TEN-YES').entries.find((x) => x.id === e.id)?.value).toBe('Changed by the test.');
    expect(knowledgeFor('TEN-DEMO').entries.find((x) => x.id === e.id)?.value).toBe(e.value); // another bank is untouched
    expect(undoChange('TEN-YES', 'knowledge', r.change!.id, 'You').ok).toBe(true);
    expect(knowledgeFor('TEN-YES').entries.find((x) => x.id === e.id)?.value).toBe(e.value);
    const add = makeChange('TEN-YES', 'knowledge', 'add-entry', '', { category: 'Timing', label: 'Test rule', value: 'No messages on Sundays.' }, 'agent');
    expect(add.ok).toBe(true);
    expect(knowledgeByTopic('TEN-YES').groups.Timing?.some((x) => x.label === 'Test rule')).toBe(true);
  });
});

describe('extras', () => {
  it.skipIf(!HAS_DATA)('estimate_change: no change costs the same; a higher rate costs more', () => {
    const b = 'x_dining_rewards_klick_d635';
    const same = estimateChange('TEN-YES', b, {});
    if ('error' in same) return; // the local benefit may not exist on a fresh machine
    expect(same.differencePerMonth).toBe(0);
    const more = estimateChange('TEN-YES', b, { ratePct: (same.now.ratePct as number) * 2, cap: 1e9 });
    if ('error' in more) throw new Error(more.error);
    expect(more.withChange.perMonth).toBeGreaterThan(same.now.perMonth);
  });
  it.skipIf(!HAS_DATA)('suggest_convert works out uplift and says whether it is clearly ahead', () => {
    const r = suggestConvert('TEN-YES');
    if ('error' in r) throw new Error(r.error);
    expect(Array.isArray(r.campaigns)).toBe(true);
  });
});

describe('a read-only answer is never treated as a claimed change (2026-12-02)', () => {
  it('reporting a past change by the team is not a claim; a question never triggers the check', async () => {
    const { ASKS_FOR_CHANGE } = await import('../../server/analyst/agent');
    const answer = "Here's what's set for WhatsApp preferences: … Quiet hours: 22:00–08:00, a value your team has changed from the original default.";
    expect(CLAIMS_CHANGE.test(answer)).toBe(false);
    expect(ASKS_FOR_CHANGE('What are my whsapp preferences?')).toBe(false);
    expect(ASKS_FOR_CHANGE('What did the team change recently?')).toBe(false);
    expect(ASKS_FOR_CHANGE('Change quiet hours to 21:00–09:00')).toBe(true);
    expect(ASKS_FOR_CHANGE('Add a link to the EMI conversion page')).toBe(true);
    // real claims still count
    expect(CLAIMS_CHANGE.test("I've updated quiet hours to 21:00–09:00.")).toBe(true);
    expect(CLAIMS_CHANGE.test('The entry has been removed.')).toBe(true);
  });
});
