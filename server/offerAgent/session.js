// A conversation (session) holds several offers - a CVP is usually several (base earn + category boost +
// milestone...). One offer is active at a time; the agent's spec tools and the panel's buttons act on it.
//
//   session = { id, createdAt, updatedAt, messages, actions, issuer: {id, name} | null,
//               offers: [{ id: "o1", spec }], activeOfferId: "o1" }
//
// Sessions saved before this had a single `spec`; migrateSession() turns it into offers[0].

import { emptySpec, mergeSpec, laneOf, validateSpec, describeSpec, LANES, OUTCOMES } from "./offerSpec.js";

export function newSession(id) {
  const now = new Date().toISOString();
  return { id, createdAt: now, updatedAt: now, messages: [], actions: [], issuer: null, offers: [{ id: "o1", spec: emptySpec() }], activeOfferId: "o1" };
}

export function migrateSession(s) {
  if (!s) return s;
  if (!Array.isArray(s.offers) || !s.offers.length) {
    s.offers = [{ id: "o1", spec: s.spec || emptySpec() }];
    s.activeOfferId = "o1";
  }
  delete s.spec;
  if (!s.offers.some((o) => o.id === s.activeOfferId)) s.activeOfferId = s.offers[0].id;
  s.actions ||= [];
  return s;
}

export const activeOffer = (s) => s.offers.find((o) => o.id === s.activeOfferId) || s.offers[0];
export const activeSpec = (s) => activeOffer(s).spec;
export function setActiveSpec(s, spec) {
  activeOffer(s).spec = spec;
}
export const offerById = (s, id) => s.offers.find((o) => o.id === id) || null;

// An offer nothing has been decided for yet (only defaults, maybe the tenant's issuer): reused instead of adding a new one.
export function isBlank(spec) {
  const e = emptySpec();
  return !spec.name?.trim() && !spec.offerType && !spec.calculation && !(spec.programs || []).length && !spec.milestone &&
    !(spec.transactionEligibility?.groups || []).length && JSON.stringify(spec.posting) === JSON.stringify(e.posting);
}

const nextId = (s) => `o${Math.max(0, ...s.offers.map((o) => Number(String(o.id).slice(1)) || 0)) + 1}`;

// Fields that only make sense for some lanes/outcomes - cleared when an offer changes lane or outcome.
function inapplicable(spec, offerType, outcomeType) {
  const out = [];
  if (offerType !== "MILESTONE" && spec.milestone) out.push("milestone");
  if (offerType === "MILESTONE" && (spec.usageLimits || []).length) out.push("usageLimits");
  if (offerType !== "BALANCE_BUILDER" && spec.balance) out.push("balance");
  if (offerType !== "EVENT_BASED" && spec.event) out.push("event");
  if ((offerType === "BALANCE_BUILDER" || offerType === "EVENT_BASED") && (spec.transactionEligibility?.groups || []).length) out.push("transactionEligibility");
  if (outcomeType !== "ACCELERATED_REWARDS" && spec.baseOffer) out.push("baseOffer");
  if (outcomeType !== "CASHBACK" && spec.fundingAccount) out.push("fundingAccount");
  if (outcomeType === "CASHBACK" && spec.rewardCurrency) out.push("rewardCurrency");
  const multiplier = spec.calculation?.type === "OUTCOME_MULTIPLIER";
  if (spec.calculation && multiplier !== (outcomeType === "ACCELERATED_REWARDS")) out.push("calculation");
  if (offerType === "MILESTONE" && spec.calculation && spec.calculation.type !== "FLAT") out.push("calculation");
  return [...new Set(out)];
}

function clear(spec, fields) {
  const e = emptySpec();
  const out = structuredClone(spec);
  for (const f of fields) {
    if (f in e) out[f] = structuredClone(e[f]);
    else delete out[f];
  }
  return out;
}

// What a new offer in the same conversation inherits from the previous one (the agent confirms these, not re-asks).
const CARRY = ["issuer", "programType", "programs", "eligibilityLevel"];

// Start an offer in a lane. Reuses the active offer when it's still blank, otherwise adds a new one and makes it
// active. Returns { offer, isNew, carried: [field], cleared: [] }.
export function startOffer(s, { offerType, outcomeType = "REWARDS", name } = {}) {
  if (!LANES[offerType]) throw new Error(`Unknown offerType "${offerType}" - use one of ${Object.keys(LANES).join(", ")}`);
  if (!OUTCOMES[outcomeType]) throw new Error(`Unknown outcomeType "${outcomeType}" - use one of ${Object.keys(OUTCOMES).join(", ")}`);
  const prev = activeOffer(s);
  const reuse = isBlank(prev.spec);
  let spec = reuse ? prev.spec : emptySpec();
  const carried = [];
  if (!reuse) {
    for (const f of CARRY) {
      const v = prev.spec[f];
      if (v != null && v !== "" && !(Array.isArray(v) && !v.length)) {
        spec[f] = structuredClone(v);
        carried.push(f);
      }
    }
    // same outcome family -> same currency / funding account
    if (outcomeType !== "CASHBACK" && prev.spec.outcomeType !== "CASHBACK" && prev.spec.rewardCurrency) (spec.rewardCurrency = prev.spec.rewardCurrency), carried.push("rewardCurrency");
    if (outcomeType === "CASHBACK" && prev.spec.outcomeType === "CASHBACK" && prev.spec.fundingAccount) (spec.fundingAccount = prev.spec.fundingAccount), carried.push("fundingAccount");
  }
  if (!spec.issuer && s.issuer?.name) spec.issuer = s.issuer.name;
  spec = mergeSpec(spec, { offerType, outcomeType, ...(name ? { name } : {}) });
  let offer = prev;
  if (reuse) prev.spec = spec;
  else {
    offer = { id: nextId(s), spec };
    s.offers.push(offer);
    s.activeOfferId = offer.id;
  }
  return { offer, isNew: !reuse, carried, cleared: [] };
}

