// Changes on the Ops tabs (Offerings, Links, Knowledge Base): live at once, every one kept with its before and after,
// so any change can be undone and any earlier version restored. Nimit, 2026-12-02: no drafts on these tabs; keep
// everything so the agent can undo.
//
// One append-only log per bank, data/changes/<tenantId>.jsonl. An item's entries in it are its versions. Changes made
// by hand on the pages go through logChange too, so the history is complete.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTenant, type TenantConfig } from '../tenants';
import { deleteProduct, productsFor, putProduct, saveProduct, type Product } from '../products';
import { deleteLink, listLinks, putLink, saveLink, type BankLink } from '../links';
import { listCampaigns, loadStores } from '../campaignFiles';
import { walkSteps } from '../agent/stepIds';
import { entryOf, newEntryId, seedEntry, setEntry } from '../knowledgeOverrides';
import type { KnowledgeEntry } from '../../src/designer/types';

const here = dirname(fileURLToPath(import.meta.url));
const changesDir = () => process.env.CHANGES_DIR || resolve(here, '../../data/changes');
const logFile = (tenantId: string) => {
  if (!/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid bank id.');
  return join(changesDir(), `${tenantId}.jsonl`);
};

export type OpsTab = 'offerings' | 'links' | 'knowledge';
type Item = Product | BankLink | KnowledgeEntry;
export interface Change {
  id: string;
  tab: OpsTab;
  itemId: string;
  itemName: string;
  at: string;
  by: string;
  action: string;
  /** In words: "Changed who qualifies", "Retired", "Undid: renamed". */
  summary: string;
  before: Item | null;
  after: Item | null;
  /** The change this one undid, or the version it restored. */
  undoes?: string;
  restores?: number;
}

export function readLog(tenantId: string): Change[] {
  const f = logFile(tenantId);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l) as Change;
      } catch {
        return null;
      }
    })
    .filter((c): c is Change => !!c);
}

export function logChange(tenantId: string, c: Omit<Change, 'id' | 'at'>): Change {
  const f = logFile(tenantId);
  mkdirSync(dirname(f), { recursive: true });
  const full: Change = { id: `ch-${randomBytes(4).toString('hex')}`, at: new Date().toISOString(), ...c };
  appendFileSync(f, `${JSON.stringify(full)}\n`);
  return full;
}

// ---------- each tab's items ----------
const nameOf = (tab: OpsTab, i: Item | null): string => (!i ? '' : tab === 'offerings' ? (i as Product).product_name : tab === 'links' ? (i as BankLink).label : `${(i as KnowledgeEntry).category}: ${(i as KnowledgeEntry).label}`);
const idOf = (tab: OpsTab, i: Item): string => (tab === 'offerings' ? (i as Product).product_id : tab === 'links' ? (i as BankLink).ref : (i as KnowledgeEntry).id);

export function getItem(tenant: TenantConfig, tab: OpsTab, id: string): Item | null {
  if (tab === 'offerings') return productsFor(tenant).find((p) => p.product_id === id) ?? null;
  if (tab === 'links') return listLinks(tenant.tenantId).find((l) => l.ref === id) ?? null;
  return entryOf(tenant.tenantId, id);
}

/** What an item is, without its bookkeeping (who and when it was last saved), to tell whether two versions differ. */
const BOOKKEEPING = new Set(['updatedAt', 'updatedBy', 'editedAt', 'source']);
const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).filter((k) => !BOOKKEEPING.has(k)).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v;
export const essence = (i: Item | null) => JSON.stringify(stable(i));

/** Puts an item exactly into the given state (null: gone). No checks: it is restoring a state that was valid. */
function putState(tenant: TenantConfig, tab: OpsTab, id: string, state: Item | null, by: string): void {
  if (tab === 'offerings') {
    if (state) putProduct(tenant, state as Product, by);
    else deleteProduct(tenant, id);
  } else if (tab === 'links') {
    if (state) putLink(tenant.tenantId, state as BankLink, by);
    else deleteLink(tenant.tenantId, id);
  } else setEntry(tenant.tenantId, id, state as KnowledgeEntry | null);
}

/** Which flows and campaigns (any state) use an offering or a link, and which offerings point at a link. */
export function usedBy(tenant: TenantConfig, tab: OpsTab, id: string): string[] {
  if (tab === 'knowledge') return [];
  const out: string[] = [];
  for (const c of listCampaigns(tenant.tenantId)) {
    const camp = loadStores(c.sessionId).campaign;
    let hit = false;
    for (const j of [...(camp?.buckets ?? []).map((b) => b.journey), camp?.everyoneElse?.journey])
      walkSteps(j as never, (st) => {
        if ((tab === 'offerings' && st.product === id) || (tab === 'links' && st.link === id)) hit = true;
      });
    if (hit) out.push(`${c.kind === 'flow' ? 'Flow' : 'Campaign'} "${c.name}" (${c.state})`);
  }
  if (tab === 'links') for (const p of productsFor(tenant)) if (p.link === id) out.push(`Offering "${p.product_name}"`);
  return out;
}

