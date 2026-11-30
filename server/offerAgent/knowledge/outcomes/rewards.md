# Rewards outcome - points in a reward currency

`outcomeType: "REWARDS"`. Validator: `server/validators/outcomes/rewards.js`.

## Fields
- `rewardCurrency`: the currency's exact name from `list_reward_currencies` (it depends on the issuer AND the programs, so look it up after
  programs are known). Required.
- Calculation numbers (points, minPoints, maxPoints) are points in that currency.
- `posting.expiryDays` is required: propose the currency's `defaultExpiryDays`.
- Caps use `maxPoints` (and/or `maxCount`).

## Do
- Mention the currency's rupee value when it helps the user sanity-check ("5 points per ₹100 = 1.25% back at ₹0.25 a point").
- If several currencies come back, ask which one; don't pick silently.

## Quirks
- Multi-currency issuers (e.g. AU Anantha): the dashboard's own Submit re-saves the calculation step and clears the currency. Submit
  from this app, not from the dashboard. The app's submit checks the currency is still there afterwards.
- `"5% back"` can be points or cashback - ask if the CVP doesn't say.