// Change the lane and/or outcome of an existing offer, clearing fields that no longer apply.
export function relaneOffer(s, offerId, { offerType, outcomeType }) {
  const offer = offerById(s, offerId) || activeOffer(s);
  const ot = offerType || laneOf(offer.spec);
  const oc = outcomeType || offer.spec.outcomeType;
  if (!LANES[ot]) throw new Error(`Unknown offerType "${ot}"`);
  if (!OUTCOMES[oc]) throw new Error(`Unknown outcomeType "${oc}"`);
  const cleared = inapplicable(offer.spec, ot, oc);
  offer.spec = mergeSpec(clear(offer.spec, cleared), { offerType: ot, outcomeType: oc });
  s.activeOfferId = offer.id;
  return { offer, cleared };
}

export function switchOffer(s, offerId) {
  const offer = offerById(s, offerId);
  if (!offer) throw new Error(`No offer "${offerId}" in this conversation (offers: ${s.offers.map((o) => o.id).join(", ")})`);
  s.activeOfferId = offer.id;
  return offer;
}

export function addBlankOffer(s) {
  const prev = activeOffer(s);
  if (isBlank(prev.spec)) return prev;
  const offer = { id: nextId(s), spec: mergeSpec(emptySpec(), s.issuer?.name ? { issuer: s.issuer.name } : {}) };
  s.offers.push(offer);
  s.activeOfferId = offer.id;
  return offer;
}

export function removeOffer(s, offerId) {
  if (s.offers.length === 1) throw Object.assign(new Error("A conversation keeps at least one offer"), { status: 400 });
  const i = s.offers.findIndex((o) => o.id === offerId);
  if (i < 0) throw Object.assign(new Error(`No offer "${offerId}"`), { status: 404 });
  s.offers.splice(i, 1);
  if (s.activeOfferId === offerId) s.activeOfferId = s.offers[Math.max(0, i - 1)].id;
}

// Drafts created from an offer (actions carry the offer key since multi-offer; older actions belong to o1).
export const draftsOf = (s, offerKey) => (s.actions || []).filter((a) => a.type === "source_draft" && (a.offerKey || "o1") === offerKey);

// One line per offer for the UI tabs and for the agent's list_offers.
export function offerList(s) {
  return s.offers.map((o) => {
    const v = validateSpec(o.spec);
    const drafts = (s.created || []).filter((d) => d.offerKey === o.id);
    const lane = LANES[laneOf(o.spec)];
    return {
      id: o.id,
      active: o.id === s.activeOfferId,
      name: o.spec.name || (isBlank(o.spec) ? "New offer" : "Unnamed offer"),
      offerType: o.spec.offerType || null,
      lane: lane?.label || laneOf(o.spec),
      outcome: OUTCOMES[o.spec.outcomeType]?.label || o.spec.outcomeType,
      ready: v.ok,
      missing: v.missing.length,
      errors: v.errors.length,
      draft: drafts.at(-1)?.incentiveId || null,
      status: drafts.length ? `saved as draft ${drafts.at(-1).incentiveId}` : v.ok ? "ready to save as a draft" : isBlank(o.spec) ? "not started" : "in progress",
    };
  });
}

// Tenant (issuer) picked in the header: the conversation's default issuer. It's the dashboard's exact name, so the
// agent is told not to search for it (that note used to say "still verify", and the agent re-searched every turn).
export function selectTenant(s, issuer) {
  s.issuer = issuer || null;
  if (!issuer) return;
  const spec = activeSpec(s);
  if (!spec.issuer || isBlank(spec)) setActiveSpec(s, mergeSpec(spec, { issuer: issuer.name }));
  s.messages.push({ role: "user", content: `[Panel: the user selected the tenant (issuer) "${issuer.name}" . Use it as the issuer for every offer in this conversation without asking.]` });
  s.messages.push({ role: "assistant", content: [{ type: "text", text: `Tenant set to ${issuer.name}.` }] });
}

export const sessionTitle = (s) => s.offers.map((o) => o.spec.name).filter(Boolean).join(" + ") || "New offer";

export { describeSpec };
