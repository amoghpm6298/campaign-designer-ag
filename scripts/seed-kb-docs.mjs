// Starter documents for every bank's Knowledge Base (Nimit, 2026-12-03: "seed the knowledge base on production
// across all tabs"). Adds scripts/kb-docs/*.md as documents to data/knowledge/<tenantId>.json, with the bank's name
// filled in. Re-runnable: a document already there (same filename) is left untouched, so edits survive.
// Usage: node scripts/seed-kb-docs.mjs            (every bank in server/tenants.ts)
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.env.KNOWLEDGE_DIR || resolve(here, '../data/knowledge');
const tenants = [...readFileSync(resolve(here, '../server/tenants.ts'), 'utf8').matchAll(/tenantId: '(TEN-[A-Z0-9-]+)',\s*issuer: '([^']+)'/g)].map((m) => ({ id: m[1], name: m[2] }));
if (!tenants.length) throw new Error('No banks found in server/tenants.ts');
const docs = readdirSync(join(here, 'kb-docs')).filter((f) => f.endsWith('.md'));
mkdirSync(dir, { recursive: true });
for (const t of tenants) {
  const file = join(dir, `${t.id}.json`);
  const o = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { overrides: {}, added: [], hidden: [], documents: [], off: [] };
  o.documents ??= [];
  const added = [];
  for (const f of docs) {
    const filename = f.replace(/-/g, ' ').replace(/\.md$/, '').replace(/^./, (c) => c.toUpperCase()) + '.md';
    if (o.documents.some((d) => d.filename === filename)) continue;
    const text = readFileSync(join(here, 'kb-docs', f), 'utf8').replaceAll('{BANK}', t.name);
    o.documents.push({ id: `doc-seed-${f.replace(/\.md$/, '')}`, filename, scope: 'shared', sizeBytes: Buffer.byteLength(text), uploadedAt: new Date().toISOString(), status: 'ready', text });
    added.push(filename);
  }
  writeFileSync(`${file}.tmp`, JSON.stringify(o));
  renameSync(`${file}.tmp`, file);
  console.log(`${t.id} (${t.name}): ${added.length ? `added ${added.join(', ')}` : 'already has them'}`);
}
