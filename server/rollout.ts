// Roll out to everyone (Nimit, 2026-12-02): "once convinced, I make it open to all", and "when I say roll out to all
// the flag gets cleared". A journey or campaign in experiment mode (a control group, or an A/B test) becomes one
// version for everyone who qualifies: the designer removes the control groups and keeps each test's winning
// version, changing nothing else so the messages keep their approvals. The Testing flag clears on that save
// (campaignFiles.isTesting). A draft changes in its own chat; a live one is locked, so a changed copy is designed
// as a new draft, the same path as any change to a live item (analyst/agent.ts defaultRequest).
import { copyCampaign, isTesting, loadStores, loadSubmission } from './campaignFiles';
import { ROLLOUT_BRIEF } from '../src/designer/v2/kind';

export { ROLLOUT_BRIEF } from '../src/designer/v2/kind';

export async function rollOut(sessionId: string, tenantId: string): Promise<{ ok: boolean; sessionId?: string; copyOf?: string; name?: string; error?: string }> {
  const { campaign } = loadStores(sessionId);
  if (!campaign) return { ok: false, error: 'Not found.' };
  if (!isTesting(campaign)) return { ok: false, error: 'It has no control group or A/B test: it already reaches everyone who qualifies.' };
  const { startTurn } = await import('./mcp/runner');
  let target = sessionId;
  let name = campaign.name ?? 'Untitled';
  if (loadSubmission(sessionId)) {
    const copy = copyCampaign(sessionId, tenantId, `${name} (for everyone)`);
    target = copy.sessionId;
    name = copy.name;
  }
  const r = startTurn(target, tenantId, { content: ROLLOUT_BRIEF }, { questionMode: 'assume' });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, sessionId: target, name, ...(target !== sessionId ? { copyOf: sessionId } : {}) };
}
