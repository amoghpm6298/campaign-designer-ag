import { describeCalculation } from "./calculation.js";
import { describeMilestone } from "./milestone.js";

// The OfferSpec is the environment-neutral description of a CVP offer.
// It refers to issuers, programs, reward currencies, saved lists and labels BY NAME,
// so the same spec can be resolved against sandbox or prod (where the ids differ).
//
// Scope of v1 (what has been captured and verified against the sandbox wizard):
//   Transaction offer · Rewards outcome · Credit-card programs · static user base (all accounts in scope)
//
// Shape:
// {
//   name, description,
//   startAt: "YYYY-MM-DDTHH:mm", endAt: "YYYY-MM-DDTHH:mm",     // issuer-local time (IST)
//   startsOn: "FIXED" | "OPT_IN" | "GIVEN",   // when a customer's own window starts: the offer's dates (FIXED), the day the
//                                            // customer opts in, or the day a flow or campaign gives them the offer
//   windowDays: 7,                            // OPT_IN / GIVEN: each customer's window. Joining closes windowDays before
//                                            // endAt, so everyone who joins gets the full window (joinBy below)
//   eligibilityLevel: "ACCOUNT" | "CUSTOMER",
//   issuer: "AU Small Finance Bank",
//   programType: "CREDIT_CARD",
//   programs: ["AU Tejas Credit Card"],
//   outcomeType: "REWARDS" | "CASHBACK" | "ACCELERATED_REWARDS",
//   baseOffer: "AU Tejas - 1X base",                      // ACCELERATED_REWARDS only: the Rewards offer whose points are multiplied
//   milestone: { measure: "SPEND", threshold: 50000, period: "QUARTER", cycles: 2 }   // present = a Milestone offer (shape in milestone.js);
//                                                          // transactionEligibility.groups then say which transactions count
//   transactionEligibility: {
//     processingDate: "TRANSACTION_DATE" | "POSTING_DATE",
//     groups: [ [ { attribute: "MCC", operator: "IN", list: "Dining 5X - MCC", listItems: ["5812","5814"] },  // list the tool creates
//                 { attribute: "MID", operator: "NOT_IN", list: "Blocked MIDs" },                            // existing list
//                 { attribute: "POS", operator: "IN", values: ["01","05"] },                                 // inline
//                 { attribute: "TXN_AMOUNT", operator: "GTE", value: 500 } ] ]
//     MCC / MID / TID / Transaction Code must use a saved list (LIST_ONLY_ATTRIBUTES): inline values can't be
//     edited after the offer is live, a list can (Support Tools > Manage Lists). With listItems, the tool makes sure a
//     list of that name exists in each environment with exactly those items - creating it (mutable) when missing.
//   },
//   calculation: { type: "FLAT_MULTIPLIER", points: 5, perAmount: 100 } | { type: "FLAT", points: 50 } | percentage / slab types
//                (all shapes in calculation.js),
//   rewardCurrency: "Reward Points",                      // REWARDS / ACCELERATED_REWARDS
//   fundingAccount: "AU Cashback Pool",                   // CASHBACK only: the funding account cashback is paid from
//   skipCapping: { programLevel, transactionLevel, mcc, mid, currencyLevel },   // booleans, default false
//   allowReversal: true,
//   usageLimits: [ { period: "MONTH", maxCount: 10, maxPoints: 2000 } ],  // CASHBACK: maxAmount (rupees) instead of maxPoints
//   posting: { enabled: true, mode: "SCHEDULED" | "IMMEDIATELY", daysAfter: 0, trigger: "BILLING" | "TRANSACTION" | "SUBSCRIPTION_END",
//              expiryDays: 730 (REWARDS; optional for ACCELERATED_REWARDS), narration: "...", reversalNarration: "..." },
//              // enabled: false = a display-only / "shadow" offer: eligibility + the outcome are still configured, but the
//              //   outcome is NOT posted to the customer (the dashboard's "Enable posting" toggle off; stored as mode COMPUTE).
//              //   The display block is then the point of the offer. No posting mode/days/trigger/expiry are needed.
//   display: { enabled: true, bannerTitle: "...", bannerDescription: "...", title: "...", description: "...",
//              displayColor: "#FF5500", ctaText: "Know More", ctaLink: "https://...",   // ctaLink = the offer link (CTA redirection)
//              logoUrl: "...", illustrationUrl: "...",   // image CDN urls, set by the app's upload control after the draft exists
//              labels: ["Dining"] }
//     Home page: bannerTitle / bannerDescription / title / description / displayColor / logo / illustration.
//     Offer (details) page: ctaText (button label) + ctaLink (redirection link). bannerTitle/Description/ctaText/ctaLink are
//     carried inside DISPLAY_OPTIONS.editorContent; logo/illustration are uploaded to offer/uploadData -> s3Url.
// }