export interface ChangeResult {
  ok: boolean;
  error?: string;
  change?: Change;
  usedBy?: string[];
}

/**
 * Makes one change on an Ops tab, live at once, and logs it. The tab's own checks run first (an offering's signals
 * and link, a link's URL); a failing change saves nothing. Delete is refused while anything uses the item.
 */
export function makeChange(tenantId: string, tab: OpsTab, action: string, id: string, fields: Record<string, unknown>, by: string): ChangeResult {
  const tenant = resolveTenant(tenantId);
  if (!tenant) return { ok: false, error: 'Unknown bank.' };
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  if (tab === 'knowledge') {
    let entryId = id;
    let after: Pick<KnowledgeEntry, 'category' | 'label' | 'value'> | null;
    if (action === 'add-entry') {
      if (!s(fields.category) || !s(fields.label) || !s(fields.value)) return { ok: false, error: 'A new entry needs a category, a label and what it says.' };
      entryId = newEntryId(s(fields.category), s(fields.label));
      if (entryOf(tenantId, entryId)) return { ok: false, error: `There is already an entry "${s(fields.label)}" in ${s(fields.category)}. Edit that one instead.` };
      after = { category: s(fields.category), label: s(fields.label), value: s(fields.value) };
    } else {
      const cur = entryOf(tenantId, entryId) ?? (action === 'revert-entry' ? null : undefined);
      if (cur === undefined) return { ok: false, error: `No entry "${entryId}". Use list_items for the ids.` };
      if (action === 'edit-entry') {
        if (!s(fields.value)) return { ok: false, error: 'Say what the entry should say.' };
        after = { category: cur!.category, label: cur!.label, value: s(fields.value) };
      } else if (action === 'remove-entry') after = null;
      else if (action === 'revert-entry') {
        const seed = seedEntry(entryId);
        if (!seed) return { ok: false, error: 'That entry was added by your team; there is no original to go back to.' };
        after = { category: seed.category, label: seed.label, value: seed.value };
      } else return { ok: false, error: `Unknown change "${action}" for the Knowledge Base.` };
    }
    const before = entryOf(tenantId, entryId);
    setEntry(tenantId, entryId, after);
    const now = entryOf(tenantId, entryId);
    const summary = action === 'add-entry' ? 'Added' : action === 'remove-entry' ? 'Removed' : action === 'revert-entry' ? 'Back to the original' : 'Changed what it says';
    return { ok: true, change: logChange(tenantId, { tab, itemId: entryId, itemName: nameOf(tab, now ?? before), by, action, summary, before, after: now }) };
  }

  const before = id ? getItem(tenant, tab, id) : null;
  if (action === 'create' && before) return { ok: false, error: `"${id}" already exists. Edit it instead.` };
  if (action !== 'create' && !before) return { ok: false, error: `No ${tab === 'offerings' ? 'offering' : 'link'} "${id}". Use list_items for the ids.` };

  if (action === 'delete') {
    const users = usedBy(tenant, tab, id);
    if (users.length) return { ok: false, error: `Not deleted: it is used by ${users.join(', ')}. Retire it instead, so nothing new uses it.`, usedBy: users };
    putState(tenant, tab, id, null, by);
    return { ok: true, change: logChange(tenantId, { tab, itemId: id, itemName: nameOf(tab, before), by, action, summary: 'Deleted (restorable from its history)', before, after: null }) };
  }

  // The names people (and models) reach for, mapped to the stored ones.
  const ALIAS: Record<string, string> = tab === 'offerings' ? { name: 'product_name', type: 'product_type', id: 'product_id', audience: 'target_audience_description', target_audience: 'target_audience_description', who_it_is_for: 'target_audience_description', page: 'link', link_ref: 'link' } : { name: 'label', short_url: 'shortUrl', shortLink: 'shortUrl', short_link: 'shortUrl', id: 'ref' };
  fields = Object.fromEntries(Object.entries(fields).map(([k, v]) => [ALIAS[k] ?? k, v]));
  const merged = { ...(before as object), ...fields, ...(action === 'retire' ? { status: 'retired' } : {}), ...(action === 'create' && id ? (tab === 'offerings' ? { product_id: id } : { ref: id }) : {}) } as Record<string, unknown>;
  if (tab === 'offerings') {
    const r = saveProduct(tenant, merged as Partial<Product>, by);
    if (!r.ok) return { ok: false, error: (r.problems ?? [r.error]).join(' ') };
  } else {
    const r = saveLink(tenantId, merged as Partial<BankLink>, by);
    if (!r.ok) return { ok: false, error: r.error };
  }
  const itemId = id || String(merged.product_id ?? merged.ref ?? '');
  const after = getItem(tenant, tab, itemId);
  const changedKeys = Object.keys(fields).filter((k) => JSON.stringify((before as unknown as Record<string, unknown> | null)?.[k]) !== JSON.stringify(fields[k]));
  const summary = action === 'create' ? 'Created' : action === 'retire' ? 'Retired' : `Changed ${changedKeys.map((k) => k.replace(/_/g, ' ')).join(', ') || 'nothing'}`;
  return { ok: true, change: logChange(tenantId, { tab, itemId, itemName: nameOf(tab, after), by, action, summary, before, after }), usedBy: action === 'retire' ? usedBy(tenant, tab, itemId) : undefined };
}

