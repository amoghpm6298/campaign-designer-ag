// Voice to text for any chat box. Tap the mic and speak:
// - while you speak, the browser's own speech recognition writes your words into the box as you go (shown lighter);
// - when you pause (about 1.5 s of quiet) it stops by itself, or tap again to stop;
// - the recording goes to the server, Groq's Whisper writes the accurate transcript, and it replaces the live words.
// In a chat box (onDone given) what was said is sent as soon as the transcript is back (Nimit, 2026-12-04); elsewhere
// the words stay in the box. If the transcript can't be had, the live words stay in the box, unsent, to check.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Loader2 } from 'lucide-react';
import { apiUrl } from '../api';
import './voice.css';

type State = 'idle' | 'listening' | 'finishing';
interface SpeechRec {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
const SpeechRecognition = (): (new () => SpeechRec) | null => {
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
const canRecord = () => typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

const QUIET_MS = 1500;
const NOTHING_HEARD_MS = 8000;
const MAX_MS = 120_000;

/** Joins what was in the box before speaking with what was said. */
const join = (base: string, said: string) => (base.trim() ? `${base.replace(/\s+$/, '')} ${said.trim()}` : said.trim());

/** A voice wave: five bars. They sway gently at rest and follow the voice while listening (voice.css). */
function Wave({ size }: { size: number }) {
  // Wider and taller at rest (2026-12-04: the first one was too small to see the motion).
  const bars = [8, 14, 19, 14, 8];
  return (
    <svg width={size + 6} height={size + 4} viewBox="0 0 24 20" aria-hidden="true" className="vx-wave">
      {bars.map((h, i) => (
        <g key={i} className="vx-bar" style={{ ['--i' as string]: i, ['--amp' as string]: [0.7, 1.2, 1.5, 1.1, 0.8][i] }}>
          <rect x={1.6 + i * 4.6} y={10 - h / 2} width={2.6} height={h} rx={1.3} />
        </g>
      ))}
    </svg>
  );
}

export function MicButton({ value, onChange, onDone, tenantId = '', target, disabled = false, size = 16 }: { value: string; onChange: (v: string) => void; onDone?: (v: string) => void; tenantId?: string; target?: RefObject<HTMLTextAreaElement | HTMLInputElement | null>; disabled?: boolean; size?: number }) {
  const [state, setState] = useState<State>('idle');
  const btn = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState('');
  const run = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const latest = useRef(value);
  latest.current = value;

  // Lighter text in the box while the words are still provisional.
  useEffect(() => {
    const el = target?.current;
    if (!el) return;
    el.classList.toggle('vx-live', state !== 'idle');
    el.readOnly = state !== 'idle';
  }, [state, target]);
  useEffect(() => () => run.current?.cancel(), []);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 5000);
    return () => clearTimeout(t);
  }, [note]);

  if (!canRecord() && !SpeechRecognition()) return null;

  const start = async () => {
    setNote('');
    const base = latest.current;
    let live = '';
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      setNote('Allow the microphone for this site in your browser (the icon in the address bar), then try again.');
      return;
    }
    setState('listening');

    // Live words from the browser, if it can.
    const SR = SpeechRecognition();
    let rec: SpeechRec | null = null;
    if (SR) {
      rec = new SR();
      rec.lang = 'en-IN';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e) => {
        let text = '';
        for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
        live = text;
        onChange(join(base, live));
      };
      rec.onerror = () => undefined;
      rec.onend = null;
      try {
        rec.start();
      } catch {
        rec = null;
      }
    }

    // The recording, for the accurate transcript.
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported?.(t));
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);

    // Pause detection: the loudness of the mic, every 100 ms.
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const began = Date.now();
    let heard = false;
    let lastLoud = began;
    let cancelled = false;
    let level = 0;
    const tick = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      const now = Date.now();
      // How loud, for the wave (0 to 1), eased so it moves like a voice rather than flickering.
      const lvl = Math.min(1, rms * 14);
      level = level * 0.5 + lvl * 0.5;
      btn.current?.style.setProperty('--vx-level', level.toFixed(2));
      if (rms > 0.02) {
        heard = true;
        lastLoud = now;
      }
      if ((heard && now - lastLoud > QUIET_MS) || (!heard && now - began > NOTHING_HEARD_MS) || now - began > MAX_MS) stop();
    }, 100);

    const cleanup = () => {
      clearInterval(tick);
      btn.current?.style.removeProperty('--vx-level');
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => undefined);
      run.current = null;
    };
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      try {
        rec?.stop();
      } catch {
        /* already stopped */
      }
      if (recorder.state !== 'inactive') recorder.stop();
      else finish();
    }
    const cancel = () => {
      cancelled = true;
      try {
        rec?.abort();
      } catch {
        /* nothing to stop */
      }
      if (recorder.state !== 'inactive') recorder.stop();
      cleanup();
    };
    const finish = async () => {
      cleanup();
      if (cancelled) return;
      if (!heard) {
        setState('idle');
        onChange(base);
        setNote("Didn't hear anything. Tap the mic and speak.");
        return;
      }
      setState('finishing');
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' });
        const res = await fetch(apiUrl(`/api/transcribe?tenantId=${encodeURIComponent(tenantId)}`), { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
        const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
        if (!res.ok) throw new Error(body.error ?? 'Transcription failed. Your words from the browser are kept.');
        const said = (body.text ?? '').trim() || live;
        const final = said ? join(base, said) : base;
        onChange(final);
        if (onDone && said) {
          setState('idle');
          onDone(final);
          return;
        }
      } catch (e) {
        if (live) onChange(join(base, live));
        setNote((e as Error).message);
      } finally {
        setState('idle');
        target?.current?.focus();
      }
    };
    recorder.onstop = () => void finish();
    recorder.start(250);
    run.current = { stop, cancel };
  };

  const label = state === 'listening' ? (onDone ? 'Stop and send what I said' : 'Stop and use what I said') : state === 'finishing' ? 'Writing it down' : 'Speak instead of typing';
  return (
    <span className="vx-wrap">
      <button
        ref={btn}
        type="button"
        className={`vx-mic ${state}`}
        onClick={() => (state === 'idle' ? void start() : state === 'listening' ? run.current?.stop() : undefined)}
        disabled={disabled || state === 'finishing'}
        aria-label={label}
        aria-pressed={state === 'listening'}
        title={state === 'idle' ? label : undefined}
      >
        {state === 'finishing' ? <Loader2 size={size} className="vx-spin" /> : <Wave size={size} />}
      </button>
      {state === 'listening' && (
        <span className="vx-status live" role="status">
          <span className="vx-dot" aria-hidden="true" />
          {onDone ? 'Listening. Pause, or tap the mic, to send.' : 'Listening. Pause, or tap the mic, to finish.'}
        </span>
      )}
      {state === 'finishing' && (
        <span className="vx-status live" role="status">
          <Loader2 size={13} className="vx-spin" aria-hidden="true" />
          {onDone ? 'Writing it down, then sending…' : 'Writing it down…'}
        </span>
      )}
      {note && state === 'idle' && (
        <span className="vx-status note" role="alert">
          {note}
        </span>
      )}
    </span>
  );
}
