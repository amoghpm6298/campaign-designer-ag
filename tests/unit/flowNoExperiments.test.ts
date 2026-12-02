// Flows don't experiment (Nimit, 2026-12-02): experiments and control groups belong to campaigns; a flow runs what a
// campaign proved. The designer's tools refuse both on a flow; a campaign keeps them; converting a campaign into a
// flow drops its control groups and asks the designer to settle its experiments.
import { describe, expect, it } from 'vitest';
import { editJourney, hasExperiment, initialState, updateCampaign, upsertBucket } from '../../server/agent/state';
import { conversionBrief } from '../../server/convertToFlow';
import { systemPrompt } from '../../server/agent/prompt';
import { toolsFor } from '../../server/agent/tools';
import type { AgentState } from '../../server/agent/types';
import type { BpStep } from '../../server/blueprint';

const send = (name: string) => ({ kind: 'send', name, objective: ['spend'], stage: 'first-touch', describe: name, channelPreference: ['whatsapp'] }) as unknown as BpStep;
const experiment = { kind: 'experiment', label: 'Offer or not', tests: 'wording', arms: [{ label: 'A', pct: 50, steps: [send('a')] }, { label: 'B', pct: 50, steps: [send('b')] }] } as unknown as BpStep;
const ofKind = (kind: 'flow' | 'campaign'): AgentState => {
  const s = initialState();
  return { ...s, campaign: { ...s.campaign, kind, membership: kind === 'flow' ? { type: 'open', refresh: 'weekly' } : { type: 'locked' } } as AgentState['campaign'] };
};

describe('a flow has no experiments and no control group', () => {
  it('finds an experiment anywhere in a journey', () => {
    expect(hasExperiment([send('x')])).toBe(false);
    expect(hasExperiment([send('x'), experiment])).toBe(true);
    expect(hasExperiment([{ kind: 'branch', label: 'b', paths: [{ label: 'p', steps: [experiment] }], otherwise: [] } as unknown as BpStep])).toBe(true);
  });

  it('a flow refuses an experiment step and a control group; a campaign takes both', () => {
    const flow = ofKind('flow');
    expect(upsertBucket(flow, { id: 'b1', name: 'B1', journey: [experiment] }).error).toMatch(/a flow has no experiments/);
    expect(upsertBucket(flow, { id: 'b1', name: 'B1', holdoutPct: 10, journey: [send('x')] }).error).toMatch(/a flow has no control group/);
    const ok = upsertBucket(flow, { id: 'b1', name: 'B1', journey: [send('x')] });
    expect(ok.error).toBeUndefined();
    expect(ok.bucket?.holdoutPct).toBeUndefined();
    // adding an experiment to an existing flow journey is refused too, and so is one in "everyone else"
    expect(editJourney(ok.state, 'b1', [{ op: 'insert_after', path: '0', step: experiment }]).error).toMatch(/a flow has no experiments/);
    expect(updateCampaign(ok.state, { everyoneElse: { approach: 'journey', journey: [experiment] } }).error).toMatch(/a flow has no experiments/);

    const camp = ofKind('campaign');
    const c = upsertBucket(camp, { id: 'b1', name: 'B1', holdoutPct: 10, journey: [send('x'), experiment] });
    expect(c.error).toBeUndefined();
    expect(c.bucket?.holdoutPct).toBe(10);
  });

  it("the flow designer never reads about experiments or control groups, beyond its one rule; the campaign designer has them in its own section", () => {
    // everything the flow designer receives, for every bank setup: its instructions and every tool
    for (const w of [true, false])
      for (const inc of [true, false]) {
        const flowPrompt = systemPrompt(w, inc, 'flow');
        expect(flowPrompt).toMatch(/NO EXPERIMENTS AND NO CONTROL GROUP\. A flow runs what a campaign proved/);
        const rest = flowPrompt.replace(/- NO EXPERIMENTS AND NO CONTROL GROUP\.[^\n]*/, '');
        expect(rest, `prompt w=${w} inc=${inc}`).not.toMatch(/experiment|holdout|control group|A\/B/i);
        const tools = JSON.stringify(toolsFor(w, inc, 'flow'));
        // ("hypothesis" stays: there it means a hunch to check against the data, not an experiment)
        expect(tools, `tools w=${w} inc=${inc}`).not.toMatch(/experiment|holdout|successMetric|"arms"|"tests"/i);
        // a campaign keeps them all
        expect(systemPrompt(w, inc, 'campaign')).toMatch(/## Experiments and control groups[\s\S]*test the lever inside that bucket \(an experiment\)[\s\S]*holdoutPct is 0 unless the manager explicitly asks/);
        expect(systemPrompt(w, inc, 'campaign')).not.toMatch(/NO EXPERIMENTS AND NO CONTROL GROUP/);
        expect(JSON.stringify(toolsFor(w, inc, 'campaign'))).toMatch(/"experiment"[\s\S]*holdoutPct/);
      }
  });

  it('converting a campaign with experiments asks the designer to keep the winning version', () => {
    expect(conversionBrief('Diwali push', '', true)).toMatch(/keep the version that won[\s\S]*remove the experiment/);
    expect(conversionBrief('Diwali push', '', false)).not.toMatch(/experiment/);
  });
});
