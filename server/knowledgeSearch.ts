// Knowledge search for the Journey and Campaign agents (Nimit, 2026-12-03), modelled on the propensity agent's
// retrieval (services/kb_retrieval.py, services/governed_context.py): three rankings fused by reciprocal-rank fusion.
//   1. BM25 (Okapi, k1 1.5, b 0.75, the rank_bm25 idf floor) over title + topic + text, the query widened by a bank
//      glossary (dormant ≈ inactive ≈ inoperative, AMB ≈ average balance, FD ≈ fixed deposit…).
//   2. Embeddings: bge-small-en-v1.5 (the propensity model), run locally through @huggingface/transformers; cosine.
//   3. Keyword match on the title: the share of the query's words (glossary-widened) in the note's title.
// A relevance gate drops anything with no keyword signal and a weak meaning signal, so a small knowledge base never
// surfaces an unrelated note just because it is the only one. Documents are indexed in ~1,500-character passages
// (overlapping), so a match deep inside a long document is still found. Switched-off notes and documents are never
// indexed. Any failure returns nothing (the designer carries on); embeddings failing falls back to BM25 + keyword.
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knowledgeFor } from './knowledgeOverrides';
import { docsForAgent } from '../src/data/knowledgeShape';
import { knowledgeForPrompt, type KnowledgeBase, type KnowledgeEntry } from './knowledge';

const here = dirname(fileURLToPath(import.meta.url));
const RRF_K = 60;
/** The model that picks knowledge for a question (Claude Haiku 5.5). */
const SEARCH_MODEL = 'claude-haiku-5-5';
/** How many the designer gets back: the 3 most relevant (Nimit, 2026-12-03). */
const HAIKU_TOP_K = 3;
const PASSAGE = 1500;
const OVERLAP = 200;
/** bge cosines sit high even for unrelated text; below this a meaning-only match is noise. */
const COSINE_FLOOR = 0.62;

const STOPWORDS = new Set(
  'the a an for of with and or to in on by is are was be who what which find show me give list do does all any that this from get build their they them it its as at how when where why can should would will about into than then there these those our your we you not no'.split(' '),
);

/**
 * The bank's glossary: words that mean the same thing here. A query word pulls in its group, so "dormant" finds a
 * note that only says "inactive". Kept small and literal; add to it as the knowledge base grows.
 */
const GLOSSARY: string[][] = [
  ['dormant', 'inactive', 'inoperative', 'lapsed', 'gone quiet'],
  ['amb', 'average balance', 'average monthly balance'],
  ['fd', 'fixed deposit', 'term deposit'],
  ['rd', 'recurring deposit'],
  ['emi', 'instalment', 'installment', 'equated monthly'],
  ['kyc', 'know your customer', 'video kyc'],
  ['salary', 'payroll', 'salary credit'],
  ['autopay', 'mandate', 'nach', 'standing instruction', 'auto debit', 'upi autopay'],
  ['casa', 'current and savings', 'deposits'],
  ['festive', 'diwali', 'festival', 'christmas', 'season', 'seasonal'],
  ['churn', 'attrition', 'closure', 'leaving', 'drifting'],
  ['activate', 'activation', 'first purchase', 'first spend', 'first transaction'],
  ['reward', 'rewards', 'points', 'cashback', 'redeem', 'redemption'],
  ['control group', 'holdout', 'held back'],
  ['whatsapp', 'wa'],
  ['sms', 'text message'],
  ['upi', 'unified payments'],
  ['npa', 'fraud', 'non performing'],
  ['dnc', 'do not contact', 'do not disturb'],
  ['rupee', 'rupees', '₹', 'inr', 'lakh', 'crore'],
  ['tone', 'voice', 'wording', 'copy', 'language'],
  ['rbi', 'regulator', 'regulation', 'compliance'],
  ['debit card', 'debit'],
  ['credit card', 'card'],
  ['minimum balance', 'min balance', 'below minimum'],
];

const tokens = (text: string): string[] => (text.toLowerCase().match(/[a-z0-9₹]+/g) ?? []).filter((w) => w.length > 1 && !STOPWORDS.has(w));

/** The query's words plus every glossary group it touches (by a word or a whole phrase). */
export function expandQuery(query: string): string[] {
  const q = ` ${query.toLowerCase()} `;
  const out = new Set(tokens(query));
  for (const group of GLOSSARY) {
    const hit = group.some((term) => (term.includes(' ') ? q.includes(` ${term} `) || q.includes(term) : out.has(term)));
    if (hit) for (const term of group) for (const t of tokens(term)) out.add(t);
  }
  return [...out];
}

