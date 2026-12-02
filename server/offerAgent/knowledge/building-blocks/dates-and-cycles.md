# Dates and cycles

- Format: "YYYY-MM-DDTHH:mm", IST. "From 1 Dec to 31 Mar" -> startAt "2026-12-01T00:00", endAt "2027-03-31T23:59".
- Resolve relative dates ("from next Monday for 3 months") from today's date and state the exact dates back to the user.
- The start can't be in the past - the dashboard rejects submitting a draft whose start has passed. A draft's dates can be changed later with
  the app's "Change dates" button (it re-saves only the dates).

## When each customer's window starts (startsOn)
- FIXED (default): every customer earns between startAt and endAt.
- OPT_IN: each customer earns for windowDays from the day they opt in. GIVEN: from the day a flow or campaign gives them the offer.
- With OPT_IN / GIVEN, startAt to endAt is when customers can join. Joining closes windowDays before endAt, so everyone gets the
  full window. The offer must run longer than windowDays.
- Benefits (CVP) are always FIXED.

## Cycle-aligned dates (milestone offers)
The dashboard rejects milestone offers whose dates don't line up with the cycles ("Benefit start/end must be aligned with subscription cycle").
- QUARTER = calendar quarters: start at 00:00 on 1 Jan / 1 Apr / 1 Jul / 1 Oct; set endAt to 00:00 right after the last cycle (end exclusive).
  2 quarters from 1 Jan 2027 -> startAt "2027-01-01T00:00", endAt "2027-07-01T00:00". (Verified live.)
- CALENDAR_MONTH / CALENDAR_YEAR: the same rule on month / year boundaries (assumed, unverified).
- Other periods (BILLING_MONTH, ANNIVERSARY_YEAR, WEEK, DAY, ACCOUNT_CREATION_DATE) are per-account or rolling; their rule isn't captured.
- The validator computes the required endAt and says it in its error - use that.
