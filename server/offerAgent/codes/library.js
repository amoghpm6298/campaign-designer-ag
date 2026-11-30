// The code library: MCCs, MIDs and small code tables (POS entry modes...). The ONLY source of codes for the agent
// (same rule and file format as the agent-card rules assistant). Starts with agent-card's sample; replaced by the
// real Hyperface library uploaded from the app's Codes tab.
//
// Storage: data/library/{mcc,mid}.json (+ meta) on the server - outside the code, so deploys never overwrite it -
// with every previous version kept under data/library/history/. Upload flow: stage (validate + show what would
// change) -> apply.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.cwd();
let DIR = path.join(ROOT, "data", "offer-codes");
let HIST = path.join(DIR, "history");
// tests point the library at a scratch folder so they never touch the real one
export function _useDirForTests(dir) {
  DIR = dir;
  HIST = path.join(dir, "history");
  cache = null;
}
const SAMPLE = path.join(HERE, "sample");

// ---------- columns (uploads may name them differently; matched case/space-insensitively) ----------
export const COLUMNS = {
  mcc: {
    key: "code",
    fields: {
      code: { required: true, names: ["code", "mcc", "mcccode", "merchantcategorycode", "mcccodes", "categorycode"] },
      description: { required: true, names: ["description", "desc", "mccdescription", "name", "categoryname", "label", "merchantcategory"] },
      group: { names: ["group", "category", "categorygroup", "vertical"] },
      subgroup: { names: ["subgroup", "subcategory", "subvertical"] },
      synonyms: { names: ["synonyms", "keywords", "aliases", "tags", "searchterms"] },
    },
  },
  mid: {
    key: "mid",
    fields: {
      mid: { required: true, names: ["mid", "merchantid", "midcode", "merchantidentifier"] },
      brand: { required: true, names: ["brand", "brandname", "merchantname", "merchant", "dba", "displayname", "name"] },
      legal_name: { names: ["legalname", "registeredname", "entityname", "companyname", "merchantlegalname"] },
      mcc: { names: ["mcc", "mcccode", "merchantcategorycode"] },
      acquirer: { names: ["acquirer", "acquiringbank", "acquirerbank", "bank", "pa", "paymentaggregatorname"] },
      is_aggregator: { names: ["isaggregator", "aggregator", "aggregatorflag", "ispa", "masterpa"] },
      aliases: { names: ["aliases", "synonyms", "keywords", "tags", "othernames"] },
    },
  },
};
const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// header -> field, for one kind
export function mapColumns(kind, headers) {
  const spec = COLUMNS[kind].fields;
  const mapping = {};
  const used = new Set();
  for (const [field, f] of Object.entries(spec)) {
    const h = headers.find((x) => !used.has(x) && (squash(x) === squash(field) || f.names.includes(squash(x))));
    if (h) {
      mapping[field] = h;
      used.add(h);
    }
  }
  return { mapping, unmapped: headers.filter((h) => !used.has(h)), missing: Object.entries(spec).filter(([k, f]) => f.required && !mapping[k]).map(([k]) => k) };
}

const MCC_RE = /^(\d{4})(?:\s*-\s*(\d{4}))?$/;
export function parseMcc(code) {
  const m = MCC_RE.exec(String(code ?? "").trim());
  if (!m) return null;
  const lo = Number(m[1]);
  const hi = Number(m[2] || m[1]);
  return lo <= hi ? { lo, hi, code: m[2] ? `${m[1]}-${m[2]}` : m[1] } : null;
}
const truthy = (v) => /^(true|yes|y|1)$/i.test(String(v ?? "").trim());
const list = (v) => String(v ?? "").split(/[;|]/).map((s) => s.trim()).filter(Boolean).join(";");

