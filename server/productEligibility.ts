// A cross-sell product's eligibility, written in English and turned into SQL on the bank's own data (Nimit,
// 2026-12-03: "eligibility criteria in English that is auto-converted into code as per the bank", as in the
// propensity agent's cross-sell). The English is the source; the SQL is generated from it, checked, and stored beside
// the product with the count it returned. Unlike the propensity agent's Python: the query is run before it is kept
// (a failure, nobody or everyone is refused, with one retry), it fails closed (no query = nobody counted as eligible),
// and it is generated again whenever the English changes (a hash of the text it came from is kept with it).
//
//   <products dir>/<tenantId>-eligibility.json   { [product_id]: EligibilityCheck }
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { callClaude, extractJson } from './anthropic';
import { checkReadOnly, countCustomers, warehouseAvailable, warehouseSchema } from './warehouse';
import type { TenantConfig } from './tenants';

type BankTenant = Pick<TenantConfig, 'tenantId' | 'warehouse'>;

export interface EligibilityCheck {
  /** Hash of the English it was generated from: a different hash means the English changed since. */
  textHash: string;
  at: string;
  /** SELECT customer_id … on the bank's warehouse; absent when it could not be generated. */
  sql?: string;
  /** Customers it selects, and all customers, when it was checked. */
  count?: number;
  total?: number;
  /** Parts of the English the bank's data can't check (no field for them): kept as words, not in the query. */
  notChecked?: string[];
  error?: string;
}

export const textHash = (text: string) => createHash('sha1').update(text.trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex').slice(0, 16);

const fileFor = (dir: string, tenantId: string) => join(dir, `${tenantId}-eligibility.json`);

export function readChecks(dir: string, tenantId: string): Record<string, EligibilityCheck> {
  try {
    const f = fileFor(dir, tenantId);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Record<string, EligibilityCheck>) : {};
  } catch {
    return {};
  }
}

function writeCheck(dir: string, tenantId: string, id: string, check: EligibilityCheck): void {
  const all = { ...readChecks(dir, tenantId), [id]: check };
  mkdirSync(dir, { recursive: true });
  const f = fileFor(dir, tenantId);
  writeFileSync(`${f}.tmp`, JSON.stringify(all, null, 1));
  renameSync(`${f}.tmp`, f);
}

/** The check for this English, or null when there is none yet or the English changed since. */
export function currentCheck(dir: string, tenantId: string, id: string, text: string): EligibilityCheck | null {
  const c = readChecks(dir, tenantId)[id];
  return c && c.textHash === textHash(text) ? c : null;
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['sql', 'notChecked'],
  properties: {
    sql: { type: 'string', description: 'One SQLite SELECT returning a customer_id column: every customer who meets the eligibility. Empty string only if nothing in it can be checked on this data.' },
    notChecked: { type: 'array', items: { type: 'string' }, description: 'Each part of the eligibility the tables cannot check (no field for it), in the words of the eligibility text. Empty when everything is in the query.' },
  },
} as const;

const SYSTEM = `You turn a bank product's eligibility, written in plain English by the bank, into one SQLite query on the bank's data warehouse.
The query returns customer_id for every customer who meets ALL of the eligibility (includes and exclusions). Use only the tables, columns and values given; check a value against the examples given for that column. Never invent a column or a value.
Dates: the data ends on the "data as of" date; use that date, never 'now' or CURRENT_DATE.
Where the English says something the tables cannot check (there is no field for it), leave it out of the query and list it in notChecked, in the English's own words. Do not approximate it with an unrelated field.
Return one SELECT (or WITH … SELECT). No comments.`;

function schemaText(bank: string): string {
  const s = warehouseSchema(bank);
  const lines = s.tables.map((t) => `${t.table} (${t.rows} rows): ${t.columns.map((c) => `${c.name} ${c.type}${c.examples ? ` [${c.examples.slice(0, 12).join(', ')}]` : ''}`).join('; ')}`);
  return `Data as of: ${s.dataAsOf ?? 'unknown'}\nTables:\n${lines.join('\n')}`;
}

