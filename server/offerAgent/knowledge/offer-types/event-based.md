<!-- requires: building-blocks/offer-basics, building-blocks/posting, building-blocks/display-card -->
# Event offer (savings accounts and debit cards)

One reward for one thing the customer does that isn't a purchase. Built in this app (2026-12-02). Validator: `casa.js` (eventLane).

## Events
| event.type | programType | e.g. |
|---|---|---|
| SALARY_CREDIT | SAVINGS_ACCOUNT | ₹250 voucher when salary is credited here (minAmount optional, e.g. 25000) |
| FIRST_FUNDING | SAVINGS_ACCOUNT | ₹150 for adding ₹50,000 to a new account within 30 days (minAmount required) |
| MANDATE_SETUP | SAVINGS_ACCOUNT | ₹100 for setting up UPI AutoPay, NACH or a standing instruction |
| FIRST_UPI | SAVINGS_ACCOUNT | a reward for the first UPI payment from the account |
| REACTIVATION | SAVINGS_ACCOUNT | ₹100 for a transaction from a quiet or inoperative account |
| DEBIT_ACTIVATION | DEBIT_CARD | ₹50 for activating the debit card and making a first purchase |

```json
"event": { "type": "SALARY_CREDIT", "minAmount": 25000 }
```

## Rules
- calculation `{ "type": "FLAT", "points": N }` only (points, or rupees for cashback).
- No transaction conditions.
- usageLimits `[{ "period": "LIFETIME", "maxCount": 1 }]`: once per customer.
- posting: SCHEDULED, trigger TRANSACTION (after the event, e.g. daysAfter 30 so a salary or funding has to stay) or
  SUBSCRIPTION_END (at the end of the window).
- Usually an opt-in or given offer with the customer's own window ("within 30 days of getting it").
- Reactivation is free under RBI rules: never word it as a fee or a threat.

## Don't
- Don't approximate an event with a transaction rule (e.g. "first transaction" for "card activation") unless the manager asks
  for that different offer after you've explained the difference.
- Credit card activation, app login and profile completion aren't events here yet: say so.
