<!-- requires: -->
# Display Only offer (the dashboard's separate type) - NOT SUPPORTED YET

Dashboard card "Display Only - Presented for visibility purpose only" (seen 2026-11-10). Its API calls haven't been captured,
so this app can't create it. Validator: `server/validators/lanes/stubs.js` (always fails - Create draft stays locked).

## What to tell the user
- This exact offer type isn't supported yet.
- The same customer-facing result is available today: a **Transaction offer with posting turned off** (`posting.enabled: false`) -
  it shows the card in the cardholder app and computes the outcome without posting it. Verified live on UAT.
- Offer to build that instead. If the user agrees, call start_offer again with offerType TRANSACTION (changeActiveOffer: true).

## To support it later
Capture the wizard's create/edit calls for this card, add a builder path and a real lane module, then rewrite this playbook.