/**
 * Generates and checks the SQL for a product's English eligibility, and stores it. One model call (one more if the
 * first query fails its check). A bank without data access keeps the English only.
 */
export async function compileEligibility(tenant: BankTenant, dir: string, product: { product_id: string; product_name: string; text: string }): Promise<EligibilityCheck> {
  const hash = textHash(product.text);
  const at = new Date().toISOString();
  const bank = tenant.warehouse?.bank;
  if (!bank || !warehouseAvailable(bank)) {
    const c: EligibilityCheck = { textHash: hash, at, error: "This bank's data isn't connected, so the eligibility is kept as written and not checked." };
    writeCheck(dir, tenant.tenantId, product.product_id, c);
    return c;
  }
  const total = countCustomers(bank, 'SELECT customer_id FROM customers');
  const messages: { role: 'user' | 'assistant'; content: string }[] = [
    { role: 'user', content: `${schemaText(bank)}\n\nProduct: ${product.product_name}\nEligibility:\n${product.text}` },
  ];
  let last = 'No query was written.';
  for (let attempt = 0; attempt < 2; attempt++) {
    let parsed: { sql: string; notChecked: string[] } | null = null;
    try {
      const r = await callClaude({ system: SYSTEM, messages, maxTokens: 3000, timeoutMs: 120_000, outputConfig: { format: { type: 'json_schema', schema: SCHEMA as unknown as Record<string, unknown> } } });
      const j = extractJson<{ sql: string; notChecked: string[] }>(r.text, r.stopReason);
      if (j.ok) parsed = j.value;
      else last = `The reply could not be read: ${j.error}`;
      messages.push({ role: 'assistant', content: r.text });
    } catch (e) {
      last = (e as Error).message;
      break;
    }
    if (!parsed) continue;
    const sql = parsed.sql.trim().replace(/;+\s*$/, '');
    const notChecked = (parsed.notChecked ?? []).map(String).filter(Boolean);
    let problem = !sql ? 'Nothing in it could be checked on this data.' : checkReadOnly(sql);
    let count = 0;
    if (!problem) {
      try {
        count = countCustomers(bank, sql);
        if (count === 0) problem = 'The query selects nobody.';
        else if (count >= total) problem = 'The query selects every customer, so the eligibility is not being applied.';
      } catch (e) {
        problem = `The query failed: ${(e as Error).message}`;
      }
    }
    if (!problem) {
      const c: EligibilityCheck = { textHash: hash, at, sql, count, total, notChecked };
      writeCheck(dir, tenant.tenantId, product.product_id, c);
      return c;
    }
    last = problem;
    messages.push({ role: 'user', content: `${problem} Fix the query and return it again.` });
  }
  // Fails closed: no query, so nobody is counted as eligible until the English is fixed or checked again.
  const c: EligibilityCheck = { textHash: hash, at, error: `Couldn't turn the eligibility into a check on the data: ${last}` };
  writeCheck(dir, tenant.tenantId, product.product_id, c);
  return c;
}

const running = new Set<string>();

/** Generates the check in the background when the English has none yet or changed (after a save). */
export function scheduleCompile(tenant: BankTenant, dir: string, product: { product_id: string; product_name: string; text: string }): void {
  // Never from the test suite: a save there must not call the model.
  if (process.env.VITEST) return;
  const key = `${tenant.tenantId}:${product.product_id}`;
  if (running.has(key) || currentCheck(dir, tenant.tenantId, product.product_id, product.text)) return;
  running.add(key);
  void compileEligibility(tenant, dir, product)
    .catch(() => undefined)
    .finally(() => running.delete(key));
}

export const isCompiling = (tenantId: string, id: string) => running.has(`${tenantId}:${id}`);
