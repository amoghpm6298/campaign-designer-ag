<!-- requires: -->
# EMI conversion offer - NOT SUPPORTED YET

Dashboard card "EMI Conversion - earned by converting spends to EMI" (data source "EMI Creation"). It triggers on the EMI-creation event,
not on a card transaction. Its API hasn't been captured. Validator: `server/validators/lanes/stubs.js` (always fails).

## What to tell the user
- EMI conversion offers aren't supported by this app yet; the offer has to be set up in the dashboard for now.
- Ask whether they want anything else from the CVP built meanwhile.

## Don't
- Don't approximate it with a Transaction offer on "Transaction Value >= ₹X": that pays on every large purchase, converted to EMI or not.
- Don't guess an EMI transaction code to filter on. EMI conversion isn't reliably visible as a transaction code, and a wrong code either
  pays nobody or pays everybody.
