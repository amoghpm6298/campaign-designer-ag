// Offer calculation (dashboard step "Offer Calculation"): every strategy type the wizard offers for a transaction offer
// except Probabilistic Distribution. OUTCOME_MULTIPLIER is the only type of an ACCELERATED_REWARDS offer (the wizard
// locks the dropdown to it) and is never used otherwise.
//
// Field names come from the dashboard's own code (UAT bundle, extracted 2026-10-15) and differ per type on BOTH sides:
//   write (offer/edit strategyConfig)                      read (GET /benefit/{id} -> strategy)
//   FLAT              strategyFlatValue                    value
//   FLAT_MULTIPLIER   strategyFlatOutcomeValue,            outcomeValue, lowestMultiple
//                     strategyLowestMultiple
//   PERCENTAGE        strategyPercentage                   percentage
//   HIGHER_OF_PCT_OR_X strategyPercentage, strategyMinValue percentage, minValue        (UI: "Percentage with Min")
//   LOWER_OF_PCT_OR_X strategyPercentage, strategyMaxValue percentage, maxValue         (UI: "Percentage with Max")
//   PERCENT_WITH_MIN_MAX  ... strategyMinValue, strategyMaxValue   ... minValue, maxValue (UI: "Percentage with Min and Max")
//   SLAB              slabType + slabValuesList[{startValue, slabType + slabs[{startValue, finishValue,
//                     finishValue, outcomeValue,             flatOutcomeValue | percentOutcomeValue,
//                     minOutcomeValue?, maxOutcomeValue?}]   minOutcomeValue, maxOutcomeValue}]
//   OUTCOME_MULTIPLIER strategyOutcomeMultiplierValue         multiplierValue                (Accelerated only)
// The slab sub-type for "min and max" is spelled PERCENTAGE_MIN_MAX, not PERCENT_WITH_MIN_MAX like the top-level type.
//
// Spec shapes (points are in the offer's reward currency, amounts in rupees):
//   { type: "FLAT", points }                         fixed points per eligible transaction
//   { type: "FLAT_MULTIPLIER", points, perAmount }   points per every full perAmount spent
//   { type: "PERCENTAGE", percent }                  percent of the transaction amount, as points
//   { type: "HIGHER_OF_PCT_OR_X", percent, minPoints }          at least minPoints
//   { type: "LOWER_OF_PCT_OR_X", percent, maxPoints }           at most maxPoints
//   { type: "PERCENT_WITH_MIN_MAX", percent, minPoints, maxPoints }
//   { type: "SLAB", slabType: "FLAT" | "PERCENTAGE" | "HIGHER_OF_PCT_OR_X" | "LOWER_OF_PCT_OR_X" | "PERCENT_WITH_MIN_MAX",
//     slabs: [{ from, to, points | percent, minPoints?, maxPoints? }] }       outcome depends on the amount band
//   { type: "OUTCOME_MULTIPLIER", multiplier }       Accelerated: the base offer's points x multiplier

export const CALCULATION_TYPES = {
  FLAT: { label: "Flat" },
  FLAT_MULTIPLIER: { label: "Flat Multiplier" },
  PERCENTAGE: { label: "Percentage" },
  HIGHER_OF_PCT_OR_X: { label: "Percentage with Min" },
  LOWER_OF_PCT_OR_X: { label: "Percentage with Max" },
  PERCENT_WITH_MIN_MAX: { label: "Percentage with Min and Max" },
  SLAB: { label: "Slab" },
  OUTCOME_MULTIPLIER: { label: "Outcome Multiplier" },
};
export const SLAB_TYPES = ["FLAT", "PERCENTAGE", "HIGHER_OF_PCT_OR_X", "LOWER_OF_PCT_OR_X", "PERCENT_WITH_MIN_MAX"];
const SLAB_WRITE = { PERCENT_WITH_MIN_MAX: "PERCENTAGE_MIN_MAX" };
const SLAB_READ = { PERCENTAGE_MIN_MAX: "PERCENT_WITH_MIN_MAX" };

