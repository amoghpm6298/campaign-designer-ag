// Checks shared by every lane and outcome (the "building blocks"). Lane- and outcome-specific rules are hooks on
// the lane/outcome modules (lanes/*.js, outcomes/*.js) that these sections call at fixed points, so the order of
// messages - which steers what the agent asks next - stays stable.
//
// ctx = { s, lane, outcome, errors, warnings, missing }

import { ATTRIBUTES, LIST_ONLY_ATTRIBUTES, LIST_OPERATORS, NUMBER_OPERATORS, USAGE_PERIODS, POSTING_TRIGGERS, OUTCOME_TYPES } from "../offerSpec.js";
import { validateCalculation } from "../calculation.js";
import { mccKnown, midInfo, parseMcc, isSample } from "../codes/library.js";
import { PROGRAM_TYPES } from "../casa.js";

export const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
export const num = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);

// name, dates, scope (issuer/programs), outcome type
export function basics({ s, lane, errors, warnings, missing }) {
  // things the offer is waiting for from someone (the bank's MIDs, a funding account, a base offer going live):
  // they keep the offer not-ready, so Create draft stays locked even if every field looks valid
  if (s.blockers != null && !Array.isArray(s.blockers)) errors.push("blockers must be a list of what the offer is waiting for");
  for (const b of Array.isArray(s.blockers) ? s.blockers : []) if (String(b).trim()) missing.push(`waiting for: ${String(b).trim()}`);
  if (!s.name?.trim()) missing.push("name");
  if (!s.description?.trim()) missing.push("description");

  if (!s.startAt) missing.push("startAt");
  else if (!DT_RE.test(s.startAt)) errors.push("startAt must be YYYY-MM-DDTHH:mm");
  if (!s.endAt) missing.push("endAt");
  else if (!DT_RE.test(s.endAt)) errors.push("endAt must be YYYY-MM-DDTHH:mm");
  if (DT_RE.test(s.startAt || "") && DT_RE.test(s.endAt || "")) {
    if (s.endAt <= s.startAt) errors.push("endAt must be after startAt");
    const nowIst = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 16);
    if (s.startAt < nowIst) warnings.push("startAt is in the past (IST) - the dashboard may reject it");
  }

  // when each customer's window starts: the offer's own dates, or per customer (opt-in / given by a flow or campaign)
  const startsOn = s.startsOn || "FIXED";
  if (!["FIXED", "OPT_IN", "GIVEN"].includes(startsOn)) errors.push("startsOn must be FIXED, OPT_IN or GIVEN");
  else if (startsOn !== "FIXED") {
    const w = num(s.windowDays);
    if (s.windowDays == null || s.windowDays === "") missing.push("windowDays");
    else if (!(Number.isInteger(w) && w >= 1 && w <= 365)) errors.push("windowDays (each customer's window) must be a whole number of days, 1 to 365");
    else if (DT_RE.test(s.startAt || "") && DT_RE.test(s.endAt || "")) {
      const runs = Math.round((Date.parse(`${s.endAt.slice(0, 10)}T00:00:00Z`) - Date.parse(`${s.startAt.slice(0, 10)}T00:00:00Z`)) / 86400e3);
      if (runs <= w) errors.push(`The offer runs ${runs} days, but each customer gets ${w} days and ${startsOn === "OPT_IN" ? "opt-ins" : "giving it"} must close ${w} days before the end: nobody could join. Run it longer or shorten the window`);
    }
  } else if (s.windowDays != null && s.windowDays !== "") errors.push("windowDays only applies when startsOn is OPT_IN or GIVEN - set startsOn or clear windowDays");

  if (!["ACCOUNT", "CUSTOMER"].includes(s.eligibilityLevel)) errors.push("eligibilityLevel must be ACCOUNT or CUSTOMER");
  if (s.eligibilityLevel === "CUSTOMER") warnings.push("Customer-level eligibility has not been verified end-to-end yet");

  if (!s.issuer?.trim()) missing.push("issuer");
  // credit cards, debit cards and savings accounts (bank-wide since 2026-12-02); each takes only the lanes that fit it
  const pt = PROGRAM_TYPES[s.programType];
  if (!pt) errors.push(`programType must be ${Object.keys(PROGRAM_TYPES).join(", ")}`);
  else if (lane && !pt.lanes.includes(lane.id)) errors.push(`A ${lane.label.split(" (")[0]} offer isn't for ${pt.label.toLowerCase()} programs (${pt.label} takes ${pt.lanes.filter((l) => !["DISPLAY_ONLY", "GAMIFIED", "EMI_CONVERSION"].includes(l)).join(", ")})`);
  if (!Array.isArray(s.programs) || s.programs.length === 0) missing.push("programs");
  if (!OUTCOME_TYPES.includes(s.outcomeType)) errors.push(`outcomeType must be ${OUTCOME_TYPES.join(" or ")} (voucher / smart tag not supported yet)`);
}

