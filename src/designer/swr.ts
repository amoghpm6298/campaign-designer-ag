// Pages open on what they last showed (Nimit, 2026-12-03: "when I come back I see the loading state again… bad when
// recording a demo"). Every page's GET answer is kept here, in memory and in this tab's sessionStorage (so a reload is
// instant too). Coming back, the page draws the kept answer at once and the fresh one replaces it quietly when it
// arrives, only if it changed. A loading state shows only the very first time.
import { apiUrl } from './api';

const mem = new Map<string, { json: string; value: unknown }>();
const KEY = 'se2:get:';
const MAX_STORED = 1_500_000; // characters; anything bigger stays in memory only

function readStored(path: string): { json: string; value: unknown } | undefined {
  try {
    const json = sessionStorage.getItem(KEY + path);
    if (json == null) return undefined;
    const hit = { json, value: JSON.parse(json) as unknown };
    mem.set(path, hit);
    return hit;
  } catch {
    return undefined;
  }
}

/** The last good answer for this GET path, if any. */
export function peek<T>(path: string): T | undefined {
  return ((mem.get(path) ?? readStored(path))?.value as T) ?? undefined;
}

function keep(path: string, json: string, value: unknown) {
  mem.set(path, { json, value });
  if (json.length > MAX_STORED) return;
  try {
    sessionStorage.setItem(KEY + path, json);
  } catch {
    /* storage full or blocked: memory still works for this visit */
  }
}

/** Keeps an answer fetched some other way (a POST that only reads), under a name of the caller's choosing. */
export function remember(path: string, value: unknown) {
  keep(path, JSON.stringify(value), value);
}

/** Fetches a GET path; a good answer is kept for next time. An error answer is returned but never kept. */
export async function getFresh<T>(path: string): Promise<T> {
  const res = await fetch(apiUrl(path));
  const json = await res.text();
  const value = JSON.parse(json) as T;
  const bad = !res.ok || (value && typeof value === 'object' && 'error' in (value as object) && (value as { error?: unknown }).error);
  if (!bad) keep(path, json, value);
  return value;
}

/**
 * Show the kept answer now (if there is one), then the fresh one when it arrives and differs.
 * Returns whether a kept answer was shown, so the caller skips its loading state. `onError` runs only when nothing
 * could be shown at all.
 */
export function load<T>(path: string, show: (v: T) => void, onError?: () => void): { cached: boolean; cancel: () => void } {
  let live = true;
  const before = mem.get(path) ?? readStored(path);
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
