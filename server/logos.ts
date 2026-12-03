// Card logos (card products) and the SCOPE of a flow or campaign.
//
// A bank has many logos (MARQUEE, ACE, KLICK…), each with its own fees, rewards
// and benefits, and a customer may hold more than one card. Every flow and
// campaign is scoped to one or more logos, or to all cards; the scope must be
// clear before anything is designed. Code enforces it: every signal, size and
// trend counts only cards of the scoped logos (signals.ts resolveSignalSql),
// and every bucket's own SQL is intersected with the scope's cardholders.
//
// The catalogue is server/logos.json (the banks' real lineups, researched; fees
// indicative). For a bank with a warehouse, the logos and their card counts come
// from its data (scripts/add-logos.mjs writes them there from the same file).
import { diskCached } from './diskCache';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TenantConfig } from './tenants';
import { runWarehouseQuery, warehouseAvailable } from './warehouse';
import type { SignalContext } from './signals';
import { idsByLine, LINE_LABEL, PRODUCT_LINES, type ProductLine } from './productLines';
import { applyOverrides, overridesFor } from './catalogue';

export interface Logo {
  logo_id: string;
  /** The bank's own 3-digit logo number (2026-12-03). */
  logo_code?: string;
  name: string;
  tier: string;
  network: string;
  joining_fee: number;
  annual_fee: number;
  fee_waiver: string;
  rewards_rule: string;
  key_benefits: string[];
  launch_date: string;
  /** Which product type (absent: a credit card logo). Savings and debit variants since 2026-12-02. */
  line?: ProductLine;
  /** Savings variants: the minimum average monthly balance (₹), the interest rate (% a year), the linked debit card. */
  min_balance?: number;
  interest_rate?: number;
  debit_card?: string;
  /** Debit variants: the savings variant they come with. */
  account?: string;
  /** From the bank's data, when it has a warehouse: how many are held (cards, accounts or debit cards), and how many active (activated cards / operative accounts). */
  cards?: number;
  activated?: number;
  /** Retired by the bank (2026-12-02): kept, so what uses it still works, but not offered for anything new. */
  status?: 'retired';
}

/** A catalogue entry's product type. */
export const lineOf = (l: Pick<Logo, 'line'>): ProductLine => l.line ?? 'credit_card';

/** One logo, several, or every card the bank issues. Unset (null/undefined) means not decided yet. */
export type Scope = { logos: string[] } | { all: true };

const here = dirname(fileURLToPath(import.meta.url));
let catalogue: Record<string, Logo[]> | null = null;
function fromFile(): Record<string, Logo[]> {
  if (!catalogue) {
    const raw = JSON.parse(readFileSync(join(here, 'logos.json'), 'utf8')) as Record<string, unknown>;
    catalogue = Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith('_'))) as Record<string, Logo[]>;
  }
  return catalogue;
}

/** Which catalogue a tenant uses: its warehouse's, or by issuer for a bank without data. */
export const catalogueKey = (t: Pick<TenantConfig, 'warehouse' | 'issuer'> | null | undefined) => t?.warehouse?.bank ?? (/yes/i.test(t?.issuer ?? '') ? 'yesbank' : 'indusind');

/** The catalogue as the app ships it, before the bank's own changes. */
export const shippedFor = (tenant: Pick<TenantConfig, 'warehouse' | 'issuer'> | null | undefined): Logo[] => fromFile()[catalogueKey(tenant)] ?? [];

/** How many of each product are held, per bank (from its data; computed once). */
const counts = new Map<string, Map<string, { cards: number; activated: number }>>();

/** The bank's card logos, with card and activation counts when it has data. */
export function logosFor(tenant: Pick<TenantConfig, 'warehouse' | 'issuer'> | null | undefined): Logo[] {
  const key = catalogueKey(tenant);
  // The shipped lineup with the bank's own changes (added, edited, retired, removed products: server/catalogue.ts).
  const base = applyOverrides(fromFile()[key] ?? [], overridesFor(key));
  const bank = tenant?.warehouse?.bank;
  if (!bank || !warehouseAvailable(bank)) return base;
  if (!counts.has(bank)) {
    try {
      // Kept on disk with the data file's stamp (server/diskCache.ts): a restart reads it back instead of re-counting.
      const saved = diskCached(bank, 'holders', () => {
      const count = (sql: string) => {
        try {
          return runWarehouseQuery(bank, sql).rows.map((r) => [String(r.id), { cards: Number(r.cards), activated: Number(r.activated) }] as const);
        } catch {
          return []; // a warehouse from before savings data: no accounts table yet
        }
      };
      return [
          ...count('SELECT logo_id AS id, COUNT(*) AS cards, SUM(activated) AS activated FROM cards GROUP BY logo_id'),
          ...count("SELECT product_id AS id, COUNT(*) AS cards, SUM(status = 'active') AS activated FROM accounts GROUP BY product_id"),
          ...count('SELECT product_id AS id, COUNT(*) AS cards, SUM(activated) AS activated FROM debit_cards GROUP BY product_id'),
        ];
      });
      counts.set(bank, new Map(saved));
    } catch {
      counts.set(bank, new Map()); // a warehouse from before logos: no cards table yet
    }
  }
  // A product added by the bank has no holders in the data yet: it shows 0.
  const held = counts.get(bank)!;
  return base.map((l) => ({ ...l, ...(held.get(l.logo_id) ?? { cards: 0, activated: 0 }) }));
}

