// Pages open on what they last showed (Nimit, 2026-12-03: "when I come back I see the loading state again… bad when
// recording a demo"). Every page's GET answer is kept here, in memory and in the browser's localStorage (so a reload, or
// reopening the site later, is instant too; dropped after an hour). Coming back, the page draws the kept answer at once and the fresh one replaces it quietly when it
// arrives, only if it changed. A loading state shows only the very first time.
import { apiUrl } from './api';

const mem = new Map<string, { json: string; value: unknown; at: number }>();
const KEY = 'se2:get:';
const AT = 'se2:at:';
/**
 * A kept answer older than this is dropped, not shown (Nimit, 2026-12-03: "with a timeout", and reopening the site an
 * hour later should still open at once). Kept in localStorage, so it survives closing the tab; a fresh answer always
 * replaces it in the background.
 */
const MAX_AGE_MS = 60 * 60_000; // 1 hour (Nimit, 2026-12-03)
const fresh = (at: number) => Date.now() - at < MAX_AGE_MS;
const MAX_STORED = 1_500_000; // characters; anything bigger stays in memory only

function readStored(path: string): { json: string; value: unknown; at: number } | undefined {
  try {
    const json = localStorage.getItem(KEY + path);
    const at = Number(localStorage.getItem(AT + path));
    if (json == null || !fresh(at)) return undefined;
    const hit = { json, value: JSON.parse(json) as unknown, at };
    mem.set(path, hit);
    return hit;
  } catch {
    return undefined;
  }
}

/** The last good answer for this GET path, if any. */
export function peek<T>(path: string): T | undefined {
  return (kept(path)?.value as T) ?? undefined;
}

/** The kept answer, if it is still young enough to show. */
function kept(path: string) {
  const m = mem.get(path);
  if (m && fresh(m.at)) return m;
  if (m) mem.delete(path);
  return readStored(path);
}

/** Whether a young answer is already kept for this path (the prefetch skips those). */
export function has(path: string): boolean {
  return !!kept(path);
}

function keep(path: string, json: string, value: unknown, persist = true) {
  const at = Date.now();
  mem.set(path, { json, value, at });
  if (!persist || json.length > MAX_STORED) return;
  try {
    localStorage.setItem(KEY + path, json);
    localStorage.setItem(AT + path, String(at));
  } catch {
    // Full (about 5 MB per site): drop the oldest half of what this cache kept, then try once more.
    try {
      const ours = Object.keys(localStorage).filter((k) => k.startsWith(AT)).sort((a, b) => Number(localStorage.getItem(a)) - Number(localStorage.getItem(b)));
      for (const k of ours.slice(0, Math.ceil(ours.length / 2))) {
        localStorage.removeItem(k);
        localStorage.removeItem(KEY + k.slice(AT.length));
      }
      localStorage.setItem(KEY + path, json);
      localStorage.setItem(AT + path, String(at));
    } catch {
      /* still full or blocked: memory still works for this visit */
    }
    /* storage full or blocked: memory still works for this visit */
  }
}

/** Keeps an answer fetched some other way (a POST that only reads), under a name of the caller's choosing. */
export function remember(path: string, value: unknown) {
  keep(path, JSON.stringify(value), value);
}

/** Fetches a GET path; a good answer is kept for next time. An error answer is returned but never kept. */
/** `persist: false` keeps it in memory only (the prefetch's item pages: too big to keep them all in storage). */
export async function getFresh<T>(path: string, timeoutMs?: number, persist = true): Promise<T> {
  const res = await fetch(apiUrl(path), timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : undefined);
  const json = await res.text();
  const value = JSON.parse(json) as T;
  const bad = !res.ok || (value && typeof value === 'object' && 'error' in (value as object) && (value as { error?: unknown }).error);
  if (!bad) keep(path, json, value, persist);
  return value;
}

/**
 * Show the kept answer now (if there is one), then the fresh one when it arrives and differs.
 * Returns whether a kept answer was shown, so the caller skips its loading state. `onError` runs only when nothing
 * could be shown at all.
 */
export function load<T>(path: string, show: (v: T) => void, onError?: () => void): { cached: boolean; cancel: () => void } {
  let live = true;
  const before = kept(path);
  if (before) show(before.value as T);
  getFresh<T>(path)
    .then((v) => {
      if (!live) return;
      if (!before || mem.get(path)?.json !== before.json) show(v);
    })
    .catch(() => {
      if (live && !before) onError?.();
    });
  return {
    cached: !!before,
    cancel: () => {
      live = false;
    },
  };
}