const needsMin = (t) => t === "HIGHER_OF_PCT_OR_X" || t === "PERCENT_WITH_MIN_MAX";
const needsMax = (t) => t === "LOWER_OF_PCT_OR_X" || t === "PERCENT_WITH_MIN_MAX";
const isPct = (t) => t !== "FLAT" && t !== "FLAT_MULTIPLIER" && t !== "OUTCOME_MULTIPLIER";

const num = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
const str = (v) => (v == null ? "" : String(v));
const has = (v) => v != null && v !== "";

// Mirrors the wizard's own form validation (yup schema in the bundle), so problems surface in chat, not at create.
export function validateCalculation(calc) {
  const errors = [];
  const warnings = [];
  if (!CALCULATION_TYPES[calc?.type]) {
    errors.push(`calculation.type must be one of ${Object.keys(CALCULATION_TYPES).join(", ")}`);
    return { errors, warnings };
  }
  const pctRule = (p, where, min) => {
    if (!(num(p) >= min && num(p) <= 100)) errors.push(`${where}percent must be between ${min} and 100`);
  };
  const minMax = (o, t, where) => {
    if (needsMin(t) && !(num(o.minPoints) >= 1)) errors.push(`${where}minPoints must be at least 1`);
    if (needsMax(t) && !(num(o.maxPoints) >= 1)) errors.push(`${where}maxPoints must be at least 1`);
    if (t === "PERCENT_WITH_MIN_MAX" && num(o.maxPoints) <= num(o.minPoints)) errors.push(`${where}maxPoints must be greater than minPoints`);
  };
  const t = calc.type;
  if (t === "FLAT") {
    if (!(num(calc.points) > 0)) errors.push("calculation.points must be > 0");
  } else if (t === "FLAT_MULTIPLIER") {
    if (!(num(calc.points) > 0)) errors.push("calculation.points must be > 0");
    if (!(num(calc.perAmount) > 0)) errors.push("calculation.perAmount must be > 0");
  } else if (t === "OUTCOME_MULTIPLIER") {
    if (!(num(calc.multiplier) > 0)) errors.push("calculation.multiplier must be > 0");
  } else if (t === "SLAB") {
    const st = calc.slabType;
    if (!SLAB_TYPES.includes(st)) errors.push(`calculation.slabType must be one of ${SLAB_TYPES.join(", ")}`);
    const slabs = Array.isArray(calc.slabs) ? calc.slabs : [];
    if (!slabs.length) errors.push("calculation.slabs needs at least one band { from, to, ... }");
    slabs.forEach((s, i) => {
      const w = `calculation.slabs[${i}].`;
      if (!(num(s?.from) >= 0)) errors.push(`${w}from must be 0 or more`);
      if (!(num(s?.to) > num(s?.from))) errors.push(`${w}to must be greater than from`);
      if (st === "FLAT") {
        if (!(num(s?.points) > 0)) errors.push(`${w}points must be > 0`);
      } else if (SLAB_TYPES.includes(st)) {
        // the wizard allows 0-100 for slab percentages
        pctRule(s?.percent, w, 0);
        minMax(s || {}, st, w);
      }
      if (i > 0 && num(s?.from) < num(slabs[i - 1]?.to)) errors.push(`${w}from overlaps the previous band (which ends at ${slabs[i - 1]?.to})`);
    });
    if (slabs.length > 1) warnings.push("Slab boundaries: whether a band's 'to' value is inclusive hasn't been verified - keep bands from overlapping and test the edges");
  } else {
    pctRule(calc.percent, "calculation.", t === "PERCENTAGE" ? 0 : 1);
    minMax(calc, t, "calculation.");
  }
  if (isPct(t) && t !== "SLAB") warnings.push("Percentage outcomes: how fractional points are rounded hasn't been verified live");
  if (t === "SLAB" && isPct(calc.slabType || "")) warnings.push("Percentage outcomes: how fractional points are rounded hasn't been verified live");
  return { errors, warnings };
}

