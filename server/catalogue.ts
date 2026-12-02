// The bank's own changes to its product catalogue (Nimit, 2026-12-02: an agent on Accounts & cards that adds, edits,
// retires and removes products). server/logos.json is the lineup the app ships with; this is the layer on top, per
// catalogue (the bank's key in logos.json), at data/catalogue/<key>.json: { "<logo_id>": entry, or null when removed }.
// Every read of the catalogue (logos.ts, productLines.ts) applies it, so a change is live everywhere at once.
// The history (before/after of every change, undo, versions) is the Ops change log (server/analyst/changes.ts).
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logo } from './logos';

const here = dirname(fileURLToPath(import.meta.url));
export const catalogueDir = () => process.env.CATALOGUE_DIR || resolve(here, '../data/catalogue');
const fileOf = (key: string) => {
  if (!/^[a-z0-9_-]{2,40}$/i.test(key)) throw new Error('Not a valid catalogue.');
  return join(catalogueDir(), `${key}.json`);
};

export type Overrides = Record<string, Logo | null>;
let version = 0;
const memo = new Map<string, { v: number; o: Overrides }>();

/** A catalogue's changes (empty when none). */
export function overridesFor(key: string): Overrides {
  const hit = memo.get(key);
  if (hit && hit.v === version) return hit.o;
  let o: Overrides = {};
  try {
    const f = fileOf(key);
    if (existsSync(f)) o = JSON.parse(readFileSync(f, 'utf8')) as Overrides;
  } catch {
    o = {};
  }
  memo.set(key, { v: version, o });
  return o;
}

/** Every catalogue's changes, for looking a product id up across banks (productLines.lineOfId). */
export function allOverrides(): Overrides {
  const out: Overrides = {};
  try {
    for (const f of readdirSync(catalogueDir())) if (f.endsWith('.json')) Object.assign(out, overridesFor(f.replace(/\.json$/, '')));
  } catch {
    /* no changes yet */
  }
  return out;
}

/** A counter that moves on every change, so caches built from the catalogue know to rebuild. */
export const catalogueVersion = () => version;

/** Puts one product into a state: an entry (added or changed) or null (removed). Written atomically. */
export function setCatalogueItem(key: string, id: string, state: Logo | null, shipped: Logo | undefined): void {
  const o = { ...overridesFor(key) };
  // Back to exactly what shipped: no override needed.
  if (state && shipped && JSON.stringify(state) === JSON.stringify(shipped)) delete o[id];
  else if (!state && !shipped) delete o[id];
  else o[id] = state;
  const f = fileOf(key);
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(o, null, 1));
  renameSync(tmp, f);
  version++;
}

/** The shipped list with the bank's changes applied: changed entries replaced, removed ones gone, added ones last. */
export function applyOverrides(shipped: Logo[], o: Overrides): Logo[] {
  const out = shipped.filter((l) => o[l.logo_id] !== null).map((l) => (o[l.logo_id] ? (o[l.logo_id] as Logo) : l));
  for (const [id, l] of Object.entries(o)) if (l && !shipped.some((s) => s.logo_id === id)) out.push(l);
  return out;
}
