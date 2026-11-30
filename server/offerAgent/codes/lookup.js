// find_mcc_codes / find_mids - the agent's only way to get codes (ported from agent-card rules-agent/codes.py).
// Each lookup: understand (small model expands the query) -> BM25 over the library -> select (small model picks
// from the candidates ONLY) -> verify (code drops anything not in the library). Returns a trace for the UI.

import { messagesRaw } from "../../anthropic";
import { library, mccLabel, mccKnown, midInfo, isSample } from "./library.js";

const LOOKUP_MODEL = process.env.LOOKUP_MODEL || "claude-haiku-5-5";

// ---------- BM25 (small, in-memory; rebuilt when the library changes) ----------
const tok = (s) => String(s).toLowerCase().match(/[a-z0-9]+/g) || [];
class BM25 {
  constructor(docs, k1 = 1.4, b = 0.75) {
    this.docs = docs.map(tok);
    this.k1 = k1;
    this.b = b;
    this.avg = this.docs.reduce((s, d) => s + d.length, 0) / Math.max(1, this.docs.length);
    const df = new Map();
    for (const d of this.docs) for (const t of new Set(d)) df.set(t, (df.get(t) || 0) + 1);
    const n = this.docs.length;
    this.idf = new Map([...df].map(([t, c]) => [t, Math.log(1 + (n - c + 0.5) / (c + 0.5))]));
  }
  top(query, k) {
    const q = tok(query);
    const scores = [];
    this.docs.forEach((d, i) => {
      let s = 0;
      for (const t of q) {
        const idf = this.idf.get(t);
        if (!idf) continue;
        const f = d.filter((x) => x === t).length;
        if (f) s += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.length) / this.avg));
      }
      if (s > 0) scores.push([s, i]);
    });
    return scores.sort((a, b) => b[0] - a[0]).slice(0, k).map(([s, i]) => [i, Math.round(s * 100) / 100]);
  }
}
let idx = null;
function indexes() {
  const L = library();
  if (idx?.loadedAt === L.loadedAt) return idx;
  idx = {
    loadedAt: L.loadedAt,
    mcc: new BM25(L.mcc.map((r) => `${r.code} ${r.description} ${r.group} ${String(r.subgroup).replace(/_/g, " ")} ${String(r.synonyms).replace(/;/g, " ")}`)),
    mid: new BM25(L.mid.map((r) => `${r.mid} ${r.brand} ${r.legal_name} ${String(r.aliases).replace(/;/g, " ")} ${r.acquirer}`)),
  };
  return idx;
}