// strategyConfig for POST offer/edit (moduleType OUTCOME_STRATEGY_AND_USAGE_LIMITS), as the wizard's builder sends it.
export function buildStrategyConfig(calc) {
  const t = calc.type;
  switch (t) {
    case "FLAT":
      return { strategyType: "FLAT", strategyFlatValue: str(calc.points) };
    case "FLAT_MULTIPLIER":
      return { strategyType: "FLAT_MULTIPLIER", strategyFlatOutcomeValue: str(calc.points), strategyLowestMultiple: str(calc.perAmount), strategyCustomAmountFieldKeyName: null };
    case "PERCENTAGE":
      return { strategyType: "PERCENTAGE", strategyPercentage: str(calc.percent), strategyCustomAmountFieldKeyName: null };
    case "HIGHER_OF_PCT_OR_X":
      return { strategyType: t, strategyPercentage: str(calc.percent), strategyMinValue: str(calc.minPoints), strategyCustomAmountFieldKeyName: null };
    case "LOWER_OF_PCT_OR_X":
      return { strategyType: t, strategyPercentage: str(calc.percent), strategyMaxValue: str(calc.maxPoints), strategyCustomAmountFieldKeyName: null };
    case "PERCENT_WITH_MIN_MAX":
      return { strategyType: t, strategyPercentage: str(calc.percent), strategyMinValue: str(calc.minPoints), strategyMaxValue: str(calc.maxPoints), strategyCustomAmountFieldKeyName: null };
    case "SLAB": {
      const st = calc.slabType;
      const slabValuesList = calc.slabs.map((s) => ({
        startValue: str(s.from),
        finishValue: str(s.to),
        outcomeValue: str(st === "FLAT" ? s.points : s.percent),
        ...(needsMin(st) ? { minOutcomeValue: str(s.minPoints) } : {}),
        ...(needsMax(st) ? { maxOutcomeValue: str(s.maxPoints) } : {}),
      }));
      return { strategyType: "SLAB", slabType: SLAB_WRITE[st] || st, slabValuesList, strategyCustomAmountFieldKeyName: null };
    }
    case "OUTCOME_MULTIPLIER":
      return { strategyType: t, strategyOutcomeMultiplierValue: str(calc.multiplier) };
    default:
      throw new Error(`Unsupported calculation type ${t}`);
  }
}

// Read model `strategy` -> spec calculation. Returns { calculation } or { warning } (never guesses).
export function readStrategy(st = {}) {
  const t = st.strategyType;
  const n = (v) => (has(v) ? Number(v) : undefined);
  let c;
  switch (t) {
    case "FLAT":
      c = { type: t, points: n(st.value) };
      break;
    case "FLAT_MULTIPLIER":
      c = { type: t, points: n(st.outcomeValue), perAmount: n(st.lowestMultiple) };
      break;
    case "PERCENTAGE":
      c = { type: t, percent: n(st.percentage) };
      break;
    case "HIGHER_OF_PCT_OR_X":
      c = { type: t, percent: n(st.percentage), minPoints: n(st.minValue) };
      break;
    case "LOWER_OF_PCT_OR_X":
      c = { type: t, percent: n(st.percentage), maxPoints: n(st.maxValue) };
      break;
    case "PERCENT_WITH_MIN_MAX":
      c = { type: t, percent: n(st.percentage), minPoints: n(st.minValue), maxPoints: n(st.maxValue) };
      break;
    case "SLAB": {
      const slabType = SLAB_READ[st.slabType] || st.slabType;
      c = {
        type: t,
        slabType,
        slabs: (st.slabs || []).map((s) => ({
          from: n(s.startValue),
          to: n(s.finishValue),
          ...(slabType === "FLAT" ? { points: n(s.flatOutcomeValue ?? s.outcomeValue) } : { percent: n(s.percentOutcomeValue ?? s.outcomeValue) }),
          ...(needsMin(slabType) ? { minPoints: n(s.minOutcomeValue) } : {}),
          ...(needsMax(slabType) ? { maxPoints: n(s.maxOutcomeValue) } : {}),
        })),
      };
      break;
    }
    case "OUTCOME_MULTIPLIER":
      c = { type: t, multiplier: n(st.multiplierValue) };
      break;
    default:
      return { warning: `Calculation type ${t} is not supported by this tool yet` };
  }
  const { errors } = validateCalculation(c);
  if (errors.length) return { calculation: c, warning: `Calculation values could not be read cleanly from the source offer (${errors[0]}; strategy: ${JSON.stringify(st)}) - do not promote until fixed` };
  return { calculation: c };
}

