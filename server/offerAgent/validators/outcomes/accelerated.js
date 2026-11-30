// Accelerated outcome: multiplies an existing, live Rewards offer's points. Playbook: knowledge/outcomes/accelerated.md

import { needsCurrency } from "./rewards.js";

export default {
  id: "ACCELERATED_REWARDS",
  playbook: "outcomes/accelerated",
  label: "Accelerated rewards (multiplier on a base offer)",
  usageValueKey: "maxPoints",
  expiry: "optional", // left empty, the wizard sends outcomeExpiryInDays null
  noConditionsWarning: "No eligibility conditions - every transaction that earns on the base offer is accelerated",
  scope({ s, missing }) {
    if (!s.baseOffer?.trim()) missing.push("baseOffer");
  },
  eligibility({ s, warnings }) {
    // the Accelerated wizard's Eligibility step has no processing-date choice
    if (s.transactionEligibility?.processingDate === "POSTING_DATE") warnings.push("processingDate is not sent for an Accelerated offer (its Eligibility step has no such option)");
  },
  calculation({ errors }, calc) {
    if (calc.type !== "OUTCOME_MULTIPLIER") errors.push("An Accelerated offer's calculation must be { type: \"OUTCOME_MULTIPLIER\", multiplier } (the wizard allows nothing else)");
  },
  payout: needsCurrency,
  postingOff({ errors }) {
    errors.push("An Accelerated offer must post its boosted reward - posting.enabled cannot be false");
  },
};