export const ATTRIBUTES = {
  MCC: { label: "MCC", kind: "list" },
  MID: { label: "MID", kind: "list" },
  TID: { label: "TID", kind: "list" },
  POS: { label: "POS Entry Mode", kind: "list" },
  TXN_AMOUNT: { label: "Transaction Value", kind: "number" },
  TXN_TYPE: { label: "Transaction Type", kind: "list" },
  TXN_CODE: { label: "Transaction Code", kind: "list" },
  SOV_IND: { label: "Sovereignty Indicator", kind: "list" },
  PAYER_VPA: { label: "Payer VPA", kind: "list" },
  PAYEE_VPA: { label: "Payee VPA", kind: "list" },
};

// Values for these change during an offer's life (a merchant joins, a code is added), so they always go in a list.
export const LIST_ONLY_ATTRIBUTES = ["MCC", "MID", "TID", "TXN_CODE"];

export const LIST_OPERATORS = ["IN", "NOT_IN"]; // Allowed / Denied
export const NUMBER_OPERATORS = ["GTE", "LTE"];

export const USAGE_PERIODS = {
  DAY: { type: "ACCOUNT_DAILY", readKey: "accountDailyUsageLimit", label: "Day" },
  WEEK: { type: "ACCOUNT_WEEKLY", readKey: "accountWeeklyUsageLimit", label: "Week" },
  MONTH: { type: "ACCOUNT_MONTHLY", readKey: "accountMonthlyUsageLimit", label: "Month" },
  BILLING_CYCLE: { type: "ACCOUNT_BILLING_CYCLE", readKey: "accountBillingCycleUsageLimit", label: "Billing Cycle" },
  QUARTER: { type: "ACCOUNT_QUARTERLY", readKey: "accountQuarterlyUsageLimit", label: "Quarter" },
  ANNUAL: { type: "ACCOUNT_ANNUAL", readKey: "accountAnnuallyUsageLimit", label: "Annual" },
  LIFETIME: { type: "ACCOUNT_LIFETIME", readKey: "accountLifetimeUsageLimit", label: "Life Time" },
};

export const POSTING_TRIGGERS = ["TRANSACTION", "BILLING", "SUBSCRIPTION_END"];
export const OUTCOME_TYPES = ["REWARDS", "CASHBACK", "ACCELERATED_REWARDS"];

export function emptySpec() {
  return {
    offerType: "", // lane: TRANSACTION | MILESTONE | ... (validators/index.js LANES); empty = derived (milestone block -> MILESTONE)
    name: "",
    description: "",
    startAt: "",
    endAt: "",
    startsOn: "FIXED",
    windowDays: null,
    eligibilityLevel: "ACCOUNT",
    issuer: "",
    programType: "CREDIT_CARD",
    programs: [],
    outcomeType: "REWARDS",
    transactionEligibility: { processingDate: "TRANSACTION_DATE", groups: [] },
    calculation: null,
    rewardCurrency: "",
    fundingAccount: "",
    skipCapping: { programLevel: false, transactionLevel: false, mcc: false, mid: false, currencyLevel: false },
    allowReversal: true,
    usageLimits: [],
    customerEligibility: { cohorts: [] }, // the bank's approved cohorts: [{id, name, rule: IN | NOT_IN}]
    posting: null,
    display: { enabled: true, bannerTitle: "", bannerDescription: "", title: "", description: "", displayColor: "", ctaText: "", ctaLink: "", logoUrl: "", illustrationUrl: "", labels: [] },
  };
}

