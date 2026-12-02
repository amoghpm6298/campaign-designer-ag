// Milestone offer (dashboard card "Milestone Offers": earned by meeting spending thresholds).
// Playbook: knowledge/offer-types/milestone.md. Threshold/period/cycle/date-alignment rules live in server/milestone.js.

import { validateMilestone } from "../../milestone.js";

export default {
  id: "MILESTONE",
  playbook: "offer-types/milestone",
  label: "Milestone offer",
  supported: true,
  noConditionsWarning: "No transaction conditions - every transaction counts towards the milestone",
  scope(ctx) {
    const { s, outcome, errors, warnings, missing } = ctx;
    if (outcome.id === "ACCELERATED_REWARDS") errors.push("A milestone offer can't be Accelerated - use REWARDS or CASHBACK");
    if (!s.milestone) {
      missing.push("milestone");
      return;
    }
    if (s.programType !== "CREDIT_CARD" && s.milestone.period === "BILLING_MONTH") errors.push("Only a credit card has a billing month: use CALENDAR_MONTH");
    const v = validateMilestone(s);
    errors.push(...v.errors);
    warnings.push(...v.warnings);
    missing.push(...v.missing);
  },
  posting({ s, errors }, p) {
    // the milestone wizard offers only "subscription ends" (cycle end) as the posting event
    if (p.mode === "SCHEDULED" && s.milestone && p.trigger !== "SUBSCRIPTION_END") errors.push("A milestone posts when the cycle ends: posting.trigger must be SUBSCRIPTION_END");
  },
};
