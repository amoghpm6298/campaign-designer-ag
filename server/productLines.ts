// The bank's product types (Nimit, 2026-12-02: Smart Engage is bank-wide). Every catalogue entry in
// server/logos.json is one of these; card logos carry no `line` and are credit cards. A flow, campaign, offer or
// benefit is for one or more catalogue entries (its scope), so its product types come from those.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allOverrides, catalogueVersion } from './catalogue';

export type ProductLine = 'credit_card' | 'savings' | 'debit_card';
export const PRODUCT_LINES: ProductLine[] = ['credit_card', 'savings', 'debit_card'];
export const LINE_LABEL: Record<ProductLine, string> = { credit_card: 'Credit cards', savings: 'Savings accounts', debit_card: 'Debit cards' };
/** One of a line's items, in words ("a credit card"). */
export const LINE_ITEM: Record<ProductLine, string> = { credit_card: 'credit card', savings: 'savings account', debit_card: 'debit card' };

const here = dirname(fileURLToPath(import.meta.url));
let lines: Map<string, ProductLine> | null = null;
let linesAt = -1;
/** Every catalogue id's product type, across all banks, with the banks' own added products. */
function lineMap(): Map<string, ProductLine> {
  if (!lines || linesAt !== catalogueVersion()) {
    linesAt = catalogueVersion();
    const raw = JSON.parse(readFileSync(join(here, 'logos.json'), 'utf8')) as Record<string, unknown>;
    lines = new Map();
    for (const [k, list] of Object.entries(raw)) {
      if (k.startsWith('_') || !Array.isArray(list)) continue;
      for (const e of list as { logo_id: string; line?: ProductLine }[]) lines.set(e.logo_id, e.line ?? 'credit_card');
    }
    for (const [id, e] of Object.entries(allOverrides())) if (e) lines.set(id, e.line ?? 'credit_card');
  }
  return lines;
}

/** A catalogue id's product type (an unknown id is treated as a credit card, as every id was before). */
export const lineOfId = (id: string): ProductLine => lineMap().get(id) ?? 'credit_card';

/** Whether a bank's catalogue has a product type (e.g. savings accounts). */
export function bankHasLine(bank: string, line: ProductLine): boolean {
  const raw = JSON.parse(readFileSync(join(here, 'logos.json'), 'utf8')) as Record<string, unknown>;
  const list = raw[bank];
  return Array.isArray(list) && list.some((e: { line?: ProductLine }) => (e.line ?? 'credit_card') === line);
}

/** The ids of a scope split by product type. */
export function idsByLine(ids: string[]): Record<ProductLine, string[]> {
  const out: Record<ProductLine, string[]> = { credit_card: [], savings: [], debit_card: [] };
  for (const id of ids) out[lineOfId(id)].push(id);
  return out;
}

/** The product types a scope covers: all three for "all", else those of its ids. */
export function linesOfScope(scope: { logos: string[] } | { all: true } | null | undefined): ProductLine[] {
  if (!scope) return [];
  if ('all' in scope) return [...PRODUCT_LINES];
  const by = idsByLine(scope.logos);
  return PRODUCT_LINES.filter((l) => by[l].length);
}