/** Undoes one change (or this tab's last): the item goes back to its before. Refused if it has changed since. */
export function undoChange(tenantId: string, tab: OpsTab, changeId: string, by: string): ChangeResult {
  const tenant = resolveTenant(tenantId);
  if (!tenant) return { ok: false, error: 'Unknown bank.' };
  const log = readLog(tenantId).filter((c) => c.tab === tab);
  const c = changeId === 'last' ? log[log.length - 1] : log.find((x) => x.id === changeId);
  if (!c) return { ok: false, error: changeId === 'last' ? 'There are no changes on this tab yet.' : `No change "${changeId}" on this tab.` };
  const current = getItem(tenant, tab, c.itemId);
  if (essence(current) !== essence(c.after)) {
    const later = log.filter((x) => x.itemId === c.itemId && x.at > c.at).pop();
    return { ok: false, error: `"${c.itemName}" has changed since${later ? ` (${later.summary.toLowerCase()}, ${later.id})` : ''}. Undo that first, or restore a version from its history.` };
  }
  if (!c.before && tab !== 'knowledge') {
    const users = usedBy(tenant, tab, c.itemId);
    if (users.length) return { ok: false, error: `Undoing would delete "${c.itemName}", but it is now used by ${users.join(', ')}. Retire it instead.`, usedBy: users };
  }
  putState(tenant, tab, c.itemId, c.before, by);
  const now = getItem(tenant, tab, c.itemId);
  return { ok: true, change: logChange(tenantId, { tab, itemId: c.itemId, itemName: nameOf(tab, now ?? current) || c.itemName, by, action: 'undo', summary: `Undid: ${c.summary.toLowerCase()}`, before: current, after: now, undoes: c.id }) };
}

/**
 * An item's versions: v0 as it was before its first logged change (if it existed), then one per change. Each is the
 * whole item at that point (null: it did not exist, or was deleted).
 */
export function versionsOf(tenantId: string, tab: OpsTab, itemId: string): { n: number; at: string; by: string; summary: string; changeId?: string; item: Item | null }[] {
  const log = readLog(tenantId).filter((c) => c.tab === tab && c.itemId === itemId);
  if (!log.length) return [];
  const out: { n: number; at: string; by: string; summary: string; changeId?: string; item: Item | null }[] = [];
  if (log[0].before) out.push({ n: 0, at: '', by: '', summary: 'As it was before any recorded change', item: log[0].before });
  log.forEach((c, i) => out.push({ n: i + 1, at: c.at, by: c.by, summary: c.summary, changeId: c.id, item: c.after }));
  return out;
}

/** Puts version n back, as a new version. */
export function restoreVersion(tenantId: string, tab: OpsTab, itemId: string, n: number, by: string): ChangeResult {
  const tenant = resolveTenant(tenantId);
  if (!tenant) return { ok: false, error: 'Unknown bank.' };
  const v = versionsOf(tenantId, tab, itemId).find((x) => x.n === n);
  if (!v) return { ok: false, error: `No version ${n} of "${itemId}".` };
  const current = getItem(tenant, tab, itemId);
  if (essence(current) === essence(v.item)) return { ok: false, error: `"${nameOf(tab, current ?? v.item)}" is already the same as version ${n}.` };
  if (!v.item && tab !== 'knowledge') {
    const users = usedBy(tenant, tab, itemId);
    if (users.length) return { ok: false, error: `Version ${n} is "not there", which would delete it, but it is used by ${users.join(', ')}.`, usedBy: users };
  }
  putState(tenant, tab, itemId, v.item, by);
  const now = getItem(tenant, tab, itemId);
  return { ok: true, change: logChange(tenantId, { tab, itemId, itemName: nameOf(tab, now ?? current), by, action: 'restore', summary: `Restored version ${n}`, before: current, after: now, restores: n }) };
}

/** Recent changes on a tab (or one item), newest first, for "what changed?". */
export const recentChanges = (tenantId: string, tab: OpsTab, itemId?: string, limit = 30) =>
  readLog(tenantId)
    .filter((c) => c.tab === tab && (!itemId || c.itemId === itemId))
    .reverse()
    .slice(0, limit);

/** Logs a change made by hand on a page (before is read by the caller before saving). */
export function logHandChange(tenantId: string, tab: OpsTab, itemId: string, before: Item | null, by = 'You, on the page'): void {
  const tenant = resolveTenant(tenantId);
  if (!tenant) return;
  const after = getItem(tenant, tab, itemId);
  if (essence(before) === essence(after)) return;
  const summary = !before ? 'Created' : !after ? 'Deleted' : (after as { status?: string }).status !== (before as { status?: string }).status ? `Status: ${(after as { status?: string }).status}` : 'Changed';
  logChange(tenantId, { tab, itemId, itemName: nameOf(tab, after ?? before), by, action: 'hand', summary, before, after });
}
export { idOf };
