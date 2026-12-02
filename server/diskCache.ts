// Slow first-time numbers from a bank's data, kept on disk (Nimit, 2026-12-02: "why so much latency"). Every warehouse
// query runs synchronously and holds up the whole server, and every deploy restarts it: the warm-up then recomputed
// holder counts, signal values, field samples and event counts, and the app answered nothing for about a minute.
// Each value is saved under data/cache/<bank>/<name>.json with the data file's size and time, so a restart reads it back
// in milliseconds, and a changed data file (a new export, scripts/add-events.mjs) makes it compute afresh.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { warehousePath } from './warehouse';

const here = dirname(fileURLToPath(import.meta.url));
const cacheDir = () => process.env.CACHE_DIR || resolve(here, '../data/cache');
const memo = new Map<string, { stamp: string; value: unknown }>();

/** Which version of the bank's data this is: its file's size and last change. */
function stampOf(bank: string): string {
  try {
    const s = statSync(warehousePath(bank));
    return `${s.size}:${Math.round(s.mtimeMs)}`;
  } catch {
    return 'none';
  }
}

/** The cached value for this bank's data, or `compute()` once (then kept in memory and on disk). */
export function diskCached<T>(bank: string, name: string, compute: () => T): T {
  if (!/^[a-z0-9_-]{1,40}$/i.test(bank) || !/^[a-z0-9_.:-]{1,80}$/i.test(name)) return compute();
  const stamp = stampOf(bank);
  const key = `${bank}/${name}`;
  const hit = memo.get(key);
  if (hit && hit.stamp === stamp) return hit.value as T;
  const file = join(cacheDir(), bank, `${name.replace(/:/g, '_')}.json`);
  try {
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { stamp: string; value: T };
      if (saved.stamp === stamp) {
        memo.set(key, { stamp, value: saved.value });
        return saved.value;
      }
    }
  } catch {
    /* unreadable: compute it again */
  }
  const value = compute();
  memo.set(key, { stamp, value });
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ stamp, value }));
    renameSync(tmp, file);
  } catch {
    /* the memory copy still works for this run */
  }
  return value;
}
