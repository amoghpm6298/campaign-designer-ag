<!-- requires: building-blocks/offer-basics, building-blocks/dates-and-cycles, building-blocks/posting, building-blocks/display-card -->
# Balance Builder offer (savings accounts)

Rewards keeping or growing money in a savings account over a cycle. Built in this app (2026-12-02), modelled on what banks run:
DBS "balance build" (a reward on the increase in balance), IndusInd Golden Ticket, tiered average-balance rewards.
Validator: `casa.js` (balanceBuilderLane). programType SAVINGS_ACCOUNT; programs are the bank's savings account variants.

## Recognise it
- "₹500 for growing the balance by ₹50,000 this quarter", "1% of the growth up to ₹500", "keep ₹1 lakh average for 3 months".
- Not this lane: a reward for one deposit or a salary credit (EVENT_BASED), an FD or RD (that is an offering, not an offer).

## The balance block
```json
"balance": { "measure": "AMB" | "EOD_HELD" | "NET_INFLOW", "basis": "GROWTH" | "LEVEL", "threshold": 50000,
  "period": "CALENDAR_MONTH" | "QUARTER" | "CUSTOMER_WINDOW", "cycles": 1, "holdDays": 30 }
```
- AMB: the average monthly balance. This is what banks measure: always propose it first. Never judge on one day's balance.
- EOD_HELD: the end-of-day balance at or above the target every day for holdDays (stricter; for short windows).
- NET_INFLOW: money in minus money out over the cycle (always growth).
- GROWTH: the threshold is growth over the starting balance (the average of the month before the cycle). Propose GROWTH for
  "grow deposits": a LEVEL target pays people who already had the money.
- period: QUARTER or CALENDAR_MONTH for fixed-date offers and benefits (start on the 1st of the month or quarter at 00:00; end at
  00:00 after the last cycle). CUSTOMER_WINDOW for opt-in or given offers (cycles 1; an AMB needs a window of 30 days or more).

## Rules
- calculation: `{ "type": "FLAT", "points": N }` (once per cycle when the target is met), or a share of the growth:
  `{ "type": "LOWER_OF_PCT_OR_X", "percent": 1, "maxPoints": 500 }` (GROWTH or NET_INFLOW only). Always capped.
- No transaction conditions.
- posting: `{ "mode": "SCHEDULED", "daysAfter": 0, "trigger": "SUBSCRIPTION_END", ... }`: it pays when the cycle ends.
- Outcome Cashback (rupees) or Rewards.
- Say in the terms: measured on the average monthly balance, against the month before; money moved out and back in does not count.

## Don't
- Never reward moving money out, and never aim it at people with a low balance.
