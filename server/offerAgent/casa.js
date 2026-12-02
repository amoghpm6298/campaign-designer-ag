// Savings account and debit card offers (Smart Engage is bank-wide since 2026-12-02). Not captured from the Hyperface
// dashboard: this app's own shapes, modelled on what Indian banks run (research 2025-26: DBS balance build, IndusInd
// Golden Ticket, HDFC salary and debit offers, ICICI dormancy reward, SBI debit activation).
//
// Program types: an offer is for one product type, and its programs are that type's catalogue entries.
//   CREDIT_CARD      card logos                 lanes TRANSACTION, MILESTONE
//   DEBIT_CARD       debit card variants        lanes TRANSACTION, MILESTONE (debit spend), EVENT_BASED (activation)
//   SAVINGS_ACCOUNT  savings account variants   lanes BALANCE_BUILDER, EVENT_BASED
//
// Balance Builder (spec.balance): rewards keeping or growing money in the account over a cycle.
//   { measure: "AMB" | "EOD_HELD" | "NET_INFLOW", basis: "GROWTH" | "LEVEL", threshold: 25000,
//     period: "CALENDAR_MONTH" | "QUARTER" | "CUSTOMER_WINDOW", cycles: 1, holdDays?: 30 }
//   AMB        the average monthly balance (what banks measure; never one day's balance)
//   EOD_HELD   the end-of-day balance kept at or above the threshold every day for holdDays
//   NET_INFLOW money in minus money out over the cycle (salary, transfers in, less transfers out)
//   GROWTH     the threshold is growth over the starting balance (the AMB of the month before the cycle); LEVEL = the balance itself
//   A percentage reward is a share of the growth (or of the net inflow), so it needs GROWTH or NET_INFLOW.
//
// Event offer (spec.event): one reward for one thing the customer does.
//   { type: one of EVENT_TYPES, minAmount?: 25000 }

import { DT_RE } from "./validators/common.js";
import { alignedEnd } from "./milestone.js";

export const PROGRAM_TYPES = {
  CREDIT_CARD: { label: "Credit card", line: "credit_card", lanes: ["TRANSACTION", "MILESTONE", "DISPLAY_ONLY", "GAMIFIED", "EMI_CONVERSION", "EVENT_BASED"] },
  DEBIT_CARD: { label: "Debit card", line: "debit_card", lanes: ["TRANSACTION", "MILESTONE", "EVENT_BASED"] },
  SAVINGS_ACCOUNT: { label: "Savings account", line: "savings", lanes: ["BALANCE_BUILDER", "EVENT_BASED"] },
};
export const PROGRAM_TYPE_OF_LINE = { credit_card: "CREDIT_CARD", debit_card: "DEBIT_CARD", savings: "SAVINGS_ACCOUNT" };

export const BALANCE_MEASURES = {
  AMB: { label: "Average monthly balance" },
  EOD_HELD: { label: "End-of-day balance kept every day" },
  NET_INFLOW: { label: "Net money in" },
};
export const BALANCE_PERIODS = {
  CALENDAR_MONTH: { label: "Calendar month", days: 30 },
  QUARTER: { label: "Quarter", days: 91 },
  CUSTOMER_WINDOW: { label: "The customer's own window" },
};

export const EVENT_TYPES = {
  SALARY_CREDIT: { label: "Salary credited", program: "SAVINGS_ACCOUNT", action: "salary_credit", amount: "optional" },
  FIRST_FUNDING: { label: "New account funded", program: "SAVINGS_ACCOUNT", action: "first_funding", amount: "required" },
  MANDATE_SETUP: { label: "Autopay set up (UPI AutoPay, NACH or standing instruction)", program: "SAVINGS_ACCOUNT", action: "mandate_setup" },
  FIRST_UPI: { label: "First UPI payment from the account", program: "SAVINGS_ACCOUNT", action: "reactivation" },
  REACTIVATION: { label: "A transaction from an inoperative or quiet account", program: "SAVINGS_ACCOUNT", action: "reactivation" },
  DEBIT_ACTIVATION: { label: "Debit card activated and first purchase", program: "DEBIT_CARD", action: "debit_activation" },
};

