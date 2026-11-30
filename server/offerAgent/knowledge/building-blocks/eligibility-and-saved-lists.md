# Transaction eligibility and saved lists

Which transactions earn (or, on a milestone, count towards the total). Validator: `server/validators/common.js` eligibility.

```json
"transactionEligibility": { "processingDate": "TRANSACTION_DATE" | "POSTING_DATE", "groups": [[condition, ...], ...] }
```
Conditions inside a group are ANDed. Prefer one group; several groups (OR) only if the user clearly wants alternatives - say group-OR is unverified.

## Condition forms
- List attributes: MCC, MID, TID, POS (POS Entry Mode), TXN_TYPE (Transaction Type), TXN_CODE (Transaction Code), SOV_IND (Sovereignty
  Indicator), PAYER_VPA, PAYEE_VPA.
  - `{ "attribute": "MCC", "operator": "IN" | "NOT_IN", "list": "<new list name>", "listItems": ["5812", "5814"] }` - a list the app creates
  - `{ "attribute": "MCC", "operator": "IN", "list": "<existing saved list name>" }` - reuse an existing list
  - `{ "attribute": "POS", "operator": "IN", "values": ["01", "05"] }` - inline values (NOT allowed for MCC, MID, TID, Transaction Code)
- Transaction value: `{ "attribute": "TXN_AMOUNT", "operator": "GTE" | "LTE", "value": 500 }`.
- IN = allowed, NOT_IN = denied.

## Saved lists (the dashboard's "List" option, vs "Input")
- MCC, MID, TID and Transaction Code ALWAYS go in a saved list, never inline. Inline values can't be changed once the offer is live; a list
  can be edited any time in Support Tools > Manage Lists (add/remove an MCC or MID without touching the offer). Explain this in one line the
  first time it comes up.
- When the user gives the values, write `{ list, listItems }`. Name it after the offer and attribute - "<offer name> - MCC" (add "excluded" for
  NOT_IN) - with a plain hyphen, unless the user names it. The app creates the list (always editable) right before the offer when
  "Create draft" or a promotion runs, in that environment.
- If an existing list may fit, find it (`search_saved_lists`), show its contents (`get_saved_list_items`) and reuse it with `{ list }` only
  when the user confirms. An existing list may be shared by other offers - changing it changes them all.
- Keep each value as its own array item exactly as given (don't strip leading zeros; no comma-joined strings, no duplicates).

## Business words -> codes (the code library)
Codes come only from the code library (uploaded in the app's Codes tab) or from the user - never from memory.
- A **kind of merchant** ("dining", "travel", "fuel", "food apps") -> `find_mcc_codes`. Show the user the codes in plain words
  ("restaurants, bars, fast food"), what else they cover (`also_matches`) and the caveats, and ask its `questions`
  (e.g. "should bars count as dining?"). Then write them as a new list, or reuse an existing list if it matches.
- A **specific brand** ("10% at Swiggy") -> `find_mids`. Use every MID it returns unless the user wants only part of the brand;
  ask its `ambiguities` (e.g. Swiggy food vs Instamart). Tell the user, once, that the offer only pays on MIDs in the list - a
  new MID for the brand (new acquirer or outlet) won't earn until it's added in Manage Lists. If the brand isn't in the library,
  its MIDs have to come from the bank or acquirer: ask for them, don't substitute an MCC without saying so.
- **Never** put a payment-aggregator master MID (Razorpay, PayU, Paytm...) in an allow list - it would pay every merchant on it;
  the validator blocks it.
- Codes the user gives directly are fine; validation flags any that aren't in the library - check those with the user.
- MCC ranges (e.g. airlines 3000-3350) can be list items, but it's not yet confirmed that dashboard lists accept ranges -
  say so when you use one.
- Transaction codes, POS entry modes: from the user (the library's code tables explain the common POS modes).
