<!-- requires: -->
# Balance Builder offer - NOT SUPPORTED YET

Dashboard card "Balance Builder - earned by maintaining deposit in account" (data source "Account Balance"), e.g. "keep ₹1 lakh average
balance for the quarter". It's an account-balance milestone, usually on CASA (savings) programs, not credit cards. Not captured; this app
supports credit-card programs only. Validator: `server/validators/lanes/stubs.js` (always fails).

## What to tell the user
- Balance-based offers aren't supported yet (and this app only handles credit-card programs).
- Note seen in UAT (2026-10-27): someone reworked an offer into a CASA ACCOUNT_BALANCE_EVENT threshold milestone by hand in the dashboard -
  that's the dashboard route for now.
