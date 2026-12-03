// English in, a checked query out (2026-12-03): the one compiler behind the cross-sell catalogue's eligibility
// (server/productEligibility.ts) and Cohorts (server/cohorts.ts). Sonnet turns plain English into one SQLite query on
// the bank's warehouse (given the schema, example values and the data's as-of date) and lists the parts the data
// can't check. The query is run before it is accepted: a failure, nobody or everyone is refused, with one retry.
import { callClaude, extractJson } from './anthropic';
import { checkReadOnly, countCustomers, warehouseSchema } from './warehouse';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['sql', 'notChecked'],
  properties: {
    sql: { type: 'string', description: 'One SQLite SELECT returning a customer_id column: every customer who meets the eligibility. Empty string only if nothing in it can be checked on this data.' },
    notChecked: { type: 'array', items: { type: 'string' }, description: 'Each part of the eligibility the tables cannot check (no field for it), in the words of the eligibility text. Empty when everything is in the query.' },
  },
} as const;

const SYSTEM = `You turn a description of which customers qualify (a product's eligibility, or a customer cohort), written in plain English by the bank, into one SQLite query on the bank's data warehouse.
The query returns customer_id for every customer who meets ALL of it (includes and exclusions). Use only the tables, columns and values given; check a value against the examples given for that column. Never invent a column or a value.
Dates: write the data's last day ("data as of") as the literal '{{ASOF}}', quotes included, wherever a date is relative to today (e.g. date('{{ASOF}}', '-90 days')), never as a fixed date and never 'now' or CURRENT_DATE; and count only rows on or before '{{ASOF}}'. The same query is then run as of past days too.
Where the English says something the tables cannot check (there is no field for it), leave it out of the query and list it in notChecked, in the English's own words. Do not approximate it with an unrelated field.
Return one SELECT (or WITH … SELECT). No comments.`;

function schemaText(bank: string): string {
  const s = warehouseSchema(bank);
  const lines = s.tables.map((t) => `${t.table} (${t.rows} rows): ${t.columns.map((c) => `${c.name} ${c.type}${c.examples ? ` [${c.examples.slice(0, 12).join(', ')}]` : ''}`).join('; ')}`);
  return `Data as of: ${s.dataAsOf ?? 'unknown'}\nTables:\n${lines.join('\n')}`;
}


/** `template` keeps '{{ASOF}}' (so it can be run as of any day: a cohort's trend); `sql` is it as of the data's last day. */
export type SqlResult = { sql: string; template: string; count: number; total: number; notChecked: string[] } | { error: string };

/** A query as of one day: '{{ASOF}}' becomes that day. */
export const asOf = (template: string, day: string) => template.replace(/'\{\{ASOF\}\}'/g, `'${day}'`).replace(/\{\{ASOF\}\}/g, day);

/** Runs a query on the bank's data (read-only) and checks it: not nobody, not everyone. */
export function checkSql(bank: string, raw: string): { sql: string; template: string; count: number; total: number } | { error: string } {
  const template = raw.trim().replace(/;+\s*$/, '');
  const sql = asOf(template, warehouseSchema(bank).dataAsOf ?? new Date().toISOString().slice(0, 10));
  const ro = !sql ? 'There is no query.' : checkReadOnly(sql);
  if (ro) return { error: ro };
  try {
    const total = countCustomers(bank, 'SELECT customer_id FROM customers');
    const count = countCustomers(bank, sql);
    if (count === 0) return { error: 'The query selects nobody.' };
    if (count >= total) return { error: 'The query selects every customer, so the rule is not being applied.' };
    return { sql, template, count, total };
  } catch (e) {
    return { error: `The query failed: ${(e as Error).message}` };
  }
}

/** Plain English → a checked query. `kind` names what it is for the model ("Product", "Cohort"). */
export async function englishToSql(bank: string, kind: string, name: string, text: string): Promise<SqlResult> {
  const messages: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: `${schemaText(bank)}\n\n${kind}: ${name}\nWho qualifies:\n${text}` }];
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
    if (!parsed.sql.trim()) {
      last = 'Nothing in it could be checked on this data.';
      messages.push({ role: 'user', content: `${last} Write a query for the parts that can be checked.` });
      continue;
    }
    const c = checkSql(bank, parsed.sql);
    if ('sql' in c) return { ...c, notChecked: (parsed.notChecked ?? []).map(String).filter(Boolean) };
    last = c.error;
    messages.push({ role: 'user', content: `${c.error} Fix the query and return it again.` });
  }
  return { error: last };
}
