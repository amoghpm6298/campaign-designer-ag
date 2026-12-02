// Milestone offers (dashboard "Milestone Offers"): reward when a customer's spend sum / transaction count over a cycle
// reaches a threshold. Captured from the UAT wizard on 2026-10-22 (capture/04_milestone_capture.json, CLAUDE TEST 9).
//
// Spec (spec.milestone; transactionEligibility.groups say which transactions count towards the aggregate):
//   { measure: "SPEND" | "COUNT", comparator: "GTE" | "GT", threshold: 50000,
//     period: one of PERIODS, cycles: 2, windowDays?: 30 (ACCOUNT_CREATION_DATE only),
//     lockOnAchievement?: false, partialCycle?: false }
//
// Wire format (offer/edit moduleType EVENT_ELIGIBILITY, eligibilityType MILESTONE):
//   eligibilityConfig { aggregationType AGG_CONFIG_TXN_SUM | AGG_CONFIG_TXN_COUNT, valueType SUM | COUNT, comparator GREATERTHANANDEQUAL...,
//   thresholdValue, timePeriod, numberOfCycles, freezeCycleValueOnAchievingThreshold, partialCycleEnabled, accountCreationDateFlag,
//   eventDateFlag, offerProcessingDateEnumOverride, transactionChecks, accountBalanceChecks: [], (customDuration "P30D") }
// Read model: eligibility { aggregationType, valueType, comparator, threshold, freezeCycleValueOnAchievingThreshold, aggDefnTransactionChecks },
//   subscriptionLogic { timePeriod: { timePeriod, duration?, accountCreationDateFlag? }, numberOfCycles, partialCycleEnabled }.
//
// Backend rule seen live: "Benefit start/end must be aligned with subscription cycle". QUARTER cycles are calendar quarters: the offer must
// start at a quarter start (00:00) and end at 00:00 right after its last cycle (end exclusive). Calendar month / year are assumed to follow
// the same rule (not yet verified); the other periods are per-account or rolling and are not checked here.

export const MEASURES = {
  SPEND: { aggregationType: "AGG_CONFIG_TXN_SUM", valueType: "SUM", label: "Sum of Transaction Values" },
  COUNT: { aggregationType: "AGG_CONFIG_TXN_COUNT", valueType: "COUNT", label: "Count of Transactions" },
};
export const COMPARATORS = { GTE: "GREATERTHANANDEQUAL", GT: "GREATER" };
export const PERIODS = {
  DAY: { label: "Day" },
  WEEK: { label: "Week" },
  CALENDAR_MONTH: { label: "Calendar Month", months: 1 },
  BILLING_MONTH: { label: "Billing Month" },
  QUARTER: { label: "Quarter", months: 3 },
  CALENDAR_YEAR: { label: "Calendar Year", months: 12 },
  ANNIVERSARY_YEAR: { label: "Anniversary Year" },
  ACCOUNT_CREATION_DATE: { label: "Days from account creation" }, // welcome milestone: sent as CUSTOM + accountCreationDateFlag
  CUSTOMER_WINDOW: { label: "The customer's own window" }, // opt-in / given offers: one cycle of spec.windowDays from the customer's start
};
const VERIFIED_ALIGNMENT = ["QUARTER"];

const num = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
const pad = (n) => String(n).padStart(2, "0");

// For calendar periods: the aligned end ("YYYY-MM-DDT00:00") for a start at a period boundary, or null when the start isn't one.
export function alignedEnd(period, startAt, cycles) {
  const months = PERIODS[period]?.months;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(startAt || "");
  if (!months || !m) return null;
  const [y, mo, d, hh, mm] = m.slice(1).map(Number);
  if (d !== 1 || hh !== 0 || mm !== 0 || (mo - 1) % months !== 0) return null;
  const total = mo - 1 + months * cycles;
  return `${y + Math.floor(total / 12)}-${pad((total % 12) + 1)}-01T00:00`;
}

