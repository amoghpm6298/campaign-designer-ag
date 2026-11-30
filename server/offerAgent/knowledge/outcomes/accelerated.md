# Accelerated outcome - multiplier on a live base offer

`outcomeType: "ACCELERATED_REWARDS"`: boosts an existing Rewards offer - the base offer's points x a multiplier, on the transactions this
offer's eligibility selects. Use it for "2x / 3x the base points on weekends / dining" when a base Rewards offer already exists.
Validator: `server/validators/outcomes/accelerated.js`. Transaction lane only (a milestone can't be accelerated).

## Fields
- `baseOffer`: exact name of the Rewards offer being boosted, from `list_base_offers` (pass the offer's endAt; only base offers running
  at least that long qualify). Required.
- `calculation`: always `{ "type": "OUTCOME_MULTIPLIER", "multiplier": 2 }` - the wizard allows nothing else.
- `rewardCurrency`: required, as for Rewards. `posting.expiryDays`: optional.
- `transactionEligibility.groups` narrow which of the base offer's transactions are boosted; processingDate isn't sent.
- Posting can't be off (an accelerated offer must post its boost).

## Do
- If the CVP says "3x" without saying of what, confirm it means 3 times the base offer's points.

## Don't
- Never invent a base offer. Only **ACTIVE (live)** Rewards transaction offers of the same programs are listed - Scheduled and Draft offers
  are not. If none fits, say the base offer has to be configured and live first (it can be its own offer in this conversation, but it must be
  submitted and live before this one can point at it). Don't keep re-running `list_base_offers` hoping for a different answer - the list only
  changes when an offer goes live; check again only when the user says one has.

## Quirks
- Verified live on UAT 2026-10-22 (2x on a base offer, read back identical).
- The UAT engine test (Test tab) can't run accelerated offers - test the base offer there. The mirror test (`test_offer_construct`) can check the boost when the base offer is in this conversation.
