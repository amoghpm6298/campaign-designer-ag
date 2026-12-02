# Offer basics - name, dates, scope

Fields every offer has (validator: `server/validators/common.js` basics).

- `name`, `description`: shown in the dashboard's offer list. Propose a clear name ("AU Anantha Dining 5X") and a one-line description.
- `startAt`, `endAt`: "YYYY-MM-DDTHH:mm" in IST - see building-blocks/dates-and-cycles.
- `eligibilityLevel`: "ACCOUNT" (checked per card account - default) or "CUSTOMER" (activity summed across the customer's accounts;
  not verified end-to-end yet - use only if asked).
- `issuer`: the issuer's exact name. `programType`: "CREDIT_CARD", "DEBIT_CARD" or "SAVINGS_ACCOUNT" (one type per offer). `programs`: exact program names.
- `skipCapping`: `{ programLevel, transactionLevel, mcc, mid, currencyLevel }` booleans - whether this offer bypasses existing reward caps at
  that level. Default all false; change only if the user asks.
- `blockers`: what the offer is waiting for from someone, e.g. `["Decathlon MIDs from the bank"]`, `["a funding account for AU Bank"]`,
  `["base offer 'AU Tejas 1X' to go live"]`. Each one keeps the offer not-ready (Create draft locked) - use it whenever the offer
  would otherwise validate but isn't what was asked yet (e.g. a brand offer with no MIDs would pay on every transaction). Clear it
  (`"blockers": []`) once resolved.
- `allowReversal`: true by default (the outcome is reversed when the transaction is refunded/reversed).

## Names, not ids
Issuer, programs, currency, funding account, base offer, saved lists and labels are stored **by exact name** - ids differ between UAT and
prod, and promotion re-resolves names in the target environment. Confirm each name with its lookup tool before writing it. A lookup
result stays valid for the whole conversation: don't repeat a lookup with the same input unless the user says something changed.

## Lookups default to the offer
`list_programs`, `list_reward_currencies`, `list_funding_accounts`, `list_base_offers`, `search_saved_lists`, `get_saved_list_items` and
`list_labels` use the active offer's issuer (and programs / endAt) when you leave those out. When a tenant is selected in the header,
that is the issuer - no need to search for it.