export function validateMilestone(s) {
  const errors = [];
  const warnings = [];
  const missing = [];
  const ms = s.milestone;
  if (!MEASURES[ms.measure]) errors.push(`milestone.measure must be ${Object.keys(MEASURES).join(" or ")}`);
  if (!COMPARATORS[ms.comparator || "GTE"]) errors.push(`milestone.comparator must be ${Object.keys(COMPARATORS).join(" or ")}`);
  if (ms.threshold == null || ms.threshold === "") missing.push("milestone.threshold");
  else if (!(num(ms.threshold) > 0)) errors.push("milestone.threshold must be > 0");
  if (ms.measure === "COUNT" && num(ms.threshold) % 1 !== 0) errors.push("milestone.threshold must be a whole number of transactions");
  if (!ms.period) missing.push("milestone.period");
  else if (!PERIODS[ms.period]) errors.push(`milestone.period must be one of ${Object.keys(PERIODS).join(", ")}`);
  if (ms.cycles == null || ms.cycles === "") missing.push("milestone.cycles");
  else if (!(num(ms.cycles) >= 1 && num(ms.cycles) % 1 === 0)) errors.push("milestone.cycles must be a whole number, 1 or more");
  const own = s.startsOn === "OPT_IN" || s.startsOn === "GIVEN";
  if (own && ms.period && ms.period !== "CUSTOMER_WINDOW") errors.push(`This offer starts for each customer when they ${s.startsOn === "OPT_IN" ? "opt in" : "are given it"}: set milestone.period to CUSTOMER_WINDOW (counted over their ${s.windowDays || "N"}-day window), with cycles 1`);
  if (!own && ms.period === "CUSTOMER_WINDOW") errors.push("milestone.period CUSTOMER_WINDOW needs startsOn OPT_IN or GIVEN, with windowDays");
  if (ms.period === "CUSTOMER_WINDOW" && ms.cycles != null && ms.cycles !== "" && num(ms.cycles) !== 1) errors.push("A milestone over the customer's own window has one cycle: set cycles to 1");
  if (ms.period === "ACCOUNT_CREATION_DATE") {
    if (!(num(ms.windowDays) > 0)) missing.push("milestone.windowDays");
    warnings.push("The account-creation (welcome) window hasn't been created live yet - check the draft in the dashboard");
  }

  // cycle alignment (backend rejects misaligned offers at the Eligibility step)
  if (PERIODS[ms.period]?.months && s.startAt && s.endAt && num(ms.cycles) >= 1) {
    const end = alignedEnd(ms.period, s.startAt, num(ms.cycles));
    const label = PERIODS[ms.period].label.toLowerCase();
    if (!end) errors.push(`A ${label} milestone must start at 00:00 on the first day of a ${label} (e.g. ${ms.period === "QUARTER" ? "1 Jan / 1 Apr / 1 Jul / 1 Oct" : ms.period === "CALENDAR_YEAR" ? "1 Jan" : "the 1st"}) - the dashboard rejects other starts`);
    else if (s.endAt !== end) errors.push(`For ${ms.cycles} ${label} cycle(s) from ${s.startAt.replace("T", " ")}, endAt must be ${end.replace("T", " ")} (00:00 right after the last cycle) - the dashboard rejects other ends`);
    if (!VERIFIED_ALIGNMENT.includes(ms.period)) warnings.push(`Cycle alignment for ${label} is assumed to work like quarters (calendar boundaries, end exclusive) - not yet verified live`);
  } else if (ms.period && ms.period !== "CUSTOMER_WINDOW" && !PERIODS[ms.period]?.months) {
    warnings.push(`The dashboard checks that the offer dates align with ${PERIODS[ms.period]?.label || ms.period} cycles; the rule for this period hasn't been captured - if create fails at Eligibility with "must be aligned", adjust the dates`);
  }

  if (ms.partialCycle) warnings.push("Partial cycles have not been verified live");
  if ((s.usageLimits || []).length) errors.push("Milestone offers have no usage-limit step in the dashboard - remove usageLimits");
  if (s.calculation && s.calculation.type !== "FLAT") errors.push("A milestone pays a fixed outcome in v1: calculation must be { type: \"FLAT\", points } (points or rupees for cashback)");
  return { errors, warnings, missing };
}

