// Journeys and campaigns both experiment (Nimit, 2026-12-02, reversing that morning's campaigns-only rule: "journeys
// and campaigns are different, and both need the ability to experiment"). A new journey idea gets a control group
// so it proves itself; an item in experiment mode carries a Testing flag; "Roll out to everyone" removes the control
// groups and keeps each test's winner, and the flag clears.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editJourney, hasExperiment, initialState, updateCampaign, upsertBucket } from '../../server/agent/state';
import { conversionBrief } from '../../server/convertToFlow';
import { systemPrompt } from '../../server/agent/prompt';
import { toolsFor } from '../../server/agent/tools';
import { isTesting, listCampaigns, loadStores, saveCampaignObject } from '../../server/campaignFiles';
import { ROLLOUT_BRIEF } from '../../src/designer/v2/kind';
import { analystPrompt } from '../../server/analyst/prompt';
import type { AgentState } from '../../server/agent/types';
import type { BpStep } from '../../server/blueprint';

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cd-exp-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const send = (name: string) => ({ kind: 'send', name, objective: ['spend'], stage: 'first-touch', describe: name, channelPreference: ['whatsapp'] }) as unknown as BpStep;
const experiment = { kind: 'experiment', label: 'Offer or not', tests: 'wording', arms: [{ label: 'A', pct: 50, steps: [send('a')] }, { label: 'B', pct: 50, steps: [send('b')] }] } as unknown as BpStep;
const ofKind = (kind: 'flow' | 'campaign'): AgentState => {
  const s = initialState();
  return { ...s, campaign: { ...s.campaign, kind, membership: kind === 'flow' ? { type: 'open', refresh: 'weekly' } : { type: 'locked' } } as AgentState['campaign'] };
};

describe('journeys and campaigns both experiment', () => {
  it('finds an experiment anywhere in a path', () => {
    expect(hasExperiment([send('x')])).toBe(false);
    expect(hasExperiment([send('x'), experiment])).toBe(true);
    expect(hasExperiment([{ kind: 'branch', label: 'b', paths: [{ label: 'p', steps: [experiment] }], otherwise: [] } as unknown as BpStep])).toBe(true);
  });

  it('a journey takes an A/B test and a control group, like a campaign', () => {
    for (const kind of ['flow', 'campaign'] as const) {
      const r = upsertBucket(ofKind(kind), { id: 'b1', name: 'B1', holdoutPct: 10, journey: [send('x'), experiment] });
      expect(r.error, kind).toBeUndefined();
      expect(r.bucket?.holdoutPct, kind).toBe(10);
      expect(editJourney(r.state, 'b1', [{ op: 'insert_after', path: '0', step: experiment }]).error, kind).toBeUndefined();
      expect(updateCampaign(r.state, { everyoneElse: { approach: 'journey', journey: [experiment] } }).error, kind).toBeUndefined();
      // both kinds get the full tools, experiment step and holdoutPct included
      expect(JSON.stringify(toolsFor(true, true, kind)), kind).toMatch(/"experiment"[\s\S]*holdoutPct/);
    }
  });

  it('the journey designer suggests a control group for a new idea; the campaign designer only when asked', () => {
    for (const w of [true, false])
      for (const inc of [true, false]) {
        const journey = systemPrompt(w, inc, 'flow');
        expect(journey).not.toMatch(/NO EXPERIMENTS AND NO CONTROL GROUP/);
        expect(journey).toMatch(/A NEW, UNPROVEN JOURNEY: hold back a control group, holdoutPct about 10[\s\S]*converted from a campaign that proved it/);
        expect(journey).toMatch(/test the lever inside that bucket \(an experiment\)/);
        expect(journey).toMatch(/roll it out to everyone/);
        const campaign = systemPrompt(w, inc, 'campaign');
        expect(campaign).toMatch(/## Experiments and control groups[\s\S]*test the lever inside that bucket \(an experiment\)[\s\S]*holdoutPct is 0 unless the manager explicitly asks/);
        expect(campaign).not.toMatch(/A NEW, UNPROVEN JOURNEY/);
      }
    expect(analystPrompt('flows', null, 'YES')).toMatch(/A journey can test, like a campaign[\s\S]*Roll out to everyone/);
  });

  it('an item in experiment mode is saved with a Testing flag; rolling out clears it', () => {
    const r = upsertBucket(ofKind('flow'), { id: 'b1', name: 'B1', holdoutPct: 10, journey: [send('x')] });
    expect(isTesting(r.state.campaign)).toBe(true);
    saveCampaignObject('cd-t1', 'TEN-YES', { ...r.state.campaign, name: 'New idea' }, dir);
    expect(loadStores('cd-t1', dir).campaign?.testing).toBe(true);
    expect(listCampaigns('TEN-YES', dir).find((c) => c.sessionId === 'cd-t1')?.testing).toBe(true);
    // an A/B test alone counts too
    expect(isTesting(upsertBucket(ofKind('campaign'), { id: 'b1', name: 'B1', journey: [experiment] }).state.campaign)).toBe(true);
    // rolled out: no control group, the winner kept as a plain path -> the flag is gone on the next save
    const out = upsertBucket(r.state, { id: 'b1', holdoutPct: 0, journey: [send('winner')] });
    saveCampaignObject('cd-t1', 'TEN-YES', out.state.campaign, dir);
    expect(loadStores('cd-t1', dir).campaign?.testing).toBeUndefined();
    expect(listCampaigns('TEN-YES', dir).find((c) => c.sessionId === 'cd-t1')?.testing).toBeUndefined();
    // what the designer is asked when the manager rolls out
    expect(ROLLOUT_BRIEF).toMatch(/Remove every control group[\s\S]*keep the version that won[\s\S]*Change nothing else/);
  });

  it('converting a proven campaign into a journey settles its experiments', () => {
    expect(conversionBrief('Diwali push', '', true)).toMatch(/keep the version that won[\s\S]*remove the experiment/);
    expect(conversionBrief('Diwali push', '', false)).not.toMatch(/experiment/);
  });
});
