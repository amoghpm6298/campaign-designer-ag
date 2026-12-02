// Voice to text for every chat box: the browser shows live words while you speak (its own speech recognition), then
// sends the recording here, and Groq's Whisper writes the accurate transcript, which replaces the live words.
//
// Claude has no audio input, so this one step uses Groq. The key (GROQ_API_KEY) is read here only, never sent to the
// browser or logged. Only the speaker's voice goes to Groq: no customer data.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveTenant } from './tenants';
import { logosFor, shortLogoName } from './logos';
import { incentivesFor } from './incentives';

const GROQ = 'https://api.groq.com/openai/v1/audio/transcriptions';
export const TRANSCRIBE_MODEL = 'whisper-large-v3-turbo';
/** Groq accepts up to 25 MB; a minute of browser audio (opus) is well under 1 MB. */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

/** The key, from the environment or (added after the server started) the .env file. */
function groqKey(): string | null {
  if (process.env.GROQ_API_KEY?.trim()) return process.env.GROQ_API_KEY.trim();
  const f = resolve(process.cwd(), '.env');
  if (!existsSync(f)) return null;
  const line = readFileSync(f, 'utf8')
    .split('\n')
    .find((l) => l.startsWith('GROQ_API_KEY='));
  const v = line?.slice('GROQ_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
  if (v) process.env.GROQ_API_KEY = v;
  return v || null;
}
export const hasTranscription = () => !!groqKey();

/**
 * Words Whisper should spell the bank's way: card names, offer names, and the terms the team uses. Whisper takes a
 * short "prompt" of vocabulary (at most ~224 tokens), so this is kept brief.
 */
export function vocabularyFor(tenantId: string): string {
  const t = resolveTenant(tenantId);
  const cards = t ? logosFor(t).map((l) => shortLogoName(l.name)) : [];
  const offers = t ? incentivesFor(t).slice(0, 12).map((i) => i.label) : [];
  const words = [...new Set([...cards, ...offers, 'EMI', 'cashback', 'take-up', 'lakh', 'crore', 'opt-in', 'flow', 'campaign', 'dashboard', 'Smart Engage', 'Hyperface'])];
  return words.join(', ').slice(0, 600);
}

/** The transcript of one recording. Throws a plain-words error the box can show. */
export async function transcribe(audio: Buffer, mime: string, tenantId: string): Promise<string> {
  const key = groqKey();
  if (!key) throw new Error('Voice transcription is not set up on this server.');
  if (!audio.length) throw new Error('No audio came through. Try again.');
  if (audio.length > MAX_AUDIO_BYTES) throw new Error('That recording is too long. Keep it under a few minutes.');
  const ext = /ogg/.test(mime) ? 'ogg' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: mime || 'audio/webm' }), `speech.${ext}`);
  form.append('model', TRANSCRIBE_MODEL);
  form.append('language', 'en');
  form.append('temperature', '0');
  form.append('response_format', 'json');
  form.append('prompt', `A bank's card team talking about ${vocabularyFor(tenantId)}.`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(GROQ, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: controller.signal });
    if (!res.ok) {
      // The status only: the body can echo request details.
      throw new Error(res.status === 401 ? 'Voice transcription is not set up correctly (the key was refused).' : `Transcription failed (${res.status}). Your words from the browser are kept.`);
    }
    const body = (await res.json()) as { text?: string };
    return (body.text ?? '').trim();
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error('Transcription took too long. Your words from the browser are kept.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
