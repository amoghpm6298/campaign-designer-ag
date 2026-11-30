// Rewards outcome: points in a reward currency. Playbook: knowledge/outcomes/rewards.md

export function baseOfferIgnored({ s, warnings }) {
  if (s.baseOffer?.trim()) warnings.push("baseOffer is ignored unless outcomeType is ACCELERATED_REWARDS");
}

export function noMultiplier({ errors }, calc) {
  if (calc.type === "OUTCOME_MULTIPLIER") errors.push("OUTCOME_MULTIPLIER is only for outcomeType ACCELERATED_REWARDS");
}

export function needsCurrency({ s, warnings, missing }) {
  if (!s.rewardCurrency?.trim()) missing.push("rewardCurrency");
  if (s.fundingAccount?.trim()) warnings.push("fundingAccount is ignored for a rewards offer");
}

export default {
  id: "REWARDS",
  playbook: "outcomes/rewards",
  label: "Rewards (points)",
  usageValueKey: "maxPoints",
  expiry: "required",
  scope: baseOfferIgnored,
  calculation: noMultiplier,
  payout: needsCurrency,
};
