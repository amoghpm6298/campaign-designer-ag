# Posting - when the outcome reaches the customer

Validator: `server/validators/common.js` posting (+ lane and outcome hooks).

```json
"posting": { "enabled": true, "mode": "SCHEDULED" | "IMMEDIATELY", "daysAfter": 0, "trigger": "BILLING" | "TRANSACTION" | "SUBSCRIPTION_END",
             "expiryDays": 730, "narration": "5 RP earned per INR 100", "reversalNarration": "5 RP reversed" }
```
- Default to propose: SCHEDULED, 0 days after BILLING.
- `expiryDays`: Rewards - required (propose the currency's defaultExpiryDays); Accelerated - optional; Cashback - none (doesn't expire).
- `narration` = the ledger comment when the outcome posts; `reversalNarration` = the comment on reversal. Propose both from the CVP.
- Milestone: trigger must be SUBSCRIPTION_END (posts when the cycle ends).
- 'Post immediately' hasn't been verified against the dashboard - prefer SCHEDULED unless asked.

## Posting off - display-only / "shadow" offers
`"posting": { "enabled": false }` when the user says "just show it, don't post", "awareness / display-only offer", "posting off", "no points,
only the card". Eligibility and calculation are still required (the outcome is computed but not posted), mode/days/trigger/expiry are not
needed. The customer card is then the point of the offer - see building-blocks/display-card. Can't be combined with an Accelerated outcome.
Verified live on UAT 2026-11-10 (reads back as mode COMPUTE; the dashboard list shows a blank Outcome Type).
