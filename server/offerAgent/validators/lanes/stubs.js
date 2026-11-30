// Offer types the dashboard has but this app can't create yet. Each is a lane so the agent can recognise it,
// read its playbook stub (knowledge/offer-types/<file>.md) and explain - validation always fails, which keeps
// "Create draft" locked. To support one: capture the wizard's calls, extend offerBuilder, and replace its stub
// here with a real module (see lanes/milestone.js).

const stub = (id, label, why) => ({
  id,
  label,
  playbook: `offer-types/${id.toLowerCase().replace(/_/g, "-")}`,
  supported: false,
  scope({ errors }) {
    errors.push(`${label} offers aren't supported by this app yet - ${why}`);
  },
});

export const DISPLAY_ONLY = stub("DISPLAY_ONLY", "Display Only", "the dashboard's separate Display Only offer type hasn't been captured. A Transaction offer with posting turned off (posting.enabled false) gives the same customer-facing card and is supported");
export const GAMIFIED = stub("GAMIFIED", "Gamified", "multi-level milestones haven't been captured from the wizard");
export const EMI_CONVERSION = stub("EMI_CONVERSION", "EMI conversion", "EMI-creation events haven't been captured from the wizard");
export const BALANCE_BUILDER = stub("BALANCE_BUILDER", "Balance Builder", "account-balance milestones haven't been captured from the wizard");
export const EVENT_BASED = stub("EVENT_BASED", "Event based", "non-transactional events haven't been captured from the wizard");
