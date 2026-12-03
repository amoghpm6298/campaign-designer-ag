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
import { englishToSql } from './sqlFromEnglish';
import { warehouseAvailable } from './warehouse';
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
  const r = await englishToSql(bank, 'Product', product.product_name, product.text);
  if ('sql' in r) {
    const c: EligibilityCheck = { textHash: hash, at, sql: r.sql, count: r.count, total: r.total, notChecked: r.notChecked };
    writeCheck(dir, tenant.tenantId, product.product_id, c);
    return c;
  }
  const last = r.error;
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