const isPlainObject = (v) => v && typeof v === "object" && !Array.isArray(v);

// Deep merge where arrays and scalars in the patch replace; null deletes back to the default.
export function mergeSpec(spec, patch) {
  const out = structuredClone(spec);
  for (const [k, v] of Object.entries(patch || {})) {
    // a different calculation type has different fields - replace it whole so stale ones don't linger
    if (k === "calculation" && isPlainObject(v) && v.type && v.type !== out[k]?.type) out[k] = structuredClone(v);
    else if (isPlainObject(v) && isPlainObject(out[k])) out[k] = mergeSpec(out[k], v);
    else if (v === null) out[k] = emptySpec()[k] ?? null;
    else out[k] = structuredClone(v);
  }
  return out;
}

// Validation lives in validators/: shared building blocks + one module per lane (offer type) and per outcome.
// Returns { errors, warnings, missing, ok }; `missing` is what the agent asks for next.
export { validateSpec, laneOf, LANES, OUTCOMES } from "./validators/index.js";
import { PROGRAM_TYPES, BALANCE_MEASURES, BALANCE_PERIODS, EVENT_TYPES } from "./casa.js";
export { PROGRAM_TYPES, BALANCE_MEASURES, BALANCE_PERIODS, EVENT_TYPES };

export const STARTS_ON = ["FIXED", "OPT_IN", "GIVEN"];
export const perCustomer = (s) => s?.startsOn === "OPT_IN" || s?.startsOn === "GIVEN";

