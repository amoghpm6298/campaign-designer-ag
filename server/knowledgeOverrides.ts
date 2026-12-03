// The bank's changes to the Knowledge Base, on the server (one file per bank), so the whole team and every designer
// run share them. Same shape as before, when they lived in each browser (src/designer/knowledgeStore.ts): the seed
// is recomputed on every read and these changes are applied on top.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedKnowledgeBase } from './knowledge';
import type { KnowledgeBase, KnowledgeEntry } from '../src/designer/types';
import { applyOverrides, emptyOverrides, type KnowledgeOverrides } from '../src/designer/knowledgeStore';

const here = dirname(fileURLToPath(import.meta.url));
export const knowledgeDir = () => process.env.KNOWLEDGE_DIR || resolve(here, '../data/knowledge');
const fileFor = (tenantId: string) => {
  if (!/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid bank id.');
  return join(knowledgeDir(), `${tenantId}.json`);
};

/** The bank's changes, or none yet (`exists` false: nothing was ever saved for this bank). */
export function readOverrides(tenantId: string): { overrides: KnowledgeOverrides; exists: boolean } {
  const f = fileFor(tenantId);
  if (!existsSync(f)) return { overrides: emptyOverrides(), exists: false };
  try {
    return { overrides: { ...emptyOverrides(), ...(JSON.parse(readFileSync(f, 'utf8')) as KnowledgeOverrides) }, exists: true };
  } catch {
    return { overrides: emptyOverrides(), exists: true };
  }
}

export function writeOverrides(tenantId: string, o: KnowledgeOverrides): void {
  const f = fileFor(tenantId);
  mkdirSync(dirname(f), { recursive: true });
  const clean: KnowledgeOverrides = { overrides: o.overrides ?? {}, added: o.added ?? [], hidden: o.hidden ?? [], documents: o.documents ?? [], off: o.off ?? [] };
  writeFileSync(`${f}.tmp`, JSON.stringify(clean));
  renameSync(`${f}.tmp`, f);
}

/** The Knowledge Base as the designer reads it for this bank: the seed with the bank's changes. */
export function knowledgeFor(tenantId: string): KnowledgeBase {
  return applyOverrides(seedKnowledgeBase() as KnowledgeBase, readOverrides(tenantId).overrides);
}

/** One entry as it is now (null if removed or unknown). */
export const entryOf = (tenantId: string, id: string): KnowledgeEntry | null => knowledgeFor(tenantId).entries.find((e) => e.id === id) ?? null;

const now = () => new Date().toISOString();
export const isAdded = (o: KnowledgeOverrides, id: string) => o.added.some((e) => e.id === id);

/**
 * Puts one entry into the given state: `entry` null removes it (a seeded entry is hidden, an added one deleted);
 * otherwise a seeded entry's value is overridden (or, if it equals the seed, the override is dropped) and an added
 * entry is written in place. Used by edits, undo and restore alike.
 */
export function setEntry(tenantId: string, id: string, entry: (Pick<KnowledgeEntry, 'category' | 'label' | 'value'> & { kind?: KnowledgeEntry['kind'] }) | null): void {
  const { overrides: o } = readOverrides(tenantId);
  const seed = (seedKnowledgeBase() as KnowledgeBase).entries.find((e) => e.id === id);
  const next: KnowledgeOverrides = { ...o, overrides: { ...o.overrides }, added: [...o.added], hidden: [...o.hidden] };
  if (!entry) {
    if (seed) next.hidden = [...new Set([...next.hidden, id])];
    next.added = next.added.filter((e) => e.id !== id);
    delete next.overrides[id];
  } else if (seed) {
    next.hidden = next.hidden.filter((h) => h !== id);
    if (entry.value === seed.value) delete next.overrides[id];
    else next.overrides[id] = { value: entry.value, editedAt: now() };
  } else {
    const prev = next.added.find((e) => e.id === id);
    const rest = next.added.filter((e) => e.id !== id);
    // Keep a note's kind when it is edited (2026-12-03).
    next.added = [...rest, { id, category: entry.category, label: entry.label, value: entry.value, status: 'authoritative', source: 'your team', editedAt: now(), ...((entry.kind ?? prev?.kind) && (entry.kind ?? prev?.kind) !== 'note' ? { kind: entry.kind ?? prev?.kind } : {}) }];
  }
  writeOverrides(tenantId, next);
}

/** Switch an entry or a document off (kept, not sent to the designer) or back on (2026-12-03). */
export function setEntryOff(tenantId: string, id: string, isOff: boolean): void {
  const { overrides: o } = readOverrides(tenantId);
  const cur = new Set(o.off ?? []);
  if (isOff) cur.add(id);
  else cur.delete(id);
  writeOverrides(tenantId, { ...o, off: [...cur] });
}

/** The id a new entry gets (the same rule as the Knowledge Base page). */
export const newEntryId = (category: string, label: string) => `user:${category}:${label}`.toLowerCase().replace(/[^a-z0-9:]+/g, '-');

/** The seeded value of an entry, for "revert to the original". */
export const seedEntry = (id: string): KnowledgeEntry | null => (seedKnowledgeBase() as KnowledgeBase).entries.find((e) => e.id === id) ?? null;
