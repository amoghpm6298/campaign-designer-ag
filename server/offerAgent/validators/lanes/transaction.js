// Transaction offer (dashboard card "Transaction Offers": earned through eligible transactions).
// Playbook: knowledge/offer-types/transaction.md
// Includes the display-only variant (posting off) - see common.posting; the dashboard's separate "Display Only"
// offer type is its own lane (display-only.js, not supported yet).

export default {
  id: "TRANSACTION",
  playbook: "offer-types/transaction",
  label: "Transaction offer",
  supported: true,
  noConditionsWarning: "No transaction eligibility conditions - every transaction in scope will earn",
  posting({ warnings }, p) {
    if (p.mode === "IMMEDIATELY") warnings.push("'Post immediately' payload has not been verified against the dashboard yet");
  },
};