const num = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
const days = (a, b) => Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86400e3);

// A balance or event offer pays a set amount, or (balance growth only) a share of it.
function calcFor(ctx, { percentOk }) {
  const { s, errors } = ctx;
  const t = s.calculation?.type;
  if (!t) return;
  const ok = ["FLAT", ...(percentOk ? ["PERCENTAGE", "LOWER_OF_PCT_OR_X"] : [])];
  if (!ok.includes(t)) errors.push(`calculation.type must be ${ok.join(" or ")} for this offer${percentOk ? "" : " (a set amount for the event)"}`);
}

export const balanceBuilderLane = {
  id: "BALANCE_BUILDER",
  playbook: "offer-types/balance-builder",
  label: "Balance Builder (savings: keep or grow money in the account)",
  supported: true,
  noTransactions: true,
  scope(ctx) {
    const { s, outcome, errors, warnings, missing } = ctx;
    if (outcome.id === "ACCELERATED_REWARDS") errors.push("A Balance Builder offer can't be Accelerated - use REWARDS or CASHBACK");
    const b = s.balance;
    if (!b) return void missing.push("balance");
    if (!BALANCE_MEASURES[b.measure]) errors.push(`balance.measure must be ${Object.keys(BALANCE_MEASURES).join(", ")}`);
    const basis = b.measure === "NET_INFLOW" ? "GROWTH" : b.basis;
    if (!["GROWTH", "LEVEL"].includes(basis)) missing.push("balance.basis");
    if (b.threshold == null || b.threshold === "") missing.push("balance.threshold");
    else if (!(num(b.threshold) > 0)) errors.push("balance.threshold must be rupees, > 0");
    if (b.measure === "EOD_HELD") {
      if (b.holdDays == null || b.holdDays === "") missing.push("balance.holdDays");
      else if (!(Number.isInteger(num(b.holdDays)) && num(b.holdDays) >= 1 && num(b.holdDays) <= 92)) errors.push("balance.holdDays must be whole days, 1 to 92");
      if (basis === "GROWTH") warnings.push("End-of-day balance with growth: the balance must stay at the starting balance plus the threshold every day");
    } else if (b.holdDays != null && b.holdDays !== "") errors.push("balance.holdDays only applies to measure EOD_HELD");
    if (b.measure === "AMB" && basis === "LEVEL" && num(b.threshold) < 5000) warnings.push("An average balance level this low is below most accounts' minimum balance: is it meant as growth?");
    // when the cycles run: calendar cycles for fixed dates, the customer's own window for opt-in or given offers
    const per = s.startsOn === "OPT_IN" || s.startsOn === "GIVEN";
    if (!b.period) missing.push("balance.period");
    else if (!BALANCE_PERIODS[b.period]) errors.push(`balance.period must be ${Object.keys(BALANCE_PERIODS).join(", ")}`);
    else if (per && b.period !== "CUSTOMER_WINDOW") errors.push("An opt-in or given offer runs over the customer's own window: balance.period must be CUSTOMER_WINDOW");
    else if (!per && b.period === "CUSTOMER_WINDOW") errors.push("balance.period CUSTOMER_WINDOW needs startsOn OPT_IN or GIVEN (with windowDays)");
    const cycles = b.cycles == null || b.cycles === "" ? 1 : num(b.cycles);
    if (!(Number.isInteger(cycles) && cycles >= 1 && cycles <= 12)) errors.push("balance.cycles must be a whole number, 1 to 12");
    if (b.period === "CUSTOMER_WINDOW" && cycles !== 1) errors.push("A customer-window balance offer has one cycle");
    if (b.period === "CUSTOMER_WINDOW" && b.measure === "AMB" && num(s.windowDays) < 30) errors.push("An average monthly balance needs a window of at least 30 days - use EOD_HELD or NET_INFLOW for a shorter one");
    if (["CALENDAR_MONTH", "QUARTER"].includes(b.period) && DT_RE.test(s.startAt || "") && DT_RE.test(s.endAt || "")) {
      const end = alignedEnd(b.period, s.startAt, cycles);
      if (!end) errors.push(`A ${BALANCE_PERIODS[b.period].label.toLowerCase()} cycle starts on the 1st${b.period === "QUARTER" ? " of a quarter (Jan, Apr, Jul, Oct)" : ""} at 00:00: move startAt`);
      else if (end !== s.endAt) errors.push(`${cycles} ${BALANCE_PERIODS[b.period].label.toLowerCase()} cycle(s) from ${s.startAt} end at ${end}: set endAt to ${end}`);
    }
    calcFor(ctx, { percentOk: basis === "GROWTH" });
    if (["PERCENTAGE"].includes(s.calculation?.type) && !(s.usageLimits || []).length) warnings.push("A share of the growth with no cap: add a cap (LOWER_OF_PCT_OR_X with maxPoints, or a usage limit)");
  },
  posting({ errors }, p) {
    if (p.mode === "SCHEDULED" && p.trigger !== "SUBSCRIPTION_END") errors.push("A Balance Builder pays when the cycle ends: posting.trigger must be SUBSCRIPTION_END");
    if (p.mode === "IMMEDIATELY") errors.push("A Balance Builder is judged at the end of the cycle: posting.mode must be SCHEDULED");
  },
};