export interface KnowledgeHit {
  id: string;
  kind: 'note' | 'document';
  title: string;
  /** A note's topic, or the document's filename. */
  from: string;
  text: string;
  score: number;
}

interface Item {
  id: string;
  kind: 'note' | 'document';
  title: string;
  from: string;
  text: string;
  toks: string[];
  titleToks: Set<string>;
}

/** What the designer always reads in full (knowledgeForDesigner); everything else is found by search. */
export const ALWAYS_SENT_CATEGORIES = new Set(['Channel costs & availability', 'Preferences', 'Operational constraints', 'Events calendar']);
export const isAlwaysSent = (e: KnowledgeEntry) => (e.kind ?? 'note') !== 'note' || ALWAYS_SENT_CATEGORIES.has(e.category);

function itemsFor(tenantId: string): Item[] {
  const kb = knowledgeFor(tenantId);
  const items: Item[] = [];
  for (const e of kb.entries) {
    if (e.off || isAlwaysSent(e)) continue;
    const text = e.value;
    items.push({ id: e.id, kind: 'note', title: e.label, from: e.category, text, toks: tokens(`${e.label} ${e.category} ${text}`), titleToks: new Set(tokens(e.label)) });
  }
  for (const d of docsForAgent(kb.documents, tenantId)) {
    if (d.off || !d.text) continue;
    const t = d.text;
    let n = 0;
    for (let at = 0; at < t.length; at += PASSAGE - OVERLAP) {
      const part = t.slice(at, at + PASSAGE);
      items.push({ id: `${d.id}#${n}`, kind: 'document', title: `${d.filename}${t.length > PASSAGE ? ` (part ${n + 1})` : ''}`, from: d.filename, text: part, toks: tokens(`${d.filename} ${part}`), titleToks: new Set(tokens(d.filename)) });
      n++;
      if (at + PASSAGE >= t.length) break;
    }
  }
  return items;
}

/** BM25 Okapi scores (rank_bm25's formula, including its idf floor for very common words). */
export function bm25(corpus: string[][], query: string[], k1 = 1.5, b = 0.75, epsilon = 0.25): number[] {
  const N = corpus.length;
  if (!N || !query.length) return corpus.map(() => 0);
  const avgdl = corpus.reduce((s, d) => s + d.length, 0) / N;
  const df = new Map<string, number>();
  for (const d of corpus) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = new Map<string, number>();
  let idfSum = 0;
  const negative: string[] = [];
  for (const [w, f] of df) {
    const v = Math.log(N - f + 0.5) - Math.log(f + 0.5);
    idf.set(w, v);
    idfSum += v;
    if (v < 0) negative.push(w);
  }
  const floor = epsilon * (idfSum / Math.max(1, df.size));
  for (const w of negative) idf.set(w, floor);
  return corpus.map((d) => {
    const tf = new Map<string, number>();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    let s = 0;
    for (const q of query) {
      const f = tf.get(q) ?? 0;
      if (!f) continue;
      s += (idf.get(q) ?? 0) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avgdl)));
    }
    return s;
  });
}

// ---- embeddings (best effort) -------------------------------------------------------------------
type Embedder = (texts: string[], opts: { pooling: 'cls'; normalize: true }) => Promise<{ tolist: () => number[][] }>;
let embedder: Promise<Embedder | null> | null = null;
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
function getEmbedder(): Promise<Embedder | null> {
  if (process.env.KNOWLEDGE_EMBEDDINGS === 'off') return Promise.resolve(null);
  embedder ??= (async () => {
    try {
      const t = await import('@huggingface/transformers');
      // The model is downloaded once into data/models (kept across deploys), never into node_modules.
      t.env.cacheDir = process.env.MODELS_DIR || resolve(here, '../data/models');
      t.env.allowLocalModels = true;
      return (await t.pipeline('feature-extraction', 'Xenova/bge-small-en-v1.5', { dtype: 'fp32' })) as unknown as Embedder;
    } catch (e) {
      console.warn('[knowledgeSearch] embeddings unavailable, using BM25 and keywords only:', (e as Error).message);
      return null;
    }
  })();
  return embedder;
}
const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0); // vectors are normalised

/** Per bank: the items and their vectors, rebuilt only when the knowledge changes. */
const cache = new Map<string, { key: string; items: Item[]; vecs: number[][] | null }>();
const keyOf = (items: Item[]) => createHash('sha1').update(items.map((i) => `${i.id}\u0000${i.title}\u0000${i.text}`).join('\u0001')).digest('hex');

