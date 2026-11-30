# Calculation types (dashboard "Offer Calculation")

Points are in the reward currency (rupees for cashback). Validator: `server/calculation.js` validateCalculation.

| Spec | Meaning |
|---|---|
| `{ "type": "FLAT_MULTIPLIER", "points": 5, "perAmount": 100 }` | 5 points per ₹100 spent (every full ₹100) |
| `{ "type": "FLAT", "points": 100 }` | fixed points per eligible transaction (a milestone always uses this) |
| `{ "type": "PERCENTAGE", "percent": 2 }` | percent of the amount, as points (2% of ₹1,500 = 30 points) |
| `{ "type": "HIGHER_OF_PCT_OR_X", "percent": 2, "minPoints": 10 }` | "Percentage with Min": at least minPoints |
| `{ "type": "LOWER_OF_PCT_OR_X", "percent": 5, "maxPoints": 100 }` | "Percentage with Max": at most maxPoints per transaction |
| `{ "type": "PERCENT_WITH_MIN_MAX", "percent": 2, "minPoints": 10, "maxPoints": 500 }` | both |
| `{ "type": "SLAB", "slabType": "FLAT" \| "PERCENTAGE" \| "HIGHER_OF_PCT_OR_X" \| "LOWER_OF_PCT_OR_X" \| "PERCENT_WITH_MIN_MAX", "slabs": [...] }` | outcome depends on the transaction-amount band |
| `{ "type": "OUTCOME_MULTIPLIER", "multiplier": 2 }` | accelerated outcome only |

Slabs: `[{ "from": 0, "to": 4999, "points": 10 }]` for FLAT, `[{ "from", "to", "percent", "minPoints"?, "maxPoints"? }]` otherwise.

## Choosing from business language
- "N points per ₹X" -> FLAT_MULTIPLIER. "N points per transaction" -> FLAT. "N% back as points" -> PERCENTAGE (add min/max only if the user
  states a floor or a per-transaction ceiling). Different rewards for different spend bands -> SLAB.
- A per-transaction max (maxPoints in the calculation) is different from a usage limit (a cap per day/month/...). "max 500 points" alone is
  ambiguous - ask which one.
- Slabs: bands must not overlap and every band needs an upper `to` (ask for the top band's ceiling); spends outside every band earn nothing -
  confirm that's intended.
- Probabilistic Distribution isn't supported - say so if asked.

## Quirks
- Rounding at band edges and fractional points hasn't been verified live - mention it if the user relies on exact edge behaviour.
