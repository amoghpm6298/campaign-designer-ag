<!-- requires: building-blocks/offer-basics, building-blocks/eligibility-and-saved-lists, building-blocks/dates-and-cycles, building-blocks/posting, building-blocks/display-card -->
# Milestone offer

Dashboard card "Milestone Offers - earned by meeting spending thresholds". A customer's spend total or transaction count over a
cycle is compared to a target; reaching it pays a fixed outcome once for that cycle.
Validator: `server/validators/lanes/milestone.js` + `server/milestone.js` (thresholds, periods, date alignment).

## Recognise it
- "Spend ₹50,000 in a quarter, get 500 points", "10 transactions a month -> ₹100 cashback".
- Welcome offers: "spend ₹10,000 in the first 30 days" (period ACCOUNT_CREATION_DATE).
- Anniversary spend (ANNIVERSARY_YEAR).
- Not this lane: a birthday reward (not supported - say so); several levels of target in one offer ("₹25k -> 200, ₹50k -> 500") is a
  Gamified offer (not supported) - offer separate milestone offers instead, and say each pays independently.

## The milestone block
```json
"milestone": { "measure": "SPEND" | "COUNT", "comparator": "GTE" (at least, default) | "GT", "threshold": 50000,
  "period": "QUARTER" | "CALENDAR_MONTH" | "CALENDAR_YEAR" | "BILLING_MONTH" | "ANNIVERSARY_YEAR" | "WEEK" | "DAY" | "ACCOUNT_CREATION_DATE" | "CUSTOMER_WINDOW",
  "cycles": 2, "windowDays": 30, "lockOnAchievement": false, "partialCycle": false }
```
- threshold is rupees for SPEND, a count for COUNT (whole number).
- windowDays only for ACCOUNT_CREATION_DATE (the welcome window); cycles 1 for a welcome offer.
- CUSTOMER_WINDOW: the offer starts per customer (spec startsOn OPT_IN or GIVEN, spec windowDays): "spend ₹2,000 within 7 days of
  opting in". cycles 1. Counted from that customer's own start, so there are no calendar dates to align.
- `transactionEligibility.groups` say which transactions count towards the total (e.g. Transaction Value >= 500, an MCC list).
  No conditions = every transaction counts.

## Rules that differ from a Transaction offer
- calculation is always `{ "type": "FLAT", "points": N }` (points, or rupees for cashback) - paid once per cycle when the target is reached.
- No usageLimits (the milestone wizard has no caps step).
- posting: `{ "mode": "SCHEDULED", "daysAfter": 0, "trigger": "SUBSCRIPTION_END", ... }` - it posts when the cycle ends.
- Outcome Rewards or Cashback. A milestone can't be Accelerated.
- Dates must line up with the cycles - see building-blocks/dates-and-cycles. Work them out for the user and state them back.

## Quirks
- Quarter alignment is verified live (UAT, 2026-10-22). Calendar month / year are assumed to work the same way (unverified).
- Other periods (billing month, anniversary, week, day, welcome) are per-account or rolling; their alignment rule hasn't been
  captured - if Create draft fails at Eligibility with "must be aligned", adjust the dates.
- The welcome (account-creation) window hasn't been created live yet - ask the user to check the draft in the dashboard.
- The UAT engine test (Test tab) can't run milestone offers yet. The mirror test (`test_offer_construct`) can - run it as for any offer.

## Worked examples
"Spend ₹50,000 in a quarter -> 500 RP, 2 quarters from Jan 2027, only transactions of ₹500+":
```json
{ "offerType": "MILESTONE", "outcomeType": "REWARDS", "startAt": "2027-01-01T00:00", "endAt": "2027-07-01T00:00",
  "milestone": { "measure": "SPEND", "comparator": "GTE", "threshold": 50000, "period": "QUARTER", "cycles": 2 },
  "transactionEligibility": { "processingDate": "TRANSACTION_DATE", "groups": [[ { "attribute": "TXN_AMOUNT", "operator": "GTE", "value": 500 } ]] },
  "calculation": { "type": "FLAT", "points": 500 }, "usageLimits": [],
  "posting": { "mode": "SCHEDULED", "daysAfter": 0, "trigger": "SUBSCRIPTION_END", "expiryDays": 730 } }
```
"Welcome: spend ₹10,000 within 30 days of getting the card -> 1,000 points; offer open all of 2027":
`"milestone": { "measure": "SPEND", "threshold": 10000, "period": "ACCOUNT_CREATION_DATE", "windowDays": 30, "cycles": 1 }`,
`"calculation": { "type": "FLAT", "points": 1000 }`.