// ---------- small-model steps (structured output) ----------
const obj = (props, req) => ({ type: "object", properties: props, required: req || Object.keys(props), additionalProperties: false });
const STRS = { type: "array", items: { type: "string" } };
async function llm(system, user, schema, trace, label, onUsage) {
  const t0 = Date.now();
  const r = await messagesRaw({ model: LOOKUP_MODEL, max_tokens: 4000, system, messages: [{ role: "user", content: user }], output_config: { effort: "low", format: { type: "json_schema", schema } } });
  onUsage?.(r.usage, r.model);
  if (r.stop_reason === "refusal") throw new Error("lookup model declined the request");
  const out = JSON.parse(r.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
  trace.push({ step: label, model: r.model, ms: Date.now() - t0, output: out });
  return out;
}

const libNote = () => (isSample() ? "This is the SAMPLE library (agent-card) - the real Hyperface library hasn't been uploaded yet (Codes tab); results may be incomplete." : undefined);

export async function findMccCodes(query, { onUsage } = {}) {
  const trace = [];
  const L = library();
  const u = await llm(
    "You help map a description of a kind of merchant (as used in a credit-card offer: 'dining', 'travel', 'fuel', 'groceries', 'online shopping') to Merchant Category Codes (MCCs). Expand the description into short search terms that would appear in official MCC descriptions or common synonyms (e.g. 'food apps' -> restaurants, fast food, food delivery, eating places). Include sub-categories a cardholder would expect (e.g. 'travel' -> airlines, hotels, car rental, travel agencies, rail, bus). Note in intent_notes anything ambiguous (e.g. whether 'dining' includes bars).",
    `Query: ${query}`,
    obj({ search_terms: STRS, intent_notes: { type: "string" } }),
    trace, "understand", onUsage,
  );
  const q = [query, ...u.search_terms].join(" ");
  const hits = indexes().mcc.top(q, 30);
  const cands = hits.map(([i, s]) => ({ code: L.mcc[i].code, description: L.mcc[i].description, group: L.mcc[i].group, subgroup: L.mcc[i].subgroup, bm25: s }));
  trace.push({ step: "search", query: q, candidates: cands });
  if (!cands.length) return { mccs: [], also_matches: [], caveats: [`No MCC in the library matches "${query}".`], questions: [], libraryNote: libNote(), _trace: trace };
  const sel = await llm(
    "Pick the MCC codes (from the candidate list ONLY) that match what the offer means. Be complete for the intent (include brand-specific code ranges like airlines 3000-3350 when the offer means the whole category) but don't include unrelated categories. 'also_matches': short notes on what else these codes cover that the bank might not expect (e.g. '5812 also covers every dine-in restaurant, not just delivery'). 'caveats': limits of MCC rules for this offer (e.g. 'MCC can't see items bought, so groceries bought on a marketplace won't earn'). 'questions': choices the bank should make (e.g. 'Should bars (5813) count as dining?').",
    `Query: ${query}\nIntent notes: ${u.intent_notes}\nCandidates:\n${JSON.stringify(cands)}`,
    obj({ selected: { type: "array", items: obj({ code: { type: "string" }, why: { type: "string" } }) }, also_matches: STRS, caveats: STRS, questions: STRS }),
    trace, "select", onUsage,
  );
  const known = new Set(cands.map((c) => c.code));
  const mccs = [];
  const dropped = [];
  for (const s of sel.selected) {
    if (known.has(s.code) && mccKnown(s.code)) {
      const r = L.mcc.find((x) => x.code === s.code);
      mccs.push({ code: s.code, label: r.description, group: [r.group, r.subgroup].filter(Boolean).join("."), range: r.lo !== r.hi ? r.hi - r.lo + 1 : undefined, why: s.why });
    } else dropped.push(s.code);
  }
  trace.push({ step: "verify", kept: mccs.map((m) => m.code), dropped_not_in_library: dropped });
  return { mccs, also_matches: sel.also_matches, caveats: sel.caveats, questions: sel.questions, libraryNote: libNote(), _trace: trace };
}

export async function findMids(query, { onUsage } = {}) {
  const trace = [];
  const L = library();
  const u = await llm(
    "You help find specific merchants (brands) in a card Merchant ID (MID) library, for a credit-card offer like '10% cashback at Swiggy'. Extract the brand names meant, plus likely aliases or legal-entity names (e.g. Swiggy -> Bundl Technologies; Zomato -> Eternal). Note in intent_notes whether the offer means all of a brand's businesses or only some (e.g. Swiggy food vs Instamart).",
    `Query: ${query}`,
    obj({ brands: STRS, aliases: STRS, intent_notes: { type: "string" } }),
    trace, "understand", onUsage,
  );
  const q = [query, ...u.brands, ...u.aliases].join(" ");
  const hits = indexes().mid.top(q, 30);
  const cands = hits.map(([i, s]) => ({ mid: L.mid[i].mid, brand: L.mid[i].brand, legal_name: L.mid[i].legal_name, mcc: L.mid[i].mcc, acquirer: L.mid[i].acquirer, is_aggregator: L.mid[i].is_aggregator, bm25: s }));
  trace.push({ step: "search", query: q, candidates: cands });
  if (!cands.length) return { mids: [], ambiguities: [], warnings: [`No merchant in the MID library matches "${query}" - its MIDs have to come from the bank or acquirer.`], libraryNote: libNote(), _trace: trace };
  const sel = await llm(
    "Pick the MIDs (from the candidate list ONLY) belonging to the merchant(s) the offer means. Include every MID of that brand (all acquirers) unless the offer clearly means only part of it. 'ambiguities': where the brand spans different kinds of business (different MCCs, e.g. food vs grocery) and the bank should choose. Never select a payment-aggregator master MID for a brand.",
    `Query: ${query}\nIntent notes: ${u.intent_notes}\nCandidates:\n${JSON.stringify(cands)}`,
    obj({ selected: { type: "array", items: obj({ mid: { type: "string" }, why: { type: "string" } }) }, ambiguities: STRS }),
    trace, "select", onUsage,
  );
  const mids = [];
  const dropped = [];
  const warnings = [];
  const inCands = new Set(cands.map((c) => c.mid));
  for (const s of sel.selected) {
    const r = midInfo(s.mid);
    if (!r || !inCands.has(s.mid)) {
      dropped.push(s.mid);
      continue;
    }
    if (r.is_aggregator) {
      warnings.push(`${r.mid} is a payment-aggregator master MID (${r.brand}) shared by thousands of merchants - an offer on it would pay all of them. Left out.`);
      continue;
    }
    mids.push({ mid: r.mid, brand: r.brand, legal_name: r.legal_name, mcc: r.mcc, mcc_label: mccLabel(r.mcc), acquirer: r.acquirer, why: s.why });
  }
  const aggs = cands.filter((c) => c.is_aggregator && tok(query).some((t) => tok(`${c.brand} ${c.legal_name}`).includes(t)));
  if (!mids.length && aggs.length) warnings.push(`${aggs.map((a) => a.brand).join(", ")} is a payment aggregator - its master MID is shared by thousands of merchants, so an offer can't target it. Name the actual merchant(s) instead.`);
  if (mids.length) warnings.push("An offer can only match MIDs on its list - a new MID for this brand (new acquirer, new outlet) won't earn until it's added to the saved list in Manage Lists.");
  trace.push({ step: "verify", kept: mids.map((m) => m.mid), dropped_not_in_library: dropped });
  return { mids, ambiguities: sel.ambiguities, warnings, libraryNote: libNote(), _trace: trace };
}