// Rows (objects keyed by the file's headers) -> clean rows + per-row errors.
export function cleanRows(kind, rows) {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const { mapping, unmapped, missing } = mapColumns(kind, headers);
  const out = [];
  const errors = [];
  const seen = new Map();
  if (missing.length) return { rows: [], errors: [{ row: 0, error: `missing required column(s): ${missing.join(", ")} (found: ${headers.join(", ") || "none"})` }], mapping, unmapped, missing };
  rows.forEach((raw, i) => {
    const get = (f) => (mapping[f] ? String(raw[mapping[f]] ?? "").trim() : "");
    const n = i + 2; // spreadsheet row number (header is row 1)
    if (Object.values(raw).every((v) => String(v ?? "").trim() === "")) return; // blank line
    if (kind === "mcc") {
      const p = parseMcc(get("code"));
      if (!p) return errors.push({ row: n, error: `code "${get("code")}" isn't a 4-digit MCC or a range like 3000-3350` });
      if (!get("description")) return errors.push({ row: n, error: `MCC ${p.code} has no description` });
      if (seen.has(p.code)) return errors.push({ row: n, error: `MCC ${p.code} appears twice (also row ${seen.get(p.code)})` });
      seen.set(p.code, n);
      out.push({ code: p.code, description: get("description"), group: get("group"), subgroup: get("subgroup"), synonyms: list(get("synonyms")) });
    } else {
      const mid = get("mid");
      if (!mid) return errors.push({ row: n, error: "empty MID" });
      if (!get("brand")) return errors.push({ row: n, error: `MID ${mid} has no brand / merchant name` });
      const mcc = get("mcc");
      if (mcc && !parseMcc(mcc)) return errors.push({ row: n, error: `MID ${mid}: MCC "${mcc}" isn't a 4-digit code` });
      if (seen.has(mid)) return errors.push({ row: n, error: `MID ${mid} appears twice (also row ${seen.get(mid)})` });
      seen.set(mid, n);
      out.push({ mid, brand: get("brand"), legal_name: get("legal_name"), mcc, acquirer: get("acquirer"), is_aggregator: truthy(get("is_aggregator")), aliases: list(get("aliases")) });
    }
  });
  return { rows: out, errors, mapping, unmapped, missing };
}

// ---------- minimal CSV (quotes supported) for the bundled sample ----------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell), rows.push(row), (row = []), (cell = "");
    } else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ""])));
}

// ---------- the live library (cached; reloaded after an upload) ----------
let cache = null;
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
function load() {
  const lib = { mcc: [], mid: [], misc: {}, meta: {} };
  for (const kind of ["mcc", "mid"]) {
    const f = path.join(DIR, `${kind}.json`);
    if (fs.existsSync(f)) {
      const d = readJson(f);
      lib[kind] = d.rows;
      lib.meta[kind] = d.meta;
    } else {
      lib[kind] = cleanRows(kind, parseCsv(fs.readFileSync(path.join(SAMPLE, `${kind}.csv`), "utf8"))).rows;
      lib.meta[kind] = { source: "sample", version: "agent-card sample 2026-10-21", count: lib[kind].length, note: "Sample library from the agent-card project - upload the real Hyperface library in the Codes tab." };
    }
  }
  for (const r of parseCsv(fs.readFileSync(path.join(SAMPLE, "codes_misc.csv"), "utf8"))) (lib.misc[r.table] ||= {})[r.code] = r;
  for (const r of lib.mcc) Object.assign(r, (({ lo, hi }) => ({ lo, hi }))(parseMcc(r.code)));
  lib.midById = new Map(lib.mid.map((r) => [r.mid, r]));
  lib.loadedAt = new Date().toISOString();
  return lib;
}
export const library = () => (cache ||= load());
export const reload = () => (cache = null, library());

// ---------- lookups used by the validator, mirror and agent ----------
export function mccMatches(txnMcc, entry) {
  const p = parseMcc(entry);
  const v = Number(txnMcc);
  return !!p && Number.isInteger(v) && v >= p.lo && v <= p.hi;
}
// A code is known if it's a library row, or a single code inside a library range.
export function mccKnown(code) {
  const p = parseMcc(code);
  if (!p) return false;
  const L = library().mcc;
  return L.some((r) => r.code === p.code) || (p.lo === p.hi && L.some((r) => r.lo <= p.lo && p.lo <= r.hi));
}
export function mccLabel(code) {
  const p = parseMcc(code);
  if (!p) return null;
  const L = library().mcc;
  return (L.find((r) => r.code === p.code) || L.find((r) => r.lo <= p.lo && p.hi <= r.hi))?.description || null;
}
export const midInfo = (mid) => library().midById.get(String(mid).trim()) || null;
export const isSample = () => ["mcc", "mid"].some((k) => library().meta[k]?.source === "sample");

// ---------- upload: stage (validate + diff), then apply ----------
const staged = new Map(); // stageId -> { kind, mode, rows, filename, at }

function diff(kind, current, incoming, mode) {
  const key = COLUMNS[kind].key;
  const cur = new Map(current.map((r) => [r[key], r]));
  const inc = new Map(incoming.map((r) => [r[key], r]));
  const fields = Object.keys(COLUMNS[kind].fields);
  const added = incoming.filter((r) => !cur.has(r[key]));
  const changed = incoming.filter((r) => cur.has(r[key]) && fields.some((f) => String(cur.get(r[key])[f] ?? "") !== String(r[f] ?? ""))).map((r) => ({ key: r[key], before: cur.get(r[key]), after: r }));
  const removed = mode === "replace" ? current.filter((r) => !inc.has(r[key])) : [];
  return { added, changed, removed, unchanged: incoming.length - added.length - changed.length };
}

