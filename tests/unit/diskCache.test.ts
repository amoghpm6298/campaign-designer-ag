// Slow first-time numbers kept on disk with the data file's stamp (2026-12-02: deploys froze the app for a minute while
// the warm-up recomputed them). Computed once, read back after a restart, computed again when the data file changes.
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'cd-cache-'));
const wh = mkdtempSync(join(tmpdir(), 'cd-wh-'));
process.env.CACHE_DIR = dir;
process.env.WAREHOUSE_DIR = wh;
writeFileSync(join(wh, 'demo.db'), 'x');
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(wh, { recursive: true, force: true });
});

describe('diskCached', () => {
  it('computes once, reads back from disk in a fresh run, and recomputes when the data changes', async () => {
    let calls = 0;
    const { diskCached } = await import('../../server/diskCache');
    expect(diskCached('demo', 'holders', () => (calls++, [1, 2]))).toEqual([1, 2]);
    expect(diskCached('demo', 'holders', () => (calls++, [9]))).toEqual([1, 2]);
    expect(calls).toBe(1);
    // a fresh server: nothing in memory, the file on disk answers
    const { vi } = await import('vitest');
    vi.resetModules();
    const fresh = await import('../../server/diskCache');
    expect(fresh.diskCached('demo', 'holders', () => (calls++, [9]))).toEqual([1, 2]);
    expect(calls).toBe(1);
    // the bank's data changes: computed afresh
    writeFileSync(join(wh, 'demo.db'), 'xy');
    utimesSync(join(wh, 'demo.db'), new Date(), new Date(Date.now() + 5000));
    expect(fresh.diskCached('demo', 'holders', () => (calls++, [3]))).toEqual([3]);
    expect(calls).toBe(2);
  });
});