export function buildMilestoneEligibility(spec, transactionChecks) {
  const ms = spec.milestone;
  const welcome = ms.period === "ACCOUNT_CREATION_DATE";
  return {
    eligibilityType: "MILESTONE",
    eligibilityConfig: {
      aggregationType: MEASURES[ms.measure].aggregationType,
      aggregateDefinitionId: "",
      aggregateTemplateId: "",
      comparator: COMPARATORS[ms.comparator || "GTE"],
      groupingField: "",
      valueType: MEASURES[ms.measure].valueType,
      thresholdValue: num(ms.threshold),
      freezeCycleValueOnAchievingThreshold: !!ms.lockOnAchievement,
      timePeriod: welcome ? "CUSTOM" : ms.period,
      numberOfCycles: num(ms.cycles),
      accountCreationDateFlag: welcome,
      eventDateFlag: false,
      offerProcessingDateEnumOverride: spec.transactionEligibility.processingDate,
      partialCycleEnabled: !!ms.partialCycle,
      ...(welcome ? { customDuration: `P${num(ms.windowDays)}D` } : {}),
      transactionChecks,
      accountBalanceChecks: [],
    },
    skipValidation: false,
  };
}

// Read model -> spec.milestone. Returns { milestone, warnings }.
export function readMilestone(offer) {
  const el = offer.eligibility || {};
  const sl = offer.subscriptionLogic || {};
  const tp = sl.timePeriod || {};
  const warnings = [];
  const measure = Object.keys(MEASURES).find((k) => MEASURES[k].aggregationType === el.aggregationType);
  if (!measure) warnings.push(`Milestone aggregation ${el.aggregationType} (${el.valueType}) is not supported by this tool`);
  const comparator = Object.keys(COMPARATORS).find((k) => COMPARATORS[k] === el.comparator);
  if (!comparator) warnings.push(`Milestone comparator ${el.comparator} is not supported by this tool`);
  const welcome = tp.timePeriod === "CUSTOM" && !!tp.accountCreationDateFlag;
  const period = welcome ? "ACCOUNT_CREATION_DATE" : tp.timePeriod;
  if (!PERIODS[period]) warnings.push(`Milestone cycle period ${tp.timePeriod} is not supported by this tool`);
  const days = /^P(\d+)D$/.exec(tp.duration || "")?.[1];
  if (offer.isAdvancedCustomSubscription) warnings.push("Advanced cycle options are set on the source offer and are not carried over");
  if (el.subscriptionOverrideS3FileUrl) warnings.push("A cycle override file is set on the source offer and is not carried over");
  return {
    milestone: {
      measure,
      comparator,
      threshold: el.threshold,
      period,
      cycles: sl.numberOfCycles,
      ...(welcome ? { windowDays: days ? Number(days) : undefined } : {}),
      lockOnAchievement: !!el.freezeCycleValueOnAchievingThreshold,
      partialCycle: !!sl.partialCycleEnabled,
    },
    // which transactions count: the milestone's own copy of the conditions
    conditions: el.aggDefnTransactionChecks || el.eventEligibility?.eligibilityConditions || [],
    warnings,
  };
}

export function describeMilestone(ms) {
  if (!ms) return "";
  const what = ms.measure === "COUNT" ? `${ms.threshold} eligible transactions` : `₹${Number(ms.threshold).toLocaleString("en-IN")} of eligible spend`;
  const per = ms.period === "ACCOUNT_CREATION_DATE" ? `within ${ms.windowDays} days of account creation` : ms.period === "CUSTOMER_WINDOW" ? "within the customer's own window" : `per ${PERIODS[ms.period]?.label || ms.period}`;
  return `Milestone: ${ms.comparator === "GT" ? "more than" : "at least"} ${what} ${per}, ${ms.cycles} cycle${ms.cycles === 1 ? "" : "s"}${ms.lockOnAchievement ? " (progress locked once reached)" : ""}`;
}
