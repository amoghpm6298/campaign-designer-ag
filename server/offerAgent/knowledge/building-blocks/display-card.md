# Display card - what the cardholder sees

The card in the cardholder app (PWA). Validator: `server/validators/common.js` display (all warnings, nothing blocks).

```json
"display": { "enabled": true, "bannerTitle": "", "bannerDescription": "", "title": "", "description": "", "displayColor": "#FF5500",
             "ctaText": "Know more", "ctaLink": "https://...", "logoUrl": "", "illustrationUrl": "", "labels": [] }
```
- Home card: bannerTitle, bannerDescription, title (Display Title), description, displayColor (6-digit hex).
- Offer details page: ctaText (button label) + ctaLink (the "offer link" the button opens, a full https URL).
- labels: only existing label names from `list_labels` - never invent one; if none fits leave it empty and say a label can be created in the
  dashboard.
- logoUrl / illustrationUrl are images: they can't be set from chat. They're uploaded with the app's upload control after the draft exists
  (the upload needs the offer id). Never invent an image URL or accept a local file path.

## When it matters
- Optional for a normal earning offer - offer to draft the text from the CVP so the user can just approve.
- For a display-only offer (posting off) the card IS the offer: treat bannerTitle / title / description as required, and ask for the button
  text and offer link.
