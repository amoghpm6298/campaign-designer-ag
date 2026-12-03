// The agent's running commentary ("Now let's…") folds away; only the final reply shows (Nimit, 2026-12-03).
import { describe, expect, it } from 'vitest';
import { splitCommentary } from '../../src/designer/v2/ChatPanel';

describe('splitCommentary', () => {
  it('folds the commentary of an old saved turn and keeps the final reply', () => {
    const text = "Now let's build the two buckets with full journeys.\n\nNow let's check offer eligibility for both buckets.\n\nClean build. Now let's write the campaign brief.\n\nAll saved and working. Let's do a final check.\n\nEverything is in place. Here's the flow I've built:\n\n- Bucket A: new cardholders";
    const r = splitCommentary(text);
    expect(r.progress).toHaveLength(4);
    expect(r.reply.startsWith("Everything is in place. Here's the flow")).toBe(true);
  });
  it('leaves a plain reply alone', () => {
    const text = 'Here is what I changed.\n\nThe dormant bucket now waits 3 days.';
    expect(splitCommentary(text)).toEqual({ reply: text, progress: [] });
  });
  it('uses the server split when there is one', () => {
    expect(splitCommentary('Final.', ['Now a'])).toEqual({ reply: 'Final.', progress: ['Now a'] });
  });
});
