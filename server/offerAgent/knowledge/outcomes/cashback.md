# Cashback outcome - rupees from a funding account

`outcomeType: "CASHBACK"`. Validator: `server/validators/outcomes/cashback.js`.

## Fields
- `fundingAccount`: the exact name of the issuer's funding account the cashback is paid from (`list_funding_accounts`). Required.
- Calculation numbers (points, minPoints, maxPoints) are **rupee amounts**: `{ "type": "LOWER_OF_PCT_OR_X", "percent": 5, "maxPoints": 100 }`
  = 5% cashback up to ₹100 per transaction.
- Caps use `maxAmount` (rupees) and/or `maxCount` - not maxPoints.
- No reward currency, no expiry (cashback doesn't expire; the wizard has no expiry step).

## Do
- Look up funding accounts and ask which one if there are several (names can be similar, e.g. two called "test").

## Don't
- Never invent a funding account. If the issuer has none, say one must be created first in the dashboard (Support Tools > Funding
  Accounts), and leave `fundingAccount` empty - the offer stays not-ready.

## Quirks
- Funding accounts carry no status in the API; you can't tell an inactive one from the list.
- The UAT engine test (Test tab) can't check cashback yet (the cashback ledger call isn't captured). The mirror test (`test_offer_construct`) can - run it as for any offer.
- Verified live on UAT 2026-10-22 (5% max ₹100 from a funding account).
