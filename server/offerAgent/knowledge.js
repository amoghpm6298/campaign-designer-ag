// The agent's knowledge base: markdown playbooks under knowledge/ (see knowledge/index.md).
// Files are read on every call, so edits apply on the next message - no restart.
//
// Names are paths without ".md", e.g. "offer-types/milestone". A short name ("milestone") works when it's unique.
// A lane playbook's first line may be `<!-- requires: a, b -->`: the building blocks start_offer loads with it.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "knowledge");

export function playbookNames() {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name), rel ? `${rel}/${e.name}` : e.name);
      else if (e.name.endsWith(".md")) out.push((rel ? `${rel}/` : "") + e.name.slice(0, -3));
    }
  };
  walk(DIR, "");
  return out.filter((n) => n !== "index").sort();
}

// Full name for a full or short name, or null.
export function resolveName(name) {
  const n = String(name || "").trim().replace(/\.md$/, "").replace(/^knowledge\//, "");
  const all = playbookNames();
  if (all.includes(n)) return n;
  const short = all.filter((x) => x.split("/").pop() === n);
  return short.length === 1 ? short[0] : null;
}

export function readPlaybook(name) {
  const full = resolveName(name);
  if (!full) throw new Error(`No playbook "${name}". Available: ${playbookNames().join(", ")}`);
  return { name: full, text: fs.readFileSync(path.join(DIR, `${full}.md`), "utf8") };
}

export function requiresOf(name) {
  const full = resolveName(name);
  if (!full) return [];
  const first = fs.readFileSync(path.join(DIR, `${full}.md`), "utf8").split("\n", 1)[0];
  const m = /^<!--\s*requires:(.*)-->/.exec(first);
  return m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
}

// Issuer notes, if a playbook exists for this issuer name ("AU Small Finance Bank" -> issuers/au-small-finance-bank).
export function issuerPlaybook(issuerName) {
  if (!issuerName) return null;
  const slug = String(issuerName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return playbookNames().includes(`issuers/${slug}`) ? `issuers/${slug}` : null;
}

// Playbooks from `names` not yet loaded in this conversation, as { name: text }; marks them loaded.
// (session.loadedPlaybooks travels with the chat history - the chat route rolls it back with a failed turn.)
export function loadOnce(session, names) {
  session.loadedPlaybooks ||= [];
  const out = {};
  for (const n of names.filter(Boolean)) {
    const full = resolveName(n);
    if (!full || session.loadedPlaybooks.includes(full)) continue;
    out[full] = readPlaybook(full).text;
    session.loadedPlaybooks.push(full);
  }
  return out;
}

export const KNOWLEDGE_DIR = DIR;