/** The bank's credit card logos only: for what is about cards alone (the offer agent's card programs, card fees). */
export const cardLogos = (tenant: Pick<TenantConfig, 'warehouse' | 'issuer'> | null | undefined): Logo[] => logosFor(tenant).filter((l) => lineOf(l) === 'credit_card');

/** For the designer: the facts it may use, with fees and rewards marked as indicative. */
export function logoForAgent(l: Logo) {
  const line = lineOf(l);
  if (line === 'savings')
    return {
      id: l.logo_id,
      type: 'savings account',
      name: l.name,
      tier: l.tier,
      minimumAverageBalance: l.min_balance ? `₹${l.min_balance.toLocaleString('en-IN')} a month` : 'none',
      interestRate: l.interest_rate ? `${l.interest_rate}% a year` : undefined,
      debitCard: l.debit_card,
      benefits: l.key_benefits,
      ...(l.cards != null ? { accounts: l.cards, operative: l.activated } : {}),
      note: "From public sources, not the bank's official terms: indicative. Never quote a rate or balance as exact terms in a message.",
    };
  return {
    id: l.logo_id,
    ...(line === 'debit_card' ? { type: 'debit card', forAccount: l.account } : {}),
    name: l.name,
    tier: l.tier,
    network: l.network,
    fees: `${l.joining_fee ? `₹${l.joining_fee.toLocaleString('en-IN')} joining, ` : ''}${l.annual_fee ? `₹${l.annual_fee.toLocaleString('en-IN')} a year` : 'no annual fee'}${l.fee_waiver ? ` (${l.fee_waiver})` : ''}`,
    rewards: l.rewards_rule,
    benefits: l.key_benefits,
    ...(l.cards != null ? { cards: l.cards, activated: l.activated } : {}),
    note: 'From public sources, not the bank\'s official terms: indicative. Never quote a fee, rate or number as exact terms in a message.',
  };
}

export const isScope = (v: unknown): v is Scope =>
  !!v && typeof v === 'object' && ((v as { all?: unknown }).all === true || (Array.isArray((v as { logos?: unknown }).logos) && (v as { logos: unknown[] }).logos.length > 0));

/** Checks a scope sent by the designer or a caller against the bank's logos (ids or names). Returns the canonical scope or an error. */
export function parseScope(input: unknown, logos: Logo[]): { value: Scope } | { error: string } {
  const o = (input ?? {}) as { all?: unknown; logos?: unknown };
  if (o.all === true) return { value: { all: true } };
  const asked = Array.isArray(o.logos) ? o.logos.map(String) : [];
  if (!asked.length) return { error: `scope is either {all: true} or {logos: [...]} with one or more of: ${logos.map((l) => `${l.logo_id} (${l.name})`).join(', ')}.` };
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const ids: string[] = [];
  for (const a of asked) {
    // An id, the full name, or the short name people use ("KLICK" for "YES BANK KLICK (RuPay)"); a part of a name only when it points at one card.
    const exact = logos.find((l) => l.logo_id === a || norm(l.name) === norm(a) || norm(shortLogoName(l.name)) === norm(a) || norm(shortLogoName(l.name).replace(/\s*\(.*\)\s*$/, '')) === norm(a));
    const partial = norm(a).length >= 3 ? logos.filter((l) => norm(l.name).includes(norm(a))) : [];
    const hit = exact ?? (partial.length === 1 ? partial[0] : undefined);
    if (!hit) return { error: `"${a}" is not one of this bank's products: ${logos.map((l) => `${l.logo_id} (${l.name})`).join(', ')}.` };
    if (!ids.includes(hit.logo_id)) ids.push(hit.logo_id);
  }
  return ids.length === logos.length && logos.length > 0 ? { value: { all: true } } : { value: { logos: ids } };
}

/** The signal context for a scope (and, for the trend, a past day). */
export function scopeContext(scope: Scope | null | undefined, asOf?: string): SignalContext {
  return { ...(scope && 'logos' in scope ? { logos: scope.logos } : {}), ...(asOf ? { asOf } : {}) };
}