export const eventLane = {
  id: "EVENT_BASED",
  playbook: "offer-types/event-based",
  label: "Event offer (one reward for one thing the customer does: salary credit, autopay, first funding, activation)",
  supported: true,
  noTransactions: true,
  scope(ctx) {
    const { s, outcome, errors, missing } = ctx;
    if (outcome.id === "ACCELERATED_REWARDS") errors.push("An event offer can't be Accelerated - use REWARDS or CASHBACK");
    const e = s.event;
    if (!e?.type) return void missing.push("event.type");
    const meta = EVENT_TYPES[e.type];
    if (!meta) return void errors.push(`event.type must be one of ${Object.keys(EVENT_TYPES).join(", ")}`);
    if (s.programType && s.programType !== meta.program) errors.push(`${meta.label} is a ${PROGRAM_TYPES[meta.program].label.toLowerCase()} event: programType must be ${meta.program}`);
    if (meta.amount === "required" && (e.minAmount == null || e.minAmount === "")) missing.push("event.minAmount");
    if (e.minAmount != null && e.minAmount !== "") {
      if (!meta.amount) errors.push(`event.minAmount doesn't apply to ${meta.label}`);
      else if (!(num(e.minAmount) > 0)) errors.push("event.minAmount must be rupees, > 0");
    }
    calcFor(ctx, { percentOk: false });
  },
  posting({ s, errors, warnings }, p) {
    if (p.mode === "SCHEDULED" && !["TRANSACTION", "SUBSCRIPTION_END"].includes(p.trigger)) errors.push("An event offer pays after the event (posting.trigger TRANSACTION) or at the end of the window (SUBSCRIPTION_END)");
    if (!(s.usageLimits || []).some((u) => u?.period === "LIFETIME" && num(u.maxCount) === 1)) warnings.push("An event reward is usually once per customer: add usageLimits [{ period: LIFETIME, maxCount: 1 }]");
  },
};

// The offer's window in days, for costing: the customer's own window, or the balance cycle, or the offer's dates.
export function windowDaysOf(s) {
  if (s.startsOn === "OPT_IN" || s.startsOn === "GIVEN") return num(s.windowDays);
  const b = s.balance;
  if (b && BALANCE_PERIODS[b.period]?.days) return BALANCE_PERIODS[b.period].days;
  return DT_RE.test(s.startAt || "") && DT_RE.test(s.endAt || "") ? days(s.startAt, s.endAt) : NaN;
}