// transaction eligibility conditions and saved lists
export function eligibility(ctx) {
  const { s, lane, outcome, errors, warnings } = ctx;
  const te = s.transactionEligibility || {};
  // balance and event offers aren't earned through transactions: no transaction conditions
  if (lane.noTransactions) {
    if ((te.groups || []).length) errors.push(`A ${lane.label.split(" (")[0]} offer has no transaction conditions - clear transactionEligibility.groups`);
    return;
  }
  if (!["TRANSACTION_DATE", "POSTING_DATE"].includes(te.processingDate)) errors.push("transactionEligibility.processingDate must be TRANSACTION_DATE or POSTING_DATE");
  outcome.eligibility?.(ctx);
  const groups = Array.isArray(te.groups) ? te.groups : [];
  if (groups.length === 0) warnings.push(outcome.noConditionsWarning || lane.noConditionsWarning || "No transaction eligibility conditions - every transaction in scope will earn");
  if (groups.length > 1) warnings.push("Multiple condition groups: the dashboard evaluates conditions inside a group with AND; how groups combine (OR) is unverified");
  groups.forEach((g, gi) => {
    if (!Array.isArray(g) || g.length === 0) {
      errors.push(`transactionEligibility.groups[${gi}] must be a non-empty array of conditions`);
      return;
    }
    g.forEach((c, ci) => {
      const where = `condition ${gi + 1}.${ci + 1}`;
      const attr = ATTRIBUTES[c?.attribute];
      if (!attr) return errors.push(`${where}: unknown attribute "${c?.attribute}" (use one of ${Object.keys(ATTRIBUTES).join(", ")})`);
      if (attr.kind === "number") {
        if (!NUMBER_OPERATORS.includes(c.operator)) errors.push(`${where}: ${c.attribute} needs operator GTE or LTE`);
        if (!(num(c.value) >= 0)) errors.push(`${where}: ${c.attribute} needs a numeric value`);
      } else {
        if (!LIST_OPERATORS.includes(c.operator)) errors.push(`${where}: ${c.attribute} needs operator IN (allowed) or NOT_IN (denied)`);
        const hasValues = Array.isArray(c.values) && c.values.length > 0;
        const hasList = typeof c.list === "string" && c.list.trim();
        if (hasValues === !!hasList) errors.push(`${where}: give either values[] or a saved list name, not both/neither`);
        if (hasValues && LIST_ONLY_ATTRIBUTES.includes(c.attribute)) {
          errors.push(`${where}: ${attr.label} values must go in a saved list (list + listItems), not inline - inline values can't be edited later`);
        }
        if (c.listItems !== undefined) {
          if (!hasList) errors.push(`${where}: listItems needs a list name`);
          if (!Array.isArray(c.listItems) || c.listItems.length === 0) errors.push(`${where}: listItems must be a non-empty array`);
        }
        const items = hasValues ? c.values : Array.isArray(c.listItems) ? c.listItems : [];
        if (items.some((v) => String(v).includes(","))) errors.push(`${where}: values must be separate array items, not comma-joined`);
        if (new Set(items.map((v) => String(v).trim())).size !== items.length) errors.push(`${where}: duplicate values`);
        // codes come from the code library (Codes tab) - same rule as the agent-card rules assistant
        if (c.attribute === "MCC") {
          const bad = items.filter((v) => !parseMcc(v));
          if (bad.length) warnings.push(`${where}: MCC values are 4 digits (or a range like 3000-3350): ${bad.join(", ")}`);
          const ranges = items.filter((v) => parseMcc(v) && /-/.test(String(v)));
          if (ranges.length) warnings.push(`${where}: MCC ranges (${ranges.join(", ")}) - not yet confirmed that dashboard saved lists accept ranges; check the list after Create draft`);
          const unknown = items.filter((v) => parseMcc(v) && !mccKnown(v));
          if (unknown.length) warnings.push(`${where}: MCC ${unknown.join(", ")} not in the code library${isSample() ? " (only the sample library is loaded)" : ""} - check the code`);
        }
        if (c.attribute === "MID") {
          const aggs = items.filter((v) => midInfo(v)?.is_aggregator);
          if (aggs.length && c.operator === "IN") errors.push(`${where}: ${aggs.join(", ")} is a payment-aggregator master MID shared by thousands of merchants - an offer on it would pay all of them; use the merchant's own MIDs`);
          const unknown = items.filter((v) => !midInfo(v));
          if (unknown.length) warnings.push(`${where}: MID ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ""} not in the code library${isSample() ? " (only the sample library is loaded)" : ""}`);
        }
      }
    });
  });

  const byList = new Map();
  for (const c of groups.flat()) {
    if (!c?.list || !Array.isArray(c.listItems)) continue;
    const key = String(c.list).trim().toLowerCase();
    const items = [...c.listItems].map(String).sort().join(",");
    if (byList.has(key) && byList.get(key) !== items) errors.push(`list "${c.list}" is given different listItems in two conditions`);
    byList.set(key, items);
  }
}

