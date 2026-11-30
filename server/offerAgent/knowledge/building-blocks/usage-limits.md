# Usage limits (caps)

"A customer can earn up to N times and/or N points per period." Validator: `server/validators/common.js` usageLimits.

```json
"usageLimits": [{ "period": "DAY" | "WEEK" | "MONTH" | "BILLING_CYCLE" | "QUARTER" | "ANNUAL" | "LIFETIME", "maxCount": 10, "maxPoints": 2000 }]
```
- Each entry needs maxCount and/or the value cap: `maxPoints` for Rewards/Accelerated, `maxAmount` (rupees) for Cashback.
- One entry per period (no period twice).
- Milestone offers have no caps step - leave usageLimits empty there.

## Do
- Ask whether there's a cap; "no cap" is a fine answer. "Up to ₹300 a month" on a cashback offer = `{ "period": "MONTH", "maxAmount": 300 }`.
- A per-transaction ceiling belongs in the calculation (maxPoints), not here - ask when the CVP's "max N" could be either.