export function stage(kind, rawRows, { mode = "replace", filename = "" } = {}) {
  if (!COLUMNS[kind]) throw Object.assign(new Error(`unknown library "${kind}" (mcc or mid)`), { status: 400 });
  if (!["replace", "update"].includes(mode)) throw Object.assign(new Error("mode must be replace or update"), { status: 400 });
  if (!Array.isArray(rawRows) || !rawRows.length) throw Object.assign(new Error("the file has no rows"), { status: 400 });
  const c = cleanRows(kind, rawRows);
  const current = library()[kind].map(({ lo, hi, ...r }) => r);
  if (mode === "update") {
    // an update only changes what the file actually says: a column the file doesn't have, or an empty cell,
    // keeps the current value (otherwise a partial file would blank e.g. every subgroup)
    const key = COLUMNS[kind].key;
    const cur = new Map(current.map((r) => [r[key], r]));
    c.rows = c.rows.map((r) => {
      const old = cur.get(r[key]);
      if (!old) return r;
      const merged = { ...old };
      for (const [f, v] of Object.entries(r)) if (c.mapping[f] && v !== "" && !(f === "is_aggregator" && !c.mapping.is_aggregator)) merged[f] = v;
      return merged;
    });
  }
  const d = diff(kind, current, c.rows, mode);
  const result = mode === "replace" ? c.rows : [...current.filter((r) => !c.rows.some((x) => x[COLUMNS[kind].key] === r[COLUMNS[kind].key])), ...c.rows];
  const id = randomUUID();
  if (c.rows.length && !c.missing.length) staged.set(id, { kind, mode, rows: result, filename, at: new Date().toISOString(), counts: { added: d.added.length, changed: d.changed.length, removed: d.removed.length } });
  const aggregators = kind === "mid" ? c.rows.filter((r) => r.is_aggregator).length : undefined;
  return {
    stageId: c.rows.length && !c.missing.length ? id : null,
    kind,
    mode,
    filename,
    mapping: c.mapping,
    unmapped: c.unmapped,
    missing: c.missing,
    rowsRead: rawRows.length,
    valid: c.rows.length,
    errors: c.errors.slice(0, 200),
    errorCount: c.errors.length,
    resultCount: result.length,
    currentCount: current.length,
    currentSource: library().meta[kind]?.source,
    added: { count: d.added.length, sample: d.added.slice(0, 25) },
    changed: { count: d.changed.length, sample: d.changed.slice(0, 25) },
    removed: { count: d.removed.length, sample: d.removed.slice(0, 25) },
    unchanged: d.unchanged,
    aggregators,
  };
}

export function apply(stageId, { by = "" } = {}) {
  const s = staged.get(stageId);
  if (!s) throw Object.assign(new Error("this preview has expired - upload the file again"), { status: 404 });
  fs.mkdirSync(HIST, { recursive: true });
  const f = path.join(DIR, `${s.kind}.json`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (fs.existsSync(f)) fs.copyFileSync(f, path.join(HIST, `${s.kind}_${stamp}.json`)); // keep the previous version
  const prev = library().meta[s.kind];
  const meta = { source: "uploaded", version: `${s.kind.toUpperCase()} ${stamp.slice(0, 10)}`, count: s.rows.length, filename: s.filename, mode: s.mode, at: new Date().toISOString(), by, previous: prev?.version || null, ...s.counts };
  fs.writeFileSync(f, JSON.stringify({ meta, rows: s.rows }, null, 1));
  staged.delete(stageId);
  reload();
  return meta;
}

export function history(kind) {
  if (!fs.existsSync(HIST)) return [];
  return fs.readdirSync(HIST).filter((x) => x.startsWith(`${kind}_`)).sort().reverse().map((x) => ({ file: x, meta: readJson(path.join(HIST, x)).meta }));
}

// Browse with search + paging for the Codes tab.
export function browse(kind, { q = "", offset = 0, limit = 100 } = {}) {
  const L = kind === "misc" ? Object.values(library().misc).flatMap((t) => Object.values(t)) : library()[kind];
  if (!L) throw Object.assign(new Error(`unknown library "${kind}"`), { status: 400 });
  const terms = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  const hits = terms.length ? L.filter((r) => terms.every((t) => Object.values(r).some((v) => String(v).toLowerCase().includes(t)))) : L;
  return { kind, meta: library().meta[kind] || { source: "sample" }, total: L.length, matches: hits.length, rows: hits.slice(Number(offset), Number(offset) + Math.min(Number(limit), 500)).map(({ lo, hi, ...r }) => r) };
}

export function toCsv(kind) {
  const cols = Object.keys(COLUMNS[kind].fields);
  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ""));
  return [cols.join(","), ...library()[kind].map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}