// calculation shape (calculation.js), then the outcome's own calculation rules, then currency / funding account
export function calculation(ctx) {
  const { s, outcome, errors, warnings, missing } = ctx;
  const calc = s.calculation;
  if (!calc) missing.push("calculation");
  else {
    const v = validateCalculation(calc);
    errors.push(...v.errors);
    warnings.push(...v.warnings);
    outcome.calculation?.(ctx, calc);
  }
  outcome.payout?.(ctx);
}

export function usageLimits(ctx) {
  const { s, outcome, errors } = ctx;
  const valueKey = outcome.usageValueKey || "maxPoints";
  const wrongKey = valueKey === "maxAmount" ? "maxPoints" : "maxAmount";
  const kind = valueKey === "maxAmount" ? "cashback" : "rewards";
  (s.usageLimits || []).forEach((u, i) => {
    if (!USAGE_PERIODS[u?.period]) errors.push(`usageLimits[${i}].period must be one of ${Object.keys(USAGE_PERIODS).join(", ")}`);
    const hasC = u?.maxCount != null && u.maxCount !== "";
    if (u?.[wrongKey] != null && u[wrongKey] !== "") errors.push(`usageLimits[${i}].${wrongKey} doesn't apply to a ${kind} offer - use ${valueKey}`);
    const hasP = u?.[valueKey] != null && u[valueKey] !== "";
    if (!hasC && !hasP) errors.push(`usageLimits[${i}] needs maxCount and/or ${valueKey}`);
    if (hasC && !(num(u.maxCount) > 0)) errors.push(`usageLimits[${i}].maxCount must be > 0`);
    if (hasP && !(num(u[valueKey]) > 0)) errors.push(`usageLimits[${i}].${valueKey} must be > 0`);
  });
  if (s.programType !== "CREDIT_CARD" && (s.usageLimits || []).some((u) => u?.period === "BILLING_CYCLE")) errors.push("Only a credit card has a billing cycle: cap by MONTH instead");
  const periods = (s.usageLimits || []).map((u) => u?.period);
  if (new Set(periods).size !== periods.length) errors.push("usageLimits has the same period twice");
}

// posting: off (display-only / shadow) or scheduled / immediate, expiry per outcome, narration
export function posting(ctx) {
  const { s, lane, outcome, errors, warnings, missing } = ctx;
  const p = s.posting;
  if (!p) return void missing.push("posting");
  if (p.enabled === false) {
    // Display-only / shadow offer: eligibility + calculation still required (the outcome is computed, just not posted).
    outcome.postingOff?.(ctx);
    const d = s.display || {};
    if (!((d.bannerTitle || "").trim() || (d.title || "").trim() || (d.description || "").trim())) {
      warnings.push("Display-only offer (posting off) with no display text - the customer-facing card (bannerTitle / title / description) is the point of this offer; fill at least one");
    }
    warnings.push("Posting is OFF (display-only): the outcome is computed but not posted to the customer (stored as mode COMPUTE)");
    return;
  }
  if (!["SCHEDULED", "IMMEDIATELY"].includes(p.mode)) errors.push("posting.mode must be SCHEDULED or IMMEDIATELY");
  if (p.mode === "SCHEDULED") {
    if (!(num(p.daysAfter) >= 0)) errors.push("posting.daysAfter must be >= 0");
    if (!POSTING_TRIGGERS.includes(p.trigger)) errors.push(`posting.trigger must be one of ${POSTING_TRIGGERS.join(", ")}`);
    if (p.trigger === "BILLING" && s.programType !== "CREDIT_CARD") errors.push("Only a credit card has a bill: use posting.trigger TRANSACTION or SUBSCRIPTION_END");
  }
  lane.posting?.(ctx, p);
  const noExpiry = p.expiryDays == null || p.expiryDays === "";
  const expiry = outcome.expiry || "required"; // "required" | "optional" | "none"
  if (expiry === "none") {
    // no expiry step for this outcome
  } else if (noExpiry) {
    if (expiry === "required") missing.push("posting.expiryDays");
  } else if (!(num(p.expiryDays) >= 0)) errors.push("posting.expiryDays must be >= 0");
  if (!p.narration?.trim()) warnings.push("posting.narration is empty - customers will see a blank ledger comment");
  if (!p.reversalNarration?.trim()) warnings.push("posting.reversalNarration is empty");
}

// display elements (all optional; the app's upload control fills logoUrl / illustrationUrl after the draft exists)
export function display({ s, warnings }) {
  const disp = s.display || {};
  if (disp.ctaLink && !/^https?:\/\//i.test(disp.ctaLink)) warnings.push("display.ctaLink (the offer link) should be a full http(s) URL");
  if (disp.ctaText && !disp.ctaLink) warnings.push("display.ctaText is set but display.ctaLink (where the button goes) is empty");
  if (disp.displayColor && !/^#?[0-9a-fA-F]{6}$/.test(disp.displayColor)) warnings.push("display.displayColor should be a 6-digit hex colour, e.g. #FF5500");
  for (const k of ["logoUrl", "illustrationUrl"]) {
    if (disp[k] && !/^https?:\/\//i.test(disp[k])) warnings.push(`display.${k} must be a URL from the upload control, not a local path`);
  }
}