/**
 * The customers the scope covers, by product type: holders of a scoped credit card (issued by `asOf`), of a scoped
 * savings account (opened by then), or of a scoped debit card (issued by then). "All" is every customer with any of
 * them; for a bank without savings data that is every cardholder, as before.
 */
export function holdersSql(scope: Scope | null | undefined, asOf?: string, opts: { casa?: boolean } = {}): string {
  const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const on = (date: string) => (asOf ? `${date} <= ${lit(asOf)}` : '');
  const part = (table: string, idCol: string, dateCol: string, ids: string[] | null) => {
    const where = [ids ? `${idCol} IN (${ids.map(lit).join(', ')})` : '', on(dateCol)].filter(Boolean);
    return `SELECT DISTINCT customer_id FROM ${table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
  };
  if (!scope || 'all' in scope) {
    const cards = part('cards', 'logo_id', 'issued_date', null);
    return opts.casa ? `${cards} UNION ${part('accounts', 'product_id', 'open_date', null)} UNION ${part('debit_cards', 'product_id', 'issued_date', null)}` : cards;
  }
  const by = idsByLine(scope.logos);
  const parts = [
    by.credit_card.length ? part('cards', 'logo_id', 'issued_date', by.credit_card) : '',
    by.savings.length ? part('accounts', 'product_id', 'open_date', by.savings) : '',
    by.debit_card.length ? part('debit_cards', 'product_id', 'issued_date', by.debit_card) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' UNION ') : part('cards', 'logo_id', 'issued_date', []);
}

/** Any customer-id query, kept within the scope: nobody outside it can be counted. */
export function withinScope(sql: string, scope: Scope | null | undefined): string {
  if (!scope || !('logos' in scope)) return sql;
  return `SELECT customer_id FROM (${sql.trim().replace(/;+\s*$/, '')}) WHERE customer_id IN (${holdersSql(scope)})`;
}

/** "ACE · ELITE+" or "All cards" ("All products" for a bank that also has savings and debit); short names without the bank's prefix. */
export function scopeText(scope: Scope | null | undefined, logos: Logo[]): string {
  if (!scope) return 'not decided';
  if ('all' in scope) return logos.some((l) => lineOf(l) !== 'credit_card') ? 'All products' : 'All cards';
  return scope.logos.map((id) => shortLogoName(logos.find((l) => l.logo_id === id)?.name ?? id)).join(' · ');
}

export const shortLogoName = (name: string) => name.replace(/^(YES BANK|YES|IndusInd Bank|IndusInd)\s+/i, '').replace(/\s+IndusInd Bank$/i, '').trim() || name;

/** The catalogue grouped by product type, for questions and pickers: "Credit cards: ACE, KLICK · Savings accounts: …". */
export function catalogueByLine(logos: Logo[]): { line: ProductLine; label: string; items: Logo[] }[] {
  return PRODUCT_LINES.map((line) => ({ line, label: LINE_LABEL[line], items: logos.filter((l) => lineOf(l) === line) })).filter((g) => g.items.length);
}

/**
 * The "Scope" section of the designer's status, every turn: which cards this is for, with each
 * scoped logo's fact sheet; or, when undecided, that scope comes first.
 */
export function scopeBlock(c: { scope?: Scope | null }, tenant: Pick<TenantConfig, 'warehouse' | 'issuer'> | null): string {
  const logos = logosFor(tenant);
  if (!logos.length) return '';
  if (!c.scope)
    return [
      '## Scope: NOT DECIDED (which products this is for)',
      `- Decide it first. If the brief names a product (a card, a savings account, a debit card, several, or all of them), set_scope now. If it doesn't, ask it in your first questions: "Which product is this for?" with these options (multi), grouped: ${catalogueByLine(logos.filter((l) => l.status !== 'retired'))
        .map((g) => `${g.label}: ${g.items.map((l) => shortLogoName(l.name)).join(', ')}`)
        .join(' · ')}, or all of them.`,
      '- Nothing can be built until it is set.',
    ].join('\n');
  const inScope = 'all' in c.scope ? logos : logos.filter((l) => (c.scope as { logos: string[] }).logos.includes(l.logo_id));
  return [
    `## Scope: ${scopeText(c.scope, logos)}`,
    `- Every size, rule and count is within ${'all' in c.scope ? "all the bank's products" : 'these products only'}: customers who hold one, and their activity on it. You never add a product filter yourself.`,
    'all' in c.scope
      ? '- Messages go to holders of every card, so they speak of benefits all cards share, unless you route by the "logo" signal.'
      : inScope.length > 1
        ? '- Several logos: messages must be true for all of them, or route by the "logo" signal and name each card\'s own benefits on its route.'
        : '- One logo: name the card and use its own benefits (below) as levers and words. Never quote a fee or rate as exact terms.',
    ...('all' in c.scope ? [] : inScope.map((l) => `- ${JSON.stringify(logoForAgent(l))}`)),
  ].join('\n');
}
