<!-- requires: -->
# Gamified offer - NOT SUPPORTED YET

Dashboard card "Gamified Offers - earned by meeting milestones at multiple levels", e.g. "spend ₹25k -> 200 points, ₹50k -> 500 more,
₹1 lakh -> 1,000 more" as one offer with tiers. Its API hasn't been captured. Validator: `server/validators/lanes/stubs.js` (always fails).

## What to tell the user
- Multi-level (tiered) milestones in one offer aren't supported yet.
- Closest supported option: one **Milestone offer per level** in this conversation. Be clear about the difference: separate milestones each
  pay independently (a customer who reaches ₹50k earns both the ₹25k and the ₹50k rewards), and they don't share progress or show as one
  ladder to the customer. Build that only if the user accepts the difference.

## Don't
- Don't fake tiers with a SLAB calculation - slabs are per transaction amount, not cumulative spend over a period.
