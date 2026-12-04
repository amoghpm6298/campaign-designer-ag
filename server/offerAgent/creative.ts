// The customer-facing content of an offer or benefit (Nimit, 2026-12-03: "I doubt the offer creation agent creates
// user-facing content or the image content"). It doesn't: it sets up the offer's mechanics. This pass writes the
// display block the end-user app shows (home card and offer page) from the offer itself, with Claude, and then asks the
// image model for a banner (server/offerImages.ts). Run after the agent saves a draft, from "Write the display" on the
// offer page, and once for the existing menu (scripts/offer-content.ts). It never changes the offer's mechanics.
import { callClaude, extractJson } from '../anthropic';
import { incentivesFor, setIncentiveDisplay, type Incentive } from '../incentives';
import { resolveTenant } from '../tenants';
import { logosFor } from '../logos';
import { offerSetup } from '../../src/data/offerSetup';
import { bannerPrompt, logoPrompt, makeBanner, makeLogo } from '../offerImages';

export interface DisplayBlock {
  bannerTitle: string;
  bannerDescription: string;
  label: string;
  title: string;
  description: string;
  about: string[];
  ctaText: string;
  displayColor: string;
  illustrationUrl?: string;
}

/** What a person may set from the Edit display window, and how long each can be. */
const EDITABLE: Record<string, number> = { bannerTitle: 60, bannerDescription: 160, label: 30, title: 100, description: 240, ctaText: 30, ctaLink: 300 };

/**
 * Saves the display a person edited by hand (Nimit, 2026-12-04: "full ops control"). Only display fields, each checked;
 * images only from this offer's own asset folder, or removed. Never touches the offer's mechanics or status.
 */
