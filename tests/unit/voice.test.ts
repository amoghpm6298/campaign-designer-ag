// Voice to text in every chat box (Nimit, 2026-12-02): the browser shows live words while you speak, stops on a
// pause, and Groq's Whisper writes the accurate transcript (Claude has no audio input). Since 2026-12-04 a chat box sends
// what was said once the transcript is back (its onDone); the mic itself never submits a form.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TRANSCRIBE_MODEL, transcribe, vocabularyFor } from '../../server/transcribe';

const src = (f: string) => readFileSync(join(__dirname, '../..', f), 'utf8');

describe('voice to text', () => {
  it('every chat box has the mic', () => {
    for (const f of ['src/designer/analyst/AgentSidebar.tsx', 'src/designer/offers/OfferChat.tsx', 'src/designer/v2/ChatPanel.tsx', 'src/designer/v2/IntentModal.tsx', 'src/designer/offers/OfferTypeModal.tsx']) {
      expect(src(f), f).toMatch(/<MicButton\s/);
    }
  });

  it("the mic stops on a pause, keeps the browser's words if the transcript fails, and only sends through its chat box", () => {
    const mic = src('src/designer/voice/MicButton.tsx');
    expect(mic).toMatch(/const QUIET_MS = 1500/);
    expect(mic).toMatch(/rec\.lang = 'en-IN'/);
    expect(mic).toMatch(/if \(live\) onChange\(join\(base, live\)\)/);
    expect(mic).not.toMatch(/requestSubmit|onSend|submit\(/);
    // Sends only on a transcript that came back, never on the browser's live words alone.
    expect(mic).toMatch(/if \(onDone && said\)/);
    for (const f of ['src/designer/analyst/AgentSidebar.tsx', 'src/designer/offers/OfferChat.tsx', 'src/designer/v2/ChatPanel.tsx']) expect(src(f), f).toMatch(/onDone=/);
  });

  it('Whisper is told the bank\'s words, so card and offer names come back spelled right', () => {
    expect(TRANSCRIBE_MODEL).toBe('whisper-large-v3-turbo');
    const v = vocabularyFor('TEN-YES');
    expect(v).toMatch(/KLICK/);
    expect(v).toMatch(/lakh/);
    expect(v.length).toBeLessThanOrEqual(600);
  });

  it('refuses an empty recording before calling anyone', async () => {
    const key = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = key || 'test-key';
    await expect(transcribe(Buffer.alloc(0), 'audio/webm', 'TEN-YES')).rejects.toThrow(/No audio came through/);
    if (!key) delete process.env.GROQ_API_KEY;
  });

  it('the key is read on the server only', () => {
    for (const f of ['src/designer/voice/MicButton.tsx']) expect(src(f)).not.toMatch(/GROQ|groq\.com/);
  });
});