async function indexFor(tenantId: string, given?: Item[]): Promise<{ items: Item[]; vecs: number[][] | null }> {
  const items = given ?? itemsFor(tenantId);
  const key = keyOf(items);
  const hit = cache.get(tenantId);
  if (hit && hit.key === key) return hit;
  let vecs: number[][] | null = null;
  const emb = await getEmbedder();
  if (emb && items.length) {
    try {
      vecs = [];
      for (let i = 0; i < items.length; i += 32) {
        const batch = items.slice(i, i + 32).map((it) => `${it.title}. ${it.text}`.slice(0, 2000));
        vecs.push(...(await emb(batch, { pooling: 'cls', normalize: true })).tolist());
      }
    } catch (e) {
      console.warn('[knowledgeSearch] embedding the knowledge base failed:', (e as Error).message);
      vecs = null;
    }
  }
  const entry = { key, items, vecs };
  cache.set(tenantId, entry);
  return entry;
}

/** Warm the index (and the model) at the start of a turn, so the first search is quick. Never throws. */
export async function warmKnowledgeSearch(tenantId: string): Promise<void> {
  try {
    await indexFor(tenantId);
  } catch {
    /* search still works, just slower the first time */
  }
}

const rankPositions = (scores: number[]) => {
  const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
  const pos = new Array<number>(scores.length);
  order.forEach(([, i], p) => (pos[i] = p));
  return pos;
};

/**
 * The notes and document passages that best answer the query, best first. Never throws: [] on any failure.
 * Haiku picks the 3 most relevant (Nimit, 2026-12-03: "just use haiku"): it reads the title and first line of every
 * searchable note and document passage and returns the ids that answer the question, so a document isn't crowded out by notes that share its words. The ranked search
 * below is the fallback when Haiku fails, and in tests.
 */