export function saveDisplayEdit(tenantId: string, id: string, input: Record<string, unknown>): { ok: boolean; error?: string } {
  const tenant = resolveTenant(tenantId);
  if (!tenant) return { ok: false, error: 'Unknown bank.' };
  const patch: Record<string, unknown> = {};
  for (const [k, max] of Object.entries(EDITABLE)) {
    if (!(k in input)) continue;
    const v = String(input[k] ?? '').trim();
    if (v.length > max) return { ok: false, error: `${k === 'ctaLink' ? 'The button link' : 'A field'} is too long (at most ${max} characters).` };
    if (k === 'ctaLink' && v && !/^(https?:\/\/|\/)/i.test(v)) return { ok: false, error: 'The button link must start with https:// or /.' };
    patch[k] = v;
  }
  if ('about' in input) {
    const about = (Array.isArray(input.about) ? input.about : []).map((x) => String(x ?? '').trim()).filter(Boolean);
    if (about.length > 5 || about.some((a) => a.length > 120)) return { ok: false, error: 'About the offer takes up to 5 short lines.' };
    patch.about = about;
  }
  if ('displayColor' in input) {
    const c = String(input.displayColor ?? '').trim();
    if (c && !/^#[0-9a-f]{6}$/i.test(c)) return { ok: false, error: 'The colour must be a hex code like #1D4ED8.' };
    patch.displayColor = c;
  }
  const own = `/api/offer-assets/${tenantId}/${id}-`;
  for (const k of ['illustrationUrl', 'logoUrl']) {
    if (!(k in input)) continue;
    const v = String(input[k] ?? '').trim();
    if (v && !v.startsWith(own)) return { ok: false, error: 'That image does not belong to this offer.' };
    patch[k] = v;
  }
  return setIncentiveDisplay(tenant, id, patch);
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['bannerTitle', 'bannerDescription', 'label', 'title', 'description', 'about', 'ctaText', 'displayColor'],
  properties: {
    bannerTitle: { type: 'string', description: 'At most 40 characters. The headline on the offer page banner.' },
    bannerDescription: { type: 'string', description: 'At most 90 characters. One line under the banner title.' },
    label: { type: 'string', description: 'One to three words, the category or the card it is for, e.g. "DINING", "EMI", "DEBIT CARD". Never a real merchant brand unless the offer is only for that merchant.' },
    title: { type: 'string', description: 'At most 70 characters. The home card title: what the customer gets and what they do, e.g. "Get 5% back on dining, up to ₹200 a month".' },
    description: { type: 'string', description: 'At most 140 characters. One sentence on the offer page.' },
    about: { type: 'array', items: { type: 'string' }, description: 'Exactly 3 short bullets for "About the offer": the reward, how to earn it, and one useful detail (cap, dates or where it works). At most 80 characters each.' },
    ctaText: { type: 'string', description: 'At most 18 characters, e.g. "Know more", "Track progress", "Convert to EMI", "Opt in".' },
    displayColor: { type: 'string', description: 'A hex colour that suits the category, e.g. "#B45309" for dining.' },
  },
} as const;

const SYSTEM = `You write the customer-facing content of a bank's offer or card benefit, for the bank's own app: the home-page card and the offer page.
Use only the facts given about the offer. Never invent a number, a date, a merchant, a partner or a condition. Amounts in ₹ with Indian digit grouping.
Plain, warm, short. Lead with what the customer gets. No exclamation marks, no emoji, no "unlock" hype, no em-dash compound sentences.
If the offer needs the customer to opt in, the button says so.`;

/** The offer's facts, in words, for the writer (the same translation the Setup page shows). */
function factsOf(i: Incentive, bankName: string, cards: string[]): string {
  const setup = offerSetup(i, { bankName, cards, costText: '' });
  const lines: string[] = [`Name: ${i.label}`, `Kind: ${i.kind === 'cvp' ? 'a standing card benefit' : 'an offer'}`, `Customer line already approved: ${i.offerLine}`, `What the customer gets: ${i.mechanic}`, `Terms: ${i.terms}`];
  for (const step of setup.steps.filter((s) => s.key === 'basics' || s.key === 'setup'))
    for (const g of step.groups)
      for (const r of g.rows) {
        const v = r.value;
        const text = v.kind === 'text' ? v.text : v.kind === 'chips' ? v.chips.join(', ') : v.kind === 'rule' ? `${v.subject} ${v.verb} ${v.chips.join(', ')}${v.tag ? ` (${v.tag})` : ''}` : v.kind === 'slabs' ? v.rows.map((x) => `${x.range}: ${x.reward}`).join('; ') : '';
        if (text) lines.push(`${g.title ? `${g.title} · ` : ''}${r.label}: ${text}`);
      }
  return lines.join('\n');
}

/** Writes (or rewrites) an offer's display block, and its banner when an image model is set up. */
export async function writeDisplay(tenantId: string, id: string, opts: { image?: boolean; content?: boolean; logo?: boolean; draft?: boolean } = { content: true }): Promise<{ ok: boolean; error?: string; display?: DisplayBlock; imageError?: string }> {
  // Three separate jobs, each on its own button (Nimit, 2026-12-03): the copy, the banner and the logo. Nothing is
  // written when an offer is saved; each runs only when asked, and changes only its own part of the display.
  const tenant = resolveTenant(tenantId);
  if (!tenant) return { ok: false, error: 'Unknown bank.' };
  const i = incentivesFor(tenant).find((x) => x.id === id);
  if (!i) return { ok: false, error: 'No such offer.' };
  const logos = logosFor(tenant);
  const sc = i.scope as { logos?: string[] } | undefined;
  const cards = sc?.logos?.length ? sc.logos.map((l) => logos.find((x) => x.logo_id === l)?.name ?? l) : ['All'];
  const before = ((i.spec as { display?: DisplayBlock } | undefined)?.display ?? null) as DisplayBlock | null;
  const patch: Partial<DisplayBlock> = {};
  if (opts.content) {
    const r = await callClaude({
      system: SYSTEM,
      messages: [{ role: 'user', content: `Write the display content for this offer.\n\n${factsOf(i, tenant.displayName, cards)}` }],
      maxTokens: 2000,
      timeoutMs: 90_000,
      // A short structured writing job: the cheap model (Nimit, 2026-12-03: "use a cheap model").
      model: process.env.OFFER_CONTENT_MODEL?.trim() || 'claude-haiku-5-5',
      outputConfig: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA as unknown as Record<string, unknown> } },
    });
    const parsed = extractJson<DisplayBlock>(r.text, r.stopReason);
    if (!parsed.ok) return { ok: false, error: `The display could not be written: ${parsed.error}` };
    Object.assign(patch, { ...parsed.value, about: parsed.value.about.slice(0, 3) });
    delete (patch as { illustrationUrl?: string }).illustrationUrl;
    delete (patch as { logoUrl?: string }).logoUrl;
  }
  // The images draw on the copy when it is written, else on the offer's own name and line.
  const brief = { label: patch.label ?? before?.label ?? (i.trigger?.category || i.label), title: patch.title ?? before?.title ?? i.offerLine ?? i.label, description: patch.description ?? before?.description ?? i.mechanic, color: patch.displayColor ?? before?.displayColor ?? '#1D4ED8' };
  let imageError: string | undefined;
  if (opts.image) {
    try {
      patch.illustrationUrl = await makeBanner(tenantId, id, bannerPrompt(brief), opts.draft);
    } catch (e) {
      imageError = (e as Error).message;
    }
  }
  if (opts.logo) {
    try {
      (patch as { logoUrl?: string }).logoUrl = await makeLogo(tenantId, id, logoPrompt(brief), opts.draft);
    } catch (e) {
      imageError = (e as Error).message;
    }
  }
  if (!Object.keys(patch).length) return { ok: false, error: imageError ?? 'Nothing was written.' };
  // A draft for the Edit display window: returned, not saved. The person edits it and saves the lot.
  if (opts.draft) return { ok: true, display: patch as DisplayBlock, ...(imageError ? { imageError } : {}) };
  const saved = setIncentiveDisplay(tenant, id, patch as unknown as Record<string, unknown>);
  if (!saved.ok) return { ok: false, error: saved.error };
  return { ok: true, display: { ...(before ?? {}), ...patch } as DisplayBlock, ...(imageError ? { imageError } : {}) };
}