const rs = (a) => `₹${Number(a).toLocaleString("en-IN")}`;
// unit "cashback" -> rupee amounts ("₹50 cashback"); anything else is a points currency name ("50 Reward Points")
const val = (v, unit) => (unit === "cashback" ? `${rs(v)} cashback` : `${v} ${unit}`);
const pctText = (o, t, unit) =>
  `${o.percent}% of the amount as ${unit}${needsMin(t) ? `, at least ${val(o.minPoints, unit)}` : ""}${needsMax(t) ? `${needsMin(t) ? " and" : ","} at most ${val(o.maxPoints, unit)}` : ""}`;

export function describeCalculation(c, unit = "points") {
  if (!c) return "";
  switch (c.type) {
    case "FLAT":
      return `${val(c.points, unit)} per eligible transaction`;
    case "FLAT_MULTIPLIER":
      return `${val(c.points, unit)} per ${rs(c.perAmount)} spent`;
    case "OUTCOME_MULTIPLIER":
      return `${c.multiplier}x the base offer's ${unit}`;
    case "SLAB":
      return `by amount band: ${(c.slabs || [])
        .map((s) => `${rs(s.from)}-${rs(s.to)} → ${c.slabType === "FLAT" ? val(s.points, unit) : pctText(s, c.slabType, unit)}`)
        .join("; ")}`;
    default:
      return pctText(c, c.type, unit);
  }
}

// Expected points for one transaction (used to plan tests). Fractional points are floored - unverified, flagged in the plan.
function pct(o, t, amount) {
  let p = Math.floor((amount * num(o.percent)) / 100);
  if (needsMin(t)) p = Math.max(p, num(o.minPoints));
  if (needsMax(t)) p = Math.min(p, num(o.maxPoints));
  return p;
}
export function slabFor(calc, amount) {
  return (calc.slabs || []).find((s) => amount >= num(s.from) && amount <= num(s.to)) || null;
}
export function pointsFor(calc, amount) {
  if (!calc) return 0;
  switch (calc.type) {
    case "FLAT":
      return num(calc.points);
    case "FLAT_MULTIPLIER":
      return Math.floor(amount / num(calc.perAmount)) * num(calc.points);
    case "SLAB": {
      const s = slabFor(calc, amount);
      if (!s) return 0;
      return calc.slabType === "FLAT" ? num(s.points) : pct(s, calc.slabType, amount);
    }
    default:
      return pct(calc, calc.type, amount);
  }
}

// How the expected points for `amount` were worked out, for the test plan.
export function explainPoints(calc, amount) {
  if (!calc) return "";
  const got = pointsFor(calc, amount);
  switch (calc.type) {
    case "FLAT":
      return `flat ${calc.points}`;
    case "FLAT_MULTIPLIER":
      return `${rs(amount)} → ${Math.floor(amount / num(calc.perAmount))} blocks of ${rs(calc.perAmount)} × ${calc.points}`;
    case "SLAB": {
      const s = slabFor(calc, amount);
      if (!s) return `${rs(amount)} is outside every slab → 0`;
      return `${rs(amount)} is in the ${rs(s.from)}-${rs(s.to)} slab → ${calc.slabType === "FLAT" ? `flat ${s.points}` : `${s.percent}% = ${got}`}`;
    }
    default: {
      const raw = (amount * num(calc.percent)) / 100;
      const note = got !== Math.floor(raw) ? ` (${Math.floor(raw)} raised/lowered to the ${got > Math.floor(raw) ? "minimum" : "maximum"})` : "";
      return `${calc.percent}% of ${rs(amount)} = ${raw}${raw !== Math.floor(raw) ? " → " + Math.floor(raw) : ""}${note}`;
    }
  }
}
