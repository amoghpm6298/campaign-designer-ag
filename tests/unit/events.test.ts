// The bank's event library, and journeys and campaigns that start on an event (Nimit, 2026-12-02). An event is what a
// customer does beyond account-level data (app, applications, cards, payments, security, support, replies) plus their
// transactions. Account-level facts stay data: a goal or a wait, never what starts a journey.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIBRARY, eventsFor, findEvent, outcomeCategories, usableEventCategories } from '../../server/eventLibrary';
import { makeChange, undoChange, versionsOf } from '../../server/analyst/changes';
import { runTool } from '../../server/agentTools';
import { eventEntry, runToolCall, type ToolEnv } from '../../server/agent/tools';
import { initialState, updateCampaign, upsertBucket } from '../../server/agent/state';
import { planToBlueprint } from '../../server/agent/compile';
import { buildFromBlueprint, type BpStep } from '../../server/blueprint';
import { resolveTenant } from '../../server/tenants';
import { analystPrompt } from '../../server/analyst/prompt';
import { TOOLSETS } from '../../server/analyst/agent';
import { MCP_TOOLS } from '../../server/mcp/tools';
import { systemPrompt } from '../../server/agent/prompt';

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
beforeAll(() => {
  process.env.EVENTS_DIR = tmp('cd-ev-');
  process.env.CHANGES_DIR = tmp('cd-chg-');
  process.env.CAMPAIGN_DIR = tmp('cd-camp-');
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const YES = 'TEN-YES';
const send = (name: string): BpStep => ({ kind: 'send', name, objective: ['spend'], stage: 'first-touch', describe: name, channelPreference: ['WHATSAPP'] }) as unknown as BpStep;

describe('the event library', () => {
  it('holds what customers do and their transactions; account-level facts stay outcomes from data', () => {
    const names = eventsFor(YES).map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(['App Login', 'Personal Loan Application Abandoned', 'FD Booking Abandoned', 'Card Declined', 'Autopay Bounced', 'Transaction', 'Debit Card Transaction', 'Replied']));
    // never generic (Nimit, 2026-12-02: "events have to be absolutely contextual")
    for (const generic of ['Application Started', 'Application Abandoned', 'App Page Viewed']) expect(names).not.toContain(generic);
    for (const notAnEvent of ['Salary Credited', 'Account Opened', 'Mandate Set Up', 'Card Activated', 'Debit Card Activated']) expect(names).not.toContain(notAnEvent);
    // ...but those are still goals, measured from the bank's data
    const outcomes = Object.values(outcomeCategories(YES)).flat();
    expect(outcomes).toEqual(expect.arrayContaining(['Salary Credited', 'Card Activated', 'Debit Card Activated']));
    expect(outcomes).not.toContain('Card Declined');
    const usable = usableEventCategories(YES);
    expect(usable['Application Events'].events).toContain('Personal Loan Application Abandoned');
    expect(usable['Account Events'].events).toContain('Salary Credited');
    // every event has a meaning and unique key and name
    expect(new Set(LIBRARY.map((e) => e.key)).size).toBe(LIBRARY.length);
    expect(new Set(LIBRARY.map((e) => e.name)).size).toBe(LIBRARY.length);
    // each says what happened, exactly when it fires, and what a journey does with it
    for (const e of LIBRARY) {
      expect(e.description, e.name).toMatch(/\.$/);
      expect(e.fires, e.name).toBeTruthy();
      expect(e.useFor, e.name).toBeTruthy();
    }
    expect(findEvent(YES, 'Personal Loan Application Abandoned')?.attributes.map((a) => a.name)).toEqual(['step', 'amount requested', 'tenure', 'pre-approved', 'minutes spent']);
  });

  it('the Events agent adds, edits and retires events, live, with undo; nothing is ever removed', () => {
    const add = makeChange(YES, 'events', 'create', '', { name: 'Statement Downloaded', category: 'App Events', description: 'The customer downloaded a statement.', fires: 'When the download finishes.', useFor: 'Offer EMI on a large bill.', attributes: [{ name: 'format', type: 'text', values: ['PDF', 'CSV'] }] }, 't');
    expect(add.ok).toBe(true);
    expect(findEvent(YES, 'statement downloaded')?.attributes[0].values).toEqual(['PDF', 'CSV']);
    // other banks don't get it
    expect(findEvent('TEN-IBL', 'Statement Downloaded')).toBeUndefined();
    expect(makeChange(YES, 'events', 'create', '', { name: 'App Login', category: 'App Events', description: 'x.' }, 't').error).toMatch(/already in the library/);
    expect(makeChange(YES, 'events', 'create', '', { name: 'Bad', category: 'Misc', description: 'x.', fires: 'x', useFor: 'x' }, 't').error).toMatch(/ends in "Events"/);
    expect(makeChange(YES, 'events', 'create', '', { name: 'Page Viewed', category: 'App Events', description: 'x.' }, 't').error).toMatch(/exactly when[\s\S]*what a journey would do[\s\S]*too general/);
    const e = makeChange(YES, 'events', 'edit', 'statement_downloaded', { description: 'A statement was downloaded from the app.' }, 't');
    expect(e.change?.summary).toBe('Changed description');
    expect(makeChange(YES, 'events', 'retire', 'statement_downloaded', {}, 't').change?.summary).toBe('Retired');
    expect(makeChange(YES, 'events', 'delete', 'statement_downloaded', {}, 't').error).toMatch(/never removed/);
    expect(undoChange(YES, 'events', 'last', 't').ok).toBe(true);
    expect(findEvent(YES, 'Statement Downloaded')?.status).toBeUndefined();
    expect(versionsOf(YES, 'events', 'statement_downloaded').length).toBeGreaterThanOrEqual(4);
    expect(TOOLSETS.events).toEqual(expect.arrayContaining(['make_change', 'undo_change', 'run_sql_query']));
    expect(analystPrompt('events', null, 'YES')).toMatch(/This tab: Events[\s\S]*not events: they flow in as the bank's data/);
  });

  it('the designer looks up the bank\'s events, with meanings and attributes, apart from data outcomes', () => {
    const r = runTool('list_event_types', {}, { tenant: resolveTenant(YES)! }) as { result: Record<string, { events?: { name: string; attributes: unknown[] }[]; outcomesFromData?: string[] }>; summary: string };
    expect(r.result['Application Events'].events!.map((e) => e.name)).toContain('Personal Loan Application Abandoned');
    expect(r.result['Account Events'].outcomesFromData).toContain('Salary Credited');
    expect(r.result['Account Events'].events).toBeUndefined();
    expect(r.summary).toMatch(/events in the bank's library, \d+ outcomes from its data/);
  });
});

describe('a journey or campaign that starts on an event', () => {
  it('checks the event and its filters against the library', () => {
    expect(eventEntry(YES, { event: 'personal loan application abandoned', where: [{ attribute: 'step', operator: 'is', value: 'Document upload' }] })).toEqual({
      entry: { kind: 'event', eventCategory: 'Application Events', eventType: 'Personal Loan Application Abandoned', where: [{ attribute: 'step', operator: 'is', value: 'Document upload' }] },
    });
    expect('error' in eventEntry(YES, { event: 'Salary Credited' }) && (eventEntry(YES, { event: 'Salary Credited' }) as { error: string }).error).toMatch(/not in the bank's event library[\s\S]*use an audience entry/);
    expect((eventEntry(YES, { event: 'Personal Loan Application Abandoned', where: [{ attribute: 'step', operator: 'is', value: 'Payment' }] }) as { error: string }).error).toMatch(/takes Eligibility check/);
    expect((eventEntry(YES, { event: 'Personal Loan Application Abandoned', where: [{ attribute: 'colour', operator: 'is', value: 'x' }] }) as { error: string }).error).toMatch(/no attribute "colour"/);
    expect((eventEntry(YES, { event: 'Personal Loan Application Abandoned', where: [{ attribute: 'step', operator: 'at least', value: 3 }] }) as { error: string }).error).toMatch(/not a number/);
    expect(eventEntry(YES, { event: 'Card Declined', where: [{ attribute: 'amount', operator: 'at least', value: '5000' }] })).toMatchObject({ entry: { where: [{ value: 5000 }] } });
  });

  it('is saved by the designer, compiles to an event entry with no refresh, and builds', () => {
    const env: ToolEnv = { tenant: resolveTenant(YES)!, availableChannels: ['WHATSAPP', 'SMS', 'EMAIL'] as never, goalStatement: 'x', sessionId: 'ev-test', lookupCache: new Map() };
    let s = { ...initialState() };
    s = { ...s, campaign: { ...s.campaign, kind: 'flow', membership: { type: 'open', refresh: 'weekly' } } as typeof s.campaign };
    const bad = runToolCall('create_campaign', { name: 'Loan nudge', entry: { event: 'Salary Credited' } }, s, env);
    expect(bad.ok).toBe(false);
    const ok = runToolCall('create_campaign', { name: 'Loan nudge', scope: { all: true }, entry: { event: 'Personal Loan Application Abandoned', where: [{ attribute: 'amount requested', operator: 'at least', value: 200000 }] }, goal: { eventCategory: 'Application Events', eventType: 'Personal Loan Application Submitted' } }, s, env);
    expect(ok.ok).toBe(true);
    expect(ok.state.campaign.entry).toMatchObject({ kind: 'event', eventType: 'Personal Loan Application Abandoned', where: [{ value: 200000 }] });
    s = upsertBucket(ok.state, { id: 'all', name: 'Everyone who left', priority: 1, rule: [{ entity: 'Customer', conditions: [] }], journey: [send('Pick up where you left off')] } as never).state;
    const { blueprint } = planToBlueprint(s.campaign);
    expect(blueprint!.entry).toEqual({ kind: 'event', eventCategory: 'Application Events', eventType: 'Personal Loan Application Abandoned' });
    const built = buildFromBlueprint(blueprint!, { availableChannels: ['WHATSAPP', 'SMS'] as never, templateLibraryAccess: 'synthetic-demo', events: usableEventCategories(YES) });
    const entry = (Object.values(built.graph.nodes) as { type: string; _config?: { eventType?: string } }[]).find((n) => n.type === 'ENTRY_EVENT');
    expect(entry?._config?.eventType).toBe('Personal Loan Application Abandoned');
    expect(built.issues.filter((i) => i.path === 'entry')).toEqual([]);
  });

  it('an audience entry still works exactly as before', () => {
    const s = updateCampaign(initialState(), { entry: { entity: 'Customer' } }).state;
    expect(s.campaign.entry).toEqual({ kind: 'audience', entity: 'Customer' });
  });

  it('the designer is told when to start on an event, for journeys and campaigns; the MCP lists the events', () => {
    expect(systemPrompt(true, true, 'flow')).toMatch(/WHEN THE MOMENT IS AN EVENT THE BANK SENDS[\s\S]*entry \{event, where\[\]\}[\s\S]*Account-level facts[\s\S]*stay an audience entry/);
    expect(systemPrompt(true, true, 'campaign')).toMatch(/start it on that event: entry \{event, where\[\]\}\. Each customer joins when the event happens between the start and end dates/);
    expect(MCP_TOOLS.map((t) => t.name)).toContain('list_events');
  });
});

describe('fixes from the real-model tests (2026-12-02)', () => {
  it('a yes/no filter is stored as yes or no, whatever words were used', () => {
    expect(eventEntry(YES, { event: 'EMI Offers Viewed', where: [{ attribute: 'converted on the page', operator: 'is', value: 'No' }] })).toMatchObject({ entry: { where: [{ value: 'no' }] } });
    expect(eventEntry(YES, { event: 'EMI Offers Viewed', where: [{ attribute: 'converted on the page', operator: 'is', value: 'true' }] })).toMatchObject({ entry: { where: [{ value: 'yes' }] } });
    expect((eventEntry(YES, { event: 'EMI Offers Viewed', where: [{ attribute: 'converted on the page', operator: 'is', value: 'maybe' }] }) as { error: string }).error).toMatch(/yes or no/);
  });
  it('library events carry no "proposed" warning; account outcomes still do', () => {
    const r = runTool('list_event_types', {}, { tenant: resolveTenant(YES)! }) as { result: Record<string, { status: string; statusNote?: string }> };
    expect(r.result['App Events'].statusNote).toBeUndefined();
    expect(r.result['Payment Events'].statusNote).toBeUndefined();
    expect(r.result['Account Events'].statusNote).toMatch(/not confirmed as built/);
  });
});
