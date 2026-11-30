# Knowledge base - index

Playbooks the agent loads while building offers. Each file is plain markdown; edit it and the next conversation turn
uses the new text (no restart). Names below are what `read_playbook` takes.

A lane playbook starts with a `requires:` comment listing the building blocks it needs; `start_offer` loads the lane,
its outcome and those blocks (each only once per conversation). Hard rules live in code (`server/validators/`) - a
playbook says what to do and why; the validator stops what must never happen.

## Offer types (lanes) - one per card in the dashboard's "What type of Offer are you creating?"
- offer-types/transaction - Transaction Offers: earned through eligible transactions (incl. display-only / posting off). SUPPORTED
- offer-types/milestone - Milestone Offers: earned by meeting a spend / count threshold per cycle (incl. welcome offers). SUPPORTED
- offer-types/display-only - the dashboard's separate "Display Only" type. NOT SUPPORTED (use a Transaction offer with posting off)
- offer-types/gamified - Gamified Offers: milestones at multiple levels. NOT SUPPORTED
- offer-types/emi-conversion - EMI Conversion: earned by converting spends to EMI. NOT SUPPORTED
- offer-types/balance-builder - Balance Builder: earned by maintaining a deposit balance. NOT SUPPORTED
- offer-types/event-based - Event Based: earned on non-transactional events. NOT SUPPORTED

## Outcomes - what the offer pays (any lane)
- outcomes/rewards - points in a reward currency
- outcomes/cashback - rupees paid from a funding account
- outcomes/accelerated - a multiplier on a live base Rewards offer

## Building blocks - shared by several lanes
- building-blocks/offer-basics - name, dates, scope (issuer, programs, account/customer level), cap skipping, reversal
- building-blocks/eligibility-and-saved-lists - transaction conditions, MCC/MID/TID/Txn code saved lists
- building-blocks/calculation-types - the calculation types and how to pick one from business language
- building-blocks/usage-limits - caps per day/week/month/... vs per-transaction max
- building-blocks/posting - when the outcome posts, expiry, ledger text, posting off (display-only)
- building-blocks/display-card - the customer-facing card in the cardholder app
- building-blocks/dates-and-cycles - date formats, relative dates, cycle-aligned dates

## Issuers - tenant quirks
- issuers/au-small-finance-bank - AU Small Finance Bank (UAT)