/** The last day ("YYYY-MM-DD") a customer can opt in or be given a per-customer offer: windowDays before its end. */
export function joinBy(s) {
  const days = Number(s?.windowDays);
  if (!perCustomer(s) || !(days > 0) || !/^\d{4}-\d{2}-\d{2}/.test(s?.endAt || "")) return null;
  const end = new Date(`${s.endAt.slice(0, 10)}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() - days);
  return end.toISOString().slice(0, 10);
}

/** When each customer's window starts, in words. */
export function windowText(s) {
  if (!perCustomer(s)) return null;
  return `${s.windowDays || "?"} days from when ${s.startsOn === "OPT_IN" ? "the customer opts in" : "a flow or campaign gives it to the customer"}`;
}

// One-paragraph, human-readable summary used by the UI and in confirmations.
function describeBalance(b) {
  const what = BALANCE_MEASURES[b.measure]?.label?.toLowerCase() || b.measure || "?";
  const amt = b.threshold ? `₹${Number(b.threshold).toLocaleString("en-IN")}` : "?";
  const target = b.measure === "NET_INFLOW" ? `net money in of ${amt} or more` : (b.basis === "GROWTH" ? `${what} grown by ${amt} or more over the starting balance` : `${what} of ${amt} or more`) + (b.measure === "EOD_HELD" ? ` every day for ${b.holdDays ?? "?"} days` : "");
  return `Balance target: ${target}, per ${BALANCE_PERIODS[b.period]?.label?.toLowerCase() || b.period || "?"}${b.cycles > 1 ? ` (${b.cycles} cycles)` : ""}`;
}

export function describeSpec(s) {
  const lines = [];
  lines.push(`${s.name || "(unnamed offer)"} — ${s.description || ""}`.trim());
  lines.push(`Runs ${s.startAt || "?"} → ${s.endAt || "?"} (IST), ${s.eligibilityLevel === "CUSTOMER" ? "customer" : "account"} level`);
  const coh = s.customerEligibility?.cohorts ?? [];
  if (coh.length) lines.push(`Customers: ${coh.map((c) => `${c.rule === "NOT_IN" ? "not in" : "in"} ${c.name || c.id}`).join(", ")}`);
  if (perCustomer(s)) lines.push(`Each customer's window: ${windowText(s)}. ${s.startsOn === "OPT_IN" ? "Opt-ins" : "Giving it"} close${s.startsOn === "OPT_IN" ? "" : "s"} on ${joinBy(s) || "?"}, so everyone gets the full window.`);
  lines.push(`Issuer: ${s.issuer || "?"} · ${PROGRAM_TYPES[s.programType]?.label || "Credit card"} programs: ${(s.programs || []).join(", ") || "?"}`);
  const conds = (s.transactionEligibility?.groups || []).map((g) =>
    g.map((c) => {
      const a = ATTRIBUTES[c.attribute]?.label || c.attribute;
      if (ATTRIBUTES[c.attribute]?.kind === "number") return `${a} ${c.operator === "GTE" ? "≥" : "≤"} ${c.value}`;
      const what = c.list ? `list "${c.list}"${Array.isArray(c.listItems) ? ` (${c.listItems.join(", ")})` : ""}` : (c.values || []).join(", ");
      return `${a} ${c.operator === "NOT_IN" ? "not in" : "in"} ${what}`;
    }).join(" AND "),
  );
  if (s.milestone) lines.push(describeMilestone(s.milestone));
  if (s.balance) lines.push(describeBalance(s.balance));
  if (s.event) lines.push(`Earned on: ${EVENT_TYPES[s.event.type]?.label || s.event.type || "?"}${s.event.minAmount ? ` of ₹${Number(s.event.minAmount).toLocaleString("en-IN")} or more` : ""}`);
  const on = s.outcomeType === "ACCELERATED_REWARDS" ? "" : ` (on ${s.transactionEligibility?.processingDate === "POSTING_DATE" ? "posting" : "transaction"} date)`;
  if (!s.balance && !s.event) lines.push(`Eligible transactions: ${conds.length ? conds.join("  OR  ") : "all"}${on}`);
  const c = s.calculation;
  const cb = s.outcomeType === "CASHBACK";
  if (s.outcomeType === "ACCELERATED_REWARDS") lines.push(`Accelerates base offer: ${s.baseOffer || "?"}`);
  const unit = cb ? "cashback" : s.rewardCurrency || "points";
  // a milestone's flat outcome is paid once per cycle when the target is reached, not per transaction
  const calcText = s.balance && c?.type !== "FLAT" ? `${describeCalculation(c, unit)} of the ${s.balance.measure === "NET_INFLOW" ? "net money in" : "growth"}, once per cycle` : (s.balance || s.event) && c?.type === "FLAT" ? `${cb ? `₹${c.points} cashback` : `${c.points} ${unit}`} once${s.balance ? " per cycle when the balance target is met" : " for the event"}` : s.milestone && c?.type === "FLAT" ? `${cb ? `₹${c.points} cashback` : `${c.points} ${unit}`} once per cycle when the milestone is reached` : describeCalculation(c, unit);
  if (c) lines.push(`${cb ? "Cashback" : "Reward"}: ${calcText}${cb ? ` · paid from funding account ${s.fundingAccount || "?"}` : ""}`);
  for (const u of s.usageLimits || []) {
    const parts = [u.maxCount ? `${u.maxCount} times` : null, u.maxPoints ? `${u.maxPoints} points` : null, u.maxAmount ? `₹${u.maxAmount} cashback` : null].filter(Boolean).join(" or ");
    lines.push(`Cap: up to ${parts} per ${USAGE_PERIODS[u.period]?.label || u.period}`);
  }
  const p = s.posting;
  const exp = cb || p?.expiryDays == null || p?.expiryDays === "" ? "" : `; expires after ${p?.expiryDays} days`;
  if (p && p.enabled === false) lines.push("Posting: OFF — display-only (the outcome is computed but not posted to the customer)");
  else if (p) lines.push(p.mode === "IMMEDIATELY" ? `Posting: immediately${exp}` : `Posting: ${p.daysAfter} days after ${String(p.trigger || "").toLowerCase().replace("_", " ")}${exp}`);
  return lines.join("\n");
}
