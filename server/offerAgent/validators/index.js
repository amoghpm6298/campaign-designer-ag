// Spec validation = shared building blocks + the offer's lane module + its outcome module.
//
//   lanes/<lane>.js         rules for one offer type (dashboard card), paired with knowledge/offer-types/<lane>.md
//   outcomes/<outcome>.js   rules for one outcome (Rewards / Cashback / Accelerated), paired with knowledge/outcomes/<outcome>.md
//   common.js               rules every offer shares (dates, scope, eligibility + saved lists, calculation shape, caps, posting, display)
//
// Returns { errors, warnings, missing, ok }. `missing` keeps the order the agent should ask in.
// Adding a lane: write lanes/<lane>.js (hooks: scope, posting, noConditionsWarning), add it to LANES, write its playbook,
// add an eval scenario.

import * as common from "./common.js";
import transaction from "./lanes/transaction.js";
import milestone from "./lanes/milestone.js";
import * as stubs from "./lanes/stubs.js";
import { balanceBuilderLane, eventLane } from "../casa.js";
import rewards from "./outcomes/rewards.js";
import cashback from "./outcomes/cashback.js";
import accelerated from "./outcomes/accelerated.js";

export const LANES = {
  TRANSACTION: transaction,
  MILESTONE: milestone,
  DISPLAY_ONLY: stubs.DISPLAY_ONLY,
  GAMIFIED: stubs.GAMIFIED,
  EMI_CONVERSION: stubs.EMI_CONVERSION,
  BALANCE_BUILDER: balanceBuilderLane, // savings (2026-12-02, casa.js)
  EVENT_BASED: eventLane,
};

export const OUTCOMES = {
  REWARDS: rewards,
  CASHBACK: cashback,
  ACCELERATED_REWARDS: accelerated,
};

// The lane of a spec. Specs saved before lanes existed have no offerType: a milestone block means MILESTONE,
// anything else was a Transaction offer.
export function laneOf(spec) {
  return spec?.offerType || (spec?.milestone ? "MILESTONE" : "TRANSACTION");
}

export function validateSpec(spec) {
  const s = spec || {};
  const errors = [];
  const warnings = [];
  const missing = [];
  const laneId = laneOf(s);
  const lane = LANES[laneId];
  const outcome = OUTCOMES[s.outcomeType] || rewards; // unknown outcome: basics() reports it; check the rest as Rewards
  const ctx = { s, lane: lane || transaction, outcome, errors, warnings, missing };

  common.basics(ctx);
  if (!lane) errors.push(`offerType must be one of ${Object.keys(LANES).join(", ")}`);
  else if (s.milestone && laneId !== "MILESTONE") errors.push(`A milestone block only belongs on a MILESTONE offer (this one is ${laneId}) - remove milestone or change the offer type`);
  else if (s.balance && laneId !== "BALANCE_BUILDER") errors.push(`A balance block only belongs on a BALANCE_BUILDER offer (this one is ${laneId}) - remove balance or change the offer type`);
  else if (s.event && laneId !== "EVENT_BASED") errors.push(`An event block only belongs on an EVENT_BASED offer (this one is ${laneId}) - remove event or change the offer type`);
  ctx.lane.scope?.(ctx);
  outcome.scope?.(ctx);
  common.eligibility(ctx);
  common.calculation(ctx);
  common.usageLimits(ctx);
  common.posting(ctx);
  common.display(ctx);

  return { errors, warnings, missing, ok: errors.length === 0 && missing.length === 0 };
}