export async function searchKnowledge(tenantId: string, query: string, topK = HAIKU_TOP_K): Promise<KnowledgeHit[]> {
  const q = String(query ?? '').trim();
  if (!q) return [];
  if (!process.env.VITEST) {
    try {
      const items = itemsFor(tenantId);
      if (!items.length) return [];
      // Haiku reads each item's title and first line only (Nimit, 2026-12-03): short, and enough to choose.
      const firstLine = (t: string) => (t.trim().split(/\n|(?<=[.!?])\s/)[0] ?? '').slice(0, 220);
      const list = items.map((i) => `[${i.id}] ${i.kind === 'document' ? 'DOCUMENT' : 'NOTE'} ${i.title} (${i.from}): ${firstLine(i.text)}`).join('\n');
      const { callClaude } = await import('./anthropic');
      const r = await callClaude({
        model: SEARCH_MODEL,
        maxTokens: 1_000,
        timeoutMs: 20_000,
        system: `You search a bank's knowledge base for a campaign designer. Return the ids of up to ${topK} notes or document passages that help answer the question, best first. Prefer what is specific to the question over general background. A document passage is as good as a note. Return none rather than something unrelated.`,
        messages: [{ role: 'user', content: `Question: ${q}\n\nKnowledge base (one item per line, [id] first):\n${list}` }],
        outputConfig: { effort: 'low', format: { type: 'json_schema', schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'], additionalProperties: false } } },
      });
      const ids = [...new Set((JSON.parse(r.text) as { ids: string[] }).ids)].slice(0, topK);
      return ids
        .map((id, n) => {
          const it = items.find((x) => x.id === id);
          return it ? { id: it.id, kind: it.kind, title: it.title, from: it.from, text: it.text, score: Math.round((1 / (n + 1)) * 100) / 100 } : null;
        })
        .filter((h): h is KnowledgeHit => !!h);
    } catch (e) {
      console.warn('[knowledgeSearch] Haiku failed, using ranked search:', (e as Error).message);
    }
  }
  return rankItems(tenantId, undefined, q, topK);
}

/**
 * The same search over any short list (2026-12-03: the Certified Cohorts, `find_cohorts`): keyword (BM25), meaning and
 * title match with the bank's glossary, and the same relevance gate, so nothing comes back when nothing fits. `index`
 * names the list's own cache (never a bank id); its vectors are rebuilt only when the list changes.
 */
export async function searchList(index: string, list: { id: string; title: string; from: string; text: string }[], query: string, topK = 3): Promise<KnowledgeHit[]> {
  const items: Item[] = list.map((x) => ({ ...x, kind: 'note', toks: tokens(`${x.title} ${x.from} ${x.text}`), titleToks: new Set(tokens(x.title)) }));
  return rankItems(index, items, query, topK);
}

async function rankItems(cacheId: string, given: Item[] | undefined, query: string, topK: number): Promise<KnowledgeHit[]> {
  try {
    const q = String(query ?? '').trim();
    if (!q) return [];
    const { items, vecs } = await indexFor(cacheId, given);
    if (!items.length) return [];
    const qToks = expandQuery(q);
    const lex = bm25(
      items.map((i) => i.toks),
      qToks,
    );
    const kw = items.map((i) => (qToks.length ? qToks.filter((t) => i.titleToks.has(t)).length / qToks.length : 0));
    let cos: number[] | null = null;
    if (vecs) {
      const emb = await getEmbedder();
      if (emb) {
        try {
          const [qv] = (await emb([QUERY_PREFIX + q], { pooling: 'cls', normalize: true })).tolist();
          cos = vecs.map((v) => cosine(qv, v));
        } catch {
          cos = null;
        }
      }
    }
    const lexPos = rankPositions(lex);
    const kwPos = rankPositions(kw);
    const cosPos = cos ? rankPositions(cos) : null;
    const scored = items
      .map((it, i) => {
        // The gate: a keyword signal (BM25 or title) or a strong meaning signal, or it is not an answer.
        const relevant = lex[i] > 0 || kw[i] > 0 || (cos !== null && cos[i] >= COSINE_FLOOR);
        if (!relevant) return null;
        // A ranking votes only for what it actually matched: a zero score is no vote, not a low one.
        let s = 0;
        if (lex[i] > 0) s += 1 / (RRF_K + lexPos[i]);
        if (kw[i] > 0) s += 1 / (RRF_K + kwPos[i]);
        if (cosPos && cos) s += 1 / (RRF_K + cosPos[i]);
        return { it, s };
      })
      .filter((x): x is { it: Item; s: number } => !!x)
      .sort((a, b) => b.s - a.s)
      .slice(0, topK);
    return scored.map(({ it, s }) => ({ id: it.id, kind: it.kind, title: it.title, from: it.from, text: it.text, score: Math.round(s * 10000) / 10000 }));
  } catch (e) {
    console.warn('[knowledgeSearch] search failed:', (e as Error).message);
    return [];
  }
}

/** Full notes and documents by id (a passage id reads its whole document, capped). Switched-off ones are not found. */
export function readKnowledge(tenantId: string, ids: string[]): { found: { id: string; kind: 'note' | 'document'; title: string; text: string; truncated?: boolean }[]; notFound: string[] } {
  const kb = knowledgeFor(tenantId);
  const docs = docsForAgent(kb.documents, tenantId).filter((d) => !d.off);
  const found: { id: string; kind: 'note' | 'document'; title: string; text: string; truncated?: boolean }[] = [];
  const notFound: string[] = [];
  const CAP = 12_000;
  for (const raw of ids.slice(0, 10)) {
    const id = String(raw);
    const e = kb.entries.find((x) => x.id === id && !x.off);
    if (e) {
      found.push({ id, kind: 'note', title: e.label, text: e.value });
      continue;
    }
    const d = docs.find((x) => x.id === id.split('#')[0]);
    if (d?.text) {
      found.push({ id: d.id, kind: 'document', title: d.filename, text: d.text.slice(0, CAP), ...(d.text.length > CAP ? { truncated: true } : {}) });
      continue;
    }
    notFound.push(id);
  }
  return { found, notFound };
}

/** The contents list the designer gets instead of the searchable notes' full text: one line each. */
export function knowledgeContents(kb: KnowledgeBase, tenantId: string): string[] {
  const lines = kb.entries.filter((e) => !e.off && !isAlwaysSent(e)).map((e) => `- ${e.label} (${e.category}) [${e.id}]`);
  for (const d of docsForAgent(kb.documents, tenantId)) if (!d.off) lines.push(`- ${d.filename} (document) [${d.id}]`);
  return lines;
}

/**
 * The knowledge block of the designer's instructions: About the bank, Definitions, Playbooks, the bank's settings and
 * its calendar in full (as before), then the general notes and documents as a contents list to search.
 */
export function knowledgeForDesigner(kb: KnowledgeBase, tenantId: string): string {
  const always = knowledgeForPrompt({ ...kb, entries: kb.entries.filter(isAlwaysSent), documents: [] }, tenantId);
  const contents = knowledgeContents(kb, tenantId);
  if (!contents.length) return always;
  return [
    always,
    '',
    '## More in the knowledge base: search it',
    "These general notes and the team's documents are listed by title only. Before you design, call search_knowledge for what the design depends on (the product, why these customers behave as they do, the season, any rule you are unsure of); call read_knowledge for a whole note or document. Use what you find. Never assume what a note says without reading it.",
    ...contents,
  ].join('\n');
}
