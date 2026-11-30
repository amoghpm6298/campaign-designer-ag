// Cashback outcome: rupees paid from a funding account. Playbook: knowledge/outcomes/cashback.md

import { baseOfferIgnored, noMultiplier } from "./rewards.js";

export default {
  id: "CASHBACK",
  playbook: "outcomes/cashback",
  label: "Cashback (rupees)",
  usageValueKey: "maxAmount",
  expiry: "none", // the wizard has no expiry step for cashback
  scope: baseOfferIgnored,
  calculation: noMultiplier,
  payout({ s, warnings, missing }) {
    if (!s.fundingAccount?.trim()) missing.push("fundingAccount");
    if (s.rewardCurrency?.trim()) warnings.push("rewardCurrency is ignored for a cashback offer");
    warnings.push("Cashback: points/minPoints/maxPoints in the calculation are rupee amounts");
  },
};
