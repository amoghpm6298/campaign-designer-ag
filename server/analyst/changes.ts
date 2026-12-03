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
import { entryOf, newEntryId, seedEntry, setEntry, setEntryOff } from '../knowledgeOverrides';
import type { KnowledgeEntry } from '../../src/designer/types';
import { catalogueKey, lineOf, logosFor, shippedFor, type Logo } from '../logos';
import { applyOverrides, overridesFor, setCatalogueItem } from '../catalogue';
import { checkEvent, eventKeyOf, eventsFor, setEvent, type BankEvent } from '../eventLibrary';
import { incentivesFor } from '../incentives';
import { cohortsFor, putCohort, retireCohort, saveCohort, submitCohort, type Cohort } from '../cohorts';
import { budgetsFor, putBudget, retireBudget, saveBudget, submitBudget, type Budget, type BudgetTerms } from '../budgets';
import { PRODUCT_LINES, LINE_ITEM, type ProductLine } from '../productLines';

const here = dirname(fileURLToPath(import.meta.url));
const changesDir = () => process.env.CHANGES_DIR || resolve(here, '../../data/changes');
const logFile = (tenantId: string) => {
  if (!/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid bank id.');
  return join(changesDir(), `${tenantId}.jsonl`);
};

export type OpsTab = 'offerings' | 'links' | 'knowledge' | 'catalogue' | 'events' | 'cohorts' | 'budgets';
type Item = Product | BankLink | KnowledgeEntry | Logo | BankEvent | Cohort | Budget;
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
const nameOf = (tab: OpsTab, i: Item | null): string => (!i ? '' : tab === 'budgets' ? (i as Budget).name : tab === 'cohorts' ? (i as Cohort).name : tab === 'events' ? (i as BankEvent).name : tab === 'catalogue' ? (i as Logo).name : tab === 'offerings' ? (i as Product).product_name : tab === 'links' ? (i as BankLink).label : `${(i as KnowledgeEntry).category}: ${(i as KnowledgeEntry).label}`);
const idOf = (tab: OpsTab, i: Item): string => (tab === 'budgets' ? (i as Budget).id : tab === 'cohorts' ? (i as Cohort).id : tab === 'events' ? (i as BankEvent).key : tab === 'catalogue' ? (i as Logo).logo_id : tab === 'offerings' ? (i as Product).product_id : tab === 'links' ? (i as BankLink).ref : (i as KnowledgeEntry).id);

/** The bank's catalogue as stored (shipped lineup plus its changes), without the holder counts from its data. */
const catalogueOf = (tenant: TenantConfig): Logo[] => applyOverrides(shippedFor(tenant), overridesFor(catalogueKey(tenant)));

export function getItem(tenant: TenantConfig, tab: OpsTab, id: string): Item | null {
  if (tab === 'budgets') return budgetsFor(tenant.tenantId).find((b) => b.id === id) ?? null;
  if (tab === 'cohorts') return cohortsFor(tenant.tenantId).find((c) => c.id === id) ?? null;
  if (tab === 'catalogue') return catalogueOf(tenant).find((l) => l.logo_id === id) ?? null;
  if (tab === 'events') return eventsFor(tenant.tenantId).find((e) => e.key === id) ?? null;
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
  if (tab === 'budgets') {
    putBudget(tenant.tenantId, id, state as Budget | null);
    return;
  }
  if (tab === 'cohorts') {
    putCohort(tenant.tenantId, id, state as Cohort | null);
    return;
  }
  if (tab === 'events') {
    setEvent(tenant.tenantId, id, state as BankEvent | null);
    return;
  }
  if (tab === 'catalogue') {
    setCatalogueItem(catalogueKey(tenant), id, state as Logo | null, shippedFor(tenant).find((l) => l.logo_id === id));
    return;
  }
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
  if (tab === 'knowledge' || tab === 'budgets') return [];
  if (tab === 'cohorts') {
    // A cohort is used by a journey or campaign rule that names it, and by an offer or benefit's customer eligibility.
    const out: string[] = [];
    const re = new RegExp(`"cohort":"${id}"`);
    for (const c of listCampaigns(tenant.tenantId)) if (re.test(JSON.stringify(loadStores(c.sessionId).campaign ?? {}))) out.push(`${c.kind === 'flow' ? 'Journey' : 'Campaign'} "${c.name}" (${c.state})`);
    for (const i of incentivesFor(tenant)) if (((i.spec as { customerEligibility?: { cohorts?: { id: string }[] } } | undefined)?.customerEligibility?.cohorts ?? []).some((x) => x.id === id)) out.push(`${i.kind === 'cvp' ? 'Benefit' : 'Offer'} "${i.label}" (${i.status})`);
    return out;
  }
  const out: string[] = [];
  if (tab === 'events') {
    // An event is used by what starts on it, has it as the goal, or waits for it.
    const name = eventsFor(tenant.tenantId).find((e) => e.key === id)?.name;
    if (!name) return out;
    const re = new RegExp(`"(eventType|event)":"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`);
    for (const c of listCampaigns(tenant.tenantId)) if (re.test(JSON.stringify(loadStores(c.sessionId).campaign ?? {}))) out.push(`${c.kind === 'flow' ? 'Journey' : 'Campaign'} "${c.name}" (${c.state})`);
    return out;
  }
  if (tab === 'catalogue') {
    // A product is used by what is scoped to it, and by the account or debit card linked to it.
    for (const c of listCampaigns(tenant.tenantId)) {
      const scope = loadStores(c.sessionId).campaign?.scope as { logos?: string[] } | undefined;
      if (scope?.logos?.includes(id)) out.push(`${c.kind === 'flow' ? 'Flow' : 'Campaign'} "${c.name}" (${c.state})`);
    }
    for (const i of incentivesFor(tenant)) if (i.scope && 'logos' in i.scope && i.scope.logos.includes(id)) out.push(`${i.kind === 'cvp' ? 'Benefit' : 'Offer'} "${i.label}" (${i.status})`);
    for (const l of catalogueOf(tenant)) if (l.debit_card === id || l.account === id) out.push(`${LINE_ITEM[lineOf(l)].replace(/^./, (x) => x.toUpperCase())} "${l.name}" (linked)`);
    return out;
  }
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
    let after: (Pick<KnowledgeEntry, 'category' | 'label' | 'value'> & { kind?: KnowledgeEntry['kind'] }) | null;
    // Kinds (2026-12-03): a definition, a playbook or about the bank files under its own topic; a note under its category.
    const KIND_TOPIC: Record<string, string> = { definition: 'Definitions', playbook: 'Playbooks', about: 'About the bank' };
    if (action === 'switch-off' || action === 'switch-on') {
      const cur = entryOf(tenantId, entryId);
      if (!cur) return { ok: false, error: `No entry "${entryId}". Use list_items for the ids.` };
      setEntryOff(tenantId, entryId, action === 'switch-off');
      const now = entryOf(tenantId, entryId);
      return { ok: true, change: logChange(tenantId, { tab, itemId: entryId, itemName: nameOf(tab, now), by, action, summary: action === 'switch-off' ? 'Switched off (kept, not sent to the designer)' : 'Switched back on', before: cur, after: now }) };
    }
    if (action === 'add-entry') {
      const kind = s(fields.kind) || 'note';
      if (!['note', 'definition', 'playbook', 'about'].includes(kind)) return { ok: false, error: 'kind is note, definition, playbook or about.' };
      const category = KIND_TOPIC[kind] ?? s(fields.category);
      if (!category || !s(fields.label) || !s(fields.value)) return { ok: false, error: 'A new note needs a label, what it says, and (for a note) a category.' };
      entryId = newEntryId(category, s(fields.label));
      if (entryOf(tenantId, entryId)) return { ok: false, error: `There is already an entry "${s(fields.label)}" in ${category}. Edit that one instead.` };
      after = { category, label: s(fields.label), value: s(fields.value), ...(kind !== 'note' ? { kind: kind as KnowledgeEntry['kind'] } : {}) };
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

  if (tab === 'catalogue') return catalogueChange(tenant, action, id, fields, by);
  if (tab === 'events') return eventChange(tenant, action, id, fields, by);
  if (tab === 'cohorts') return cohortChange(tenant, action, id, fields, by);
  if (tab === 'budgets') return budgetChange(tenant, action, id, fields, by);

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

// ---------- Accounts & cards: the bank's products ----------
const LINE_WORDS: Record<string, ProductLine> = { credit_card: 'credit_card', 'credit card': 'credit_card', credit: 'credit_card', card: 'credit_card', savings: 'savings', 'savings account': 'savings', savings_account: 'savings', debit_card: 'debit_card', 'debit card': 'debit_card', debit: 'debit_card' };
const CATALOGUE_ALIAS: Record<string, string> = { id: 'logo_id', product_id: 'logo_id', product_name: 'name', type: 'line', product_type: 'line', benefits: 'key_benefits', minimum_balance: 'min_balance', min_average_balance: 'min_balance', interest: 'interest_rate', rate: 'interest_rate', fee: 'annual_fee', joining: 'joining_fee', rewards: 'rewards_rule', linked_debit_card: 'debit_card', linked_account: 'account', savings_account: 'account' };
const CATALOGUE_FIELDS = ['name', 'logo_code', 'line', 'tier', 'network', 'joining_fee', 'annual_fee', 'fee_waiver', 'rewards_rule', 'key_benefits', 'launch_date', 'min_balance', 'interest_rate', 'debit_card', 'account'];

/** A product's fields checked and cleaned for its type; the problems in words. */
export function checkCatalogueItem(l: Record<string, unknown>, all: Logo[]): { item?: Logo; problems: string[] } {
  const problems: string[] = [];
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const n = (v: unknown) => (v === '' || v == null ? undefined : Number(v));
  const id = s(l.logo_id);
  if (!/^[a-z][a-z0-9_]{2,40}$/.test(id)) problems.push('The reference is lower-case letters, digits and underscores, starting with a letter (e.g. yes_sa_family).');
  const name = s(l.name);
  if (!name) problems.push('Give the product a name.');
  if (name && all.some((x) => x.logo_id !== id && x.name.toLowerCase() === name.toLowerCase())) problems.push(`There is already a product called "${name}".`);
  const line = LINE_WORDS[s(l.line).toLowerCase()] ?? (l.line == null ? 'credit_card' : undefined);
  if (!line || !PRODUCT_LINES.includes(line)) problems.push('Say what type it is: a credit card, a savings account or a debit card.');
  if (!s(l.tier)) problems.push('Give its tier in a word or two (e.g. premium, salary, everyday).');
  const benefits = (Array.isArray(l.key_benefits) ? l.key_benefits : typeof l.key_benefits === 'string' ? l.key_benefits.split(/;|\n/) : []).map(s).filter(Boolean);
  const num = (k: string, min: number, max: number, what: string) => {
    const v = n(l[k]);
    if (v !== undefined && !(Number.isFinite(v) && v >= min && v <= max)) problems.push(`${what} must be a number from ${min} to ${max.toLocaleString('en-IN')}.`);
    return v;
  };
  const code = s(l.logo_code);
  if (code && !/^\d{3}$/.test(code)) problems.push('The logo number is the bank\'s 3-digit code (e.g. 103).');
  if (code && all.some((x) => x.logo_id !== id && x.logo_code === code)) problems.push(`Logo ${code} is already used by another product.`);
  const item: Logo = {
    logo_id: id,
    ...(code ? { logo_code: code } : {}),
    name,
    tier: s(l.tier),
    network: s(l.network),
    joining_fee: 0,
    annual_fee: 0,
    fee_waiver: s(l.fee_waiver),
    rewards_rule: s(l.rewards_rule),
    key_benefits: benefits,
    launch_date: s(l.launch_date),
    ...(l.status === 'retired' ? { status: 'retired' as const } : {}),
  };
  if (line === 'credit_card') {
    item.joining_fee = num('joining_fee', 0, 100000, 'The joining fee') ?? 0;
    item.annual_fee = num('annual_fee', 0, 100000, 'The annual fee') ?? 0;
  } else if (line === 'savings') {
    item.line = 'savings';
    const mb = num('min_balance', 0, 10000000, 'The minimum average balance');
    const ir = num('interest_rate', 0, 15, 'The interest rate (% a year)');
    if (mb !== undefined) item.min_balance = mb;
    if (ir !== undefined) item.interest_rate = ir;
    const dc = s(l.debit_card);
    if (dc) {
      if (!all.some((x) => x.logo_id === dc && lineOf(x) === 'debit_card')) problems.push(`"${dc}" is not one of this bank's debit cards.`);
      item.debit_card = dc;
    }
  } else if (line === 'debit_card') {
    item.line = 'debit_card';
    const ac = s(l.account);
    if (ac) {
      if (!all.some((x) => x.logo_id === ac && lineOf(x) === 'savings')) problems.push(`"${ac}" is not one of this bank's savings accounts.`);
      item.account = ac;
    }
  }
  return problems.length ? { problems } : { item, problems };
}

/** One change to the bank's products, live at once and logged. */
function catalogueChange(tenant: TenantConfig, action: string, id: string, fields: Record<string, unknown>, by: string): ChangeResult {
  const tab: OpsTab = 'catalogue';
  const all = catalogueOf(tenant);
  fields = Object.fromEntries(Object.entries(fields).map(([k, v]) => [CATALOGUE_ALIAS[k] ?? k, v]));
  const itemId = id || String(fields.logo_id ?? '');
  const before = itemId ? all.find((l) => l.logo_id === itemId) ?? null : null;
  if (action === 'create' && before) return { ok: false, error: `"${itemId}" already exists. Edit it instead.` };
  if (action !== 'create' && !before) return { ok: false, error: `No product "${itemId}". Use list_items for the references.` };
  let after: Logo | null;
  let summary: string;
  if (action === 'delete') {
    const users = usedBy(tenant, tab, itemId);
    // Customers hold it in the bank's data: removing it would hide them from every scope. Retire it instead.
    const held = logosFor(tenant).find((l) => l.logo_id === itemId)?.cards ?? 0;
    if (held > 0) users.unshift(`${held.toLocaleString('en-IN')} customers who hold it`);
    if (users.length) return { ok: false, error: `Not removed: it is used by ${users.join(', ')}. Retire it instead, so nothing new uses it.`, usedBy: users };
    after = null;
    summary = 'Removed (restorable from its history)';
  } else if (action === 'retire' || action === 'unretire') {
    after = { ...before! };
    if (action === 'retire') after.status = 'retired';
    else delete after.status;
    summary = action === 'retire' ? 'Retired' : 'Back in use';
  } else if (action === 'create' || action === 'edit') {
    const unknown = Object.keys(fields).filter((k) => k !== 'logo_id' && !CATALOGUE_FIELDS.includes(k));
    if (unknown.length) return { ok: false, error: `Unknown field${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}. A product has: ${CATALOGUE_FIELDS.join(', ')}.` };
    if (action === 'edit' && fields.line && LINE_WORDS[String(fields.line).toLowerCase()] !== lineOf(before!)) return { ok: false, error: "A product's type can't change. Add a new product of the other type instead." };
    const r = checkCatalogueItem({ ...(before ?? {}), ...fields, logo_id: itemId, ...(before ? { line: before.line ?? 'credit_card', status: before.status } : {}) }, all);
    if (!r.item) return { ok: false, error: r.problems.join(' ') };
    after = r.item;
    const changed = Object.keys(fields).filter((k) => k !== 'logo_id' && JSON.stringify((before as unknown as Record<string, unknown> | null)?.[k]) !== JSON.stringify((after as unknown as Record<string, unknown>)[k]));
    summary = action === 'create' ? 'Added' : `Changed ${changed.map((k) => k.replace(/_/g, ' ')).join(', ') || 'nothing'}`;
  } else return { ok: false, error: `Unknown change "${action}" for a product: create, edit, retire, unretire or delete.` };
  putState(tenant, tab, itemId, after, by);
  const now = getItem(tenant, tab, itemId);
  return { ok: true, change: logChange(tenant.tenantId, { tab, itemId, itemName: nameOf(tab, now ?? before), by, action, summary, before, after: now }), usedBy: action === 'retire' ? usedBy(tenant, tab, itemId) : undefined };
}

// ---------- Events: the bank's event library ----------
const EVENT_ALIAS: Record<string, string> = { id: 'key', event: 'name', event_name: 'name', group: 'category', type: 'category', meaning: 'description', what_it_means: 'description', fields: 'attributes', properties: 'attributes', when: 'fires', when_it_fires: 'fires', fires_when: 'fires', use_for: 'useFor', use: 'useFor', good_for: 'useFor', purpose: 'useFor' };
const EVENT_FIELDS = ['name', 'category', 'description', 'fires', 'useFor', 'attributes'];

/** Adds, edits, retires or brings back an event. Removing one is never done: retire it (journeys refer to it by name). */
function eventChange(tenant: TenantConfig, action: string, id: string, fields: Record<string, unknown>, by: string): ChangeResult {
  const tab: OpsTab = 'events';
  const all = eventsFor(tenant.tenantId);
  fields = Object.fromEntries(Object.entries(fields).map(([k, v]) => [EVENT_ALIAS[k] ?? k, v]));
  // A new event is looked up by its name too (its key comes from the name), so adding one twice never replaces it.
  const lookFor = (id || (action === 'create' ? String(fields.name ?? '') : '')).trim().toLowerCase();
  const before = lookFor ? all.find((e) => e.key === lookFor || e.name.toLowerCase() === lookFor || e.key === eventKeyOf(lookFor)) ?? null : null;
  const itemId = before?.key ?? id;
  if (action === 'create' && before) return { ok: false, error: `"${before.name}" is already in the library. Edit it instead.` };
  if (action !== 'create' && !before) return { ok: false, error: `No event "${id}". Use list_items for the references.` };
  let after: BankEvent;
  let summary: string;
  if (action === 'retire' || action === 'unretire') {
    after = { ...before! };
    if (action === 'retire') after.status = 'retired';
    else delete after.status;
    summary = action === 'retire' ? 'Retired' : 'Back in use';
  } else if (action === 'create' || action === 'edit') {
    const unknown = Object.keys(fields).filter((k) => k !== 'key' && !EVENT_FIELDS.includes(k));
    if (unknown.length) return { ok: false, error: `Unknown field${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}. An event has: ${EVENT_FIELDS.join(', ')}.` };
    if (action === 'edit' && fields.name && String(fields.name).trim() !== before!.name && usedBy(tenant, tab, itemId).length)
      return { ok: false, error: `Not renamed: ${usedBy(tenant, tab, itemId).join(', ')} use it by its name. Add a new event instead.` };
    const r = checkEvent({ ...(before ?? {}), ...fields }, all, before?.key);
    if (!r.event) return { ok: false, error: r.problems.join(' ') };
    after = r.event;
    const changed = Object.keys(fields).filter((k) => k !== 'key' && JSON.stringify((before as unknown as Record<string, unknown> | null)?.[k]) !== JSON.stringify((after as unknown as Record<string, unknown>)[k]));
    summary = action === 'create' ? 'Added' : `Changed ${changed.join(', ') || 'nothing'}`;
  } else if (action === 'delete') return { ok: false, error: 'Events are never removed: journeys and campaigns refer to them by name. Retire it instead, so nothing new uses it.' };
  else return { ok: false, error: `Unknown change "${action}" for an event: create, edit, retire or unretire.` };
  putState(tenant, tab, after.key, after, by);
  const now = getItem(tenant, tab, after.key);
  return { ok: true, change: logChange(tenant.tenantId, { tab, itemId: after.key, itemName: nameOf(tab, now ?? before), by, action, summary, before, after: now }), usedBy: action === 'retire' ? usedBy(tenant, tab, after.key) : undefined };
}

/**
 * A change to a cohort by its page agent: add or edit (a draft; its query is written from the description, or a
 * given query is checked), send for approval, retire or bring back. Approval is a person's, on the page: never here.
 */
function cohortChange(tenant: TenantConfig, action: string, id: string, fields: Record<string, unknown>, by: string): ChangeResult {
  const tab: OpsTab = 'cohorts';
  const before = id ? (getItem(tenant, tab, id) as Cohort | null) : null;
  let r: { ok: boolean; error?: string; cohort?: Cohort };
  let summary: string;
  if (action === 'create' || action === 'edit') {
    if (action === 'edit' && !before) return { ok: false, error: `No cohort "${id}". Use list_items for the ids.` };
    if (action === 'create' && before) return { ok: false, error: `"${id}" already exists. Edit it instead.` };
    r = saveCohort(tenant, { id: action === 'edit' ? id : undefined, name: fields.name as string | undefined, description: fields.description as string | undefined, sql: fields.sql as string | undefined, refreshEvery: fields.refreshEvery as string | undefined }, by);
    summary = action === 'create' ? 'Added (a draft: its query is being written)' : Object.keys(fields).every((k) => k === 'refreshEvery') ? `Refreshes ${fields.refreshEvery}` : `Changed ${Object.keys(fields).join(', ') || 'nothing'} (back to a draft)`;
  } else if (action === 'submit') {
    r = submitCohort(tenant.tenantId, id, by);
    summary = 'Sent for approval';
  } else if (action === 'retire' || action === 'unretire') {
    r = retireCohort(tenant.tenantId, id, by, action === 'unretire');
    summary = action === 'retire' ? 'Retired' : 'Back as a draft';
  } else if (action === 'approve') return { ok: false, error: 'A person approves a cohort, on the Cohorts page. Send it for approval instead.' };
  else if (action === 'delete') return { ok: false, error: 'Cohorts are never removed: journeys, campaigns and offers refer to them by id. Retire it instead.' };
  else return { ok: false, error: `Unknown change "${action}" for a cohort: create, edit, submit, retire or unretire.` };
  if (!r.ok || !r.cohort) return { ok: false, error: r.error };
  return { ok: true, change: logChange(tenant.tenantId, { tab, itemId: r.cohort.id, itemName: r.cohort.name, by, action, summary, before, after: r.cohort }), usedBy: action === 'retire' ? usedBy(tenant, tab, r.cohort.id) : undefined };
}

/**
 * A change to a budget by its page agent: add or edit (it goes straight to waiting for approval), retire or bring back. Approval is a
 * person's, on the page: never here. Never deleted.
 */
function budgetChange(tenant: TenantConfig, action: string, id: string, fields: Record<string, unknown>, by: string): ChangeResult {
  const tab: OpsTab = 'budgets';
  const before = id ? (getItem(tenant, tab, id) as Budget | null) : null;
  let r: { ok: boolean; error?: string; budget?: Budget; warnings?: string[] };
  let summary: string;
  if (action === 'create' || action === 'edit') {
    if (action === 'edit' && !before) return { ok: false, error: `No budget "${id}". Use list_items for the ids.` };
    const keys = ['name', 'level', 'ref', 'amount', 'from', 'to', 'alerts'] as const;
    const input = Object.fromEntries(keys.filter((k) => fields[k] !== undefined).map((k) => [k, fields[k]])) as Partial<BudgetTerms>;
    r = saveBudget(tenant, { ...input, id: action === 'edit' ? id : undefined }, by);
    summary = action === 'create' ? 'Added, waiting for approval' : `Changed ${Object.keys(input).join(', ') || 'nothing'} (waiting for approval${before?.status === 'approved' ? ': the approved version stays in force until this is approved' : ''})`;
  } else if (action === 'submit') {
    r = submitBudget(tenant.tenantId, id, by);
    summary = 'Sent for approval';
  } else if (action === 'retire' || action === 'unretire') {
    r = retireBudget(tenant.tenantId, id, by, action === 'unretire');
    summary = action === 'retire' ? 'Retired' : 'Back, waiting for approval';
  } else if (action === 'approve') return { ok: false, error: 'A person approves a budget, on the Budgets page. Send it for approval instead.' };
  else if (action === 'delete') return { ok: false, error: 'Budgets are never removed (their history is the record of what was allowed). Retire it instead.' };
  else return { ok: false, error: `Unknown change "${action}" for a budget: create, edit, submit, retire or unretire.` };
  if (!r.ok || !r.budget) return { ok: false, error: r.error };
  const change = logChange(tenant.tenantId, { tab, itemId: r.budget.id, itemName: r.budget.name, by, action, summary: r.warnings?.length ? `${summary}. ${r.warnings.join(' ')}` : summary, before, after: r.budget });
  return { ok: true, change };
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
