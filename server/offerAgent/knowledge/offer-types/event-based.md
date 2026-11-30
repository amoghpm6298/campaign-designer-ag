<!-- requires: -->
# Event based offer - NOT SUPPORTED YET

Dashboard card "Event Based Offer - earned on completing non-transactional events" (data source "Event Data"), e.g. app login, profile
completion, card activation, autopay setup. Not captured. Validator: `server/validators/lanes/stubs.js` (always fails).

## What to tell the user
- Offers on non-transactional events aren't supported yet; they need to be set up in the dashboard for now.
- Card Activation is shown as "Coming soon" in the dashboard itself.

## Don't
- Don't approximate an event with a transaction rule (e.g. "first transaction" for "card activation") unless the user explicitly asks
  for that different offer after you've explained the difference.
