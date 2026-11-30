<!-- requires: building-blocks/offer-basics, building-blocks/eligibility-and-saved-lists, building-blocks/calculation-types, building-blocks/usage-limits, building-blocks/posting, building-blocks/display-card, building-blocks/dates-and-cycles -->
# Transaction offer

Dashboard card "Transaction Offers - earned through eligible transactions". Every eligible transaction earns on its own.
Validator: `server/validators/lanes/transaction.js` (+ common checks).

## Recognise it
- "N points per ₹X on dining / fuel / all spends", "5% cashback on online shopping", "flat 100 points on every ride".
- A per-transaction rule, even with a cap ("up to 2,000 points a month").
- Not this lane: a reward for reaching a total over a period ("spend ₹50k in a quarter") -> milestone. A boost of an existing
  offer's points ("2x the base points") -> still a Transaction offer, with the accelerated outcome.

## Flow (wizard order)
1. Basics: name, description, dates, issuer, programs, account level (offer-basics).
2. Which transactions earn (eligibility-and-saved-lists): category -> MCC list, merchant -> MID list, min transaction value.
3. Calculation (calculation-types) + currency or funding account (outcome playbook).
4. Caps (usage-limits) - ask; "no cap" is a valid answer.
5. Posting (posting) and the customer card (display-card).

## Spec fields this lane uses
All of offer-basics, `transactionEligibility`, `calculation`, the outcome's `rewardCurrency` / `fundingAccount` / `baseOffer`,
`usageLimits`, `posting`, `display`. No `milestone` block (the validator rejects one on a Transaction offer).

## Display-only variant (posting off)
"Just show it, don't post", "awareness offer", "display-only", "no points, only the card": still a Transaction offer, with
`posting: { enabled: false }`. Eligibility and calculation are still configured (the outcome is computed, not posted), and the
card text is the point of the offer - see building-blocks/posting and building-blocks/display-card. Verified live on UAT 2026-11-10
(reads back as mode COMPUTE). The dashboard's separate "Display Only" offer type is a different lane and not supported.

## Do
- Translate "5X" precisely: 5 points per ₹100, or 5 times the base rate? Ask what the base is.
- Name new lists after the offer: "<offer name> - MCC".
- Propose defaults so the user can just say yes (account level, transaction date, reversal on, no cap skipping, posting 0 days after billing, expiry = currency default).

## Don't
- Don't use a Transaction offer to approximate an unsupported lane (EMI conversion, card activation, balance...). An EMI bonus built as
  "Transaction Value >= ₹10,000" pays on every big purchase, not on EMI conversions.
- Don't invent MCCs, MIDs, caps or narration the user hasn't agreed to - propose them and confirm.

## Quirks
- 'Post immediately' (posting.mode IMMEDIATELY) hasn't been verified against the dashboard - prefer SCHEDULED unless asked.
- Several condition groups = OR between groups; that behaviour is unverified - prefer one group.
- Before creating: always run the mirror test (`test_offer_construct`). After creating: the UAT engine test (Test tab) can run Rewards transaction offers on FullStack programs only; Wrapper programs can't be simulated.

## Worked example
CVP: "AU Anantha: 5 RP per ₹100 on dining, Dec 2026-Mar 2027, max 2,000 points a month."
```json
{ "offerType": "TRANSACTION", "outcomeType": "REWARDS", "name": "AU Anantha Dining 5X",
  "startAt": "2026-12-01T00:00", "endAt": "2027-03-31T23:59", "issuer": "AU Small Finance Bank", "programs": ["AU Anantha Credit Card"],
  "transactionEligibility": { "processingDate": "TRANSACTION_DATE", "groups": [[ { "attribute": "MCC", "operator": "IN", "list": "AU Anantha Dining 5X - MCC", "listItems": ["5812", "5813", "5814"] } ]] },
  "calculation": { "type": "FLAT_MULTIPLIER", "points": 5, "perAmount": 100 }, "rewardCurrency": "<from list_reward_currencies>",
  "usageLimits": [{ "period": "MONTH", "maxPoints": 2000 }],
  "posting": { "mode": "SCHEDULED", "daysAfter": 0, "trigger": "BILLING", "expiryDays": 730, "narration": "5 RP per INR 100 on dining", "reversalNarration": "Dining reward reversed" } }
```
("max 2,000 points a month" is clearly a monthly cap here; "max 500 points" alone is ambiguous - ask per transaction or per period.)
