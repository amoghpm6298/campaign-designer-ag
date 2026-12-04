// Banner illustrations for the customer app's offer card and offer page (Nimit, 2026-12-03). Claude cannot make
// images, so this is a separate pass with an image model: OpenAI gpt-image-2 at medium quality, about 5 cents a banner (Nimit's choice; low is about 1 cent) (every gpt-image model bills the same per token; quality sets the cost; OPENAI_IMAGE_MODEL / OPENAI_IMAGE_QUALITY to change) when OPENAI_API_KEY is set, else Google
// Gemini's image model when GEMINI_API_KEY is set. Keys are read only from the environment (.env), never logged.
// The prompt is built from the offer's category and display words only, never customer data, and always asks for an
// illustration with no text, no logos and no real brands (trademarks). Images are saved under
// data/offer-assets/<tenantId>/<offerId>-banner.png (data/ survives deploys) and served by GET /api/offer-assets/….
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const assetsDir = () => process.env.OFFER_ASSETS_DIR || resolve(here, '../data/offer-assets');
const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * A key, read from .env each time (so a changed key works without restarting the server), else from the environment.
 * Never logged or returned.
 */
function keyOf(name: 'OPENAI_API_KEY' | 'GEMINI_API_KEY'): string {
  try {
    const m = new RegExp(`^${name}=(.*)$`, 'm').exec(readFileSync(resolve(here, '../.env'), 'utf8'));
    const v = m?.[1]?.trim().replace(/^["']|["']$/g, '');
    if (v) return v;
  } catch {
    /* no .env file: the environment */
  }
  return process.env[name]?.trim() ?? '';
}

/**
 * Which model draws the banner: OpenAI, then Gemini, then Claude (Nimit, 2026-12-03: "can't any Anthropic model
 * generate images?"). Claude can't make a picture, but it can draw a flat vector illustration as SVG, which needs no
 * extra key; IMAGE_PROVIDER=openai|gemini|claude forces one.
 */
export const imageProvider = (): 'openai' | 'gemini' | 'claude' => {
  const forced = process.env.IMAGE_PROVIDER?.trim();
  if (forced === 'openai' || forced === 'gemini' || forced === 'claude') return forced;
  return keyOf('OPENAI_API_KEY') ? 'openai' : keyOf('GEMINI_API_KEY') ? 'gemini' : 'claude';
};

/** The illustration brief: a scene for the offer's category, in the bank's colour, never text or brands. */
export function bannerPrompt(d: { label: string; title: string; description?: string; color: string }): string {
  return [
    `A wide, warm, modern illustration for a bank's in-app offer banner. Theme: ${d.label.toLowerCase()} — ${d.title}.`,
    d.description ? `Context: ${d.description}` : '',
    `Flat, friendly editorial style with soft depth, a clean composition with space on the left, a palette built around ${d.color}.`,
    'Absolutely no text, letters, numbers, logos, brand names, trademarks, currency symbols or recognisable real products. No people\'s faces in close-up.',
  ]
    .filter(Boolean)
    .join(' ');
}

async function openaiImage(prompt: string, size = '1536x1024'): Promise<Buffer> {
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${keyOf('OPENAI_API_KEY')}` },
    body: JSON.stringify({ model: process.env.OPENAI_IMAGE_MODEL?.trim() || 'gpt-image-2', prompt, size, quality: process.env.OPENAI_IMAGE_QUALITY?.trim() || 'medium', n: 1 }),
    signal: AbortSignal.timeout(120_000),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: { b64_json?: string }[]; error?: { message?: string } };
  if (!res.ok || !json.data?.[0]?.b64_json) throw new Error(`OpenAI image: ${res.status} ${json.error?.message ?? 'no image returned'}`.slice(0, 200));
  return Buffer.from(json.data[0].b64_json, 'base64');
}

async function geminiImage(prompt: string): Promise<Buffer> {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': keyOf('GEMINI_API_KEY') },
    body: JSON.stringify({ contents: [{ parts: [{ text: `${prompt} Landscape, 3:2.` }] }] }),
    signal: AbortSignal.timeout(120_000),
  });
  const json = (await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: { inlineData?: { data?: string } }[] } }[]; error?: { message?: string } };
  const b64 = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
  if (!res.ok || !b64) throw new Error(`Gemini image: ${res.status} ${json.error?.message ?? 'no image returned'}`.slice(0, 200));
  return Buffer.from(b64, 'base64');
}

/** Claude draws the banner as an SVG: flat shapes, no text. Checked for anything that could run in a browser. */
async function claudeSvg(prompt: string): Promise<Buffer> {
  const { callClaude } = await import('./anthropic');
  const r = await callClaude({
    system:
      'You are an illustrator who draws in SVG. Reply with one complete <svg> element and nothing else: viewBox="0 0 600 400", flat vector shapes, soft gradients allowed, a full-bleed background. Never use <text>, <script>, <foreignObject>, <image>, external references, event attributes or links.',
    messages: [{ role: 'user', content: prompt }],
    maxTokens: 8000,
    timeoutMs: 120_000,
  });
  const svg = (/<svg[\s\S]*<\/svg>/i.exec(r.text) ?? [''])[0];
  if (!svg) throw new Error('Claude did not return an SVG drawing.');
  if (/<script|<foreignObject|<image|<text|\son[a-z]+\s*=|xlink:href\s*=\s*["'](?!#)|href\s*=\s*["'](?!#)/i.test(svg)) throw new Error('The drawing had something unsafe in it, so it was not saved.');
  return Buffer.from(svg, 'utf8');
}

/** Makes and saves a banner; returns its app path ("/api/offer-assets/TEN-YES/emi_fee_waiver-banner.png"). */
export async function makeBanner(tenantId: string, offerId: string, prompt: string, draft = false): Promise<string> {
  if (!SAFE.test(tenantId) || !SAFE.test(offerId)) throw new Error('Not a valid id.');
  // A draft (from the Edit display window) gets its own file, so the live banner is untouched until Save.
  const stem = draft ? `${offerId}-banner-${Date.now().toString(36)}` : `${offerId}-banner`;
  const provider = imageProvider();
  const data = provider === 'openai' ? await openaiImage(prompt) : provider === 'gemini' ? await geminiImage(prompt) : await claudeSvg(prompt);
  const ext = provider === 'claude' ? 'svg' : 'png';
  const dir = join(assetsDir(), tenantId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${stem}.${ext}`);
  if (ext === 'png') {
    // Keep the original, serve a copy sized for the app preview (shrinkBanner).
    if (!draft) writeFileSync(join(dir, `${offerId}-banner-full.png`), data);
    writeFileSync(`${file}.tmp`, await shrinkBanner(data));
  } else writeFileSync(`${file}.tmp`, data);
  renameSync(`${file}.tmp`, file);
  // A version in the path, so a regenerated image is not served from the browser's cache.
  return `/api/offer-assets/${tenantId}/${stem}.${ext}?v=${Date.now().toString(36)}`;
}

/** The logo brief (Nimit, 2026-12-03): a simple square mark for the offer's tile, in the bank's colour, never text. */
export function logoPrompt(d: { label: string; title: string; color: string }): string {
  return [
    `A simple, bold app-icon style mark for a bank's in-app offer tile. Theme: ${d.label.toLowerCase()}, ${d.title}.`,
    `One clear symbol centred on a plain light background, flat vector style, a palette built around ${d.color}, readable at 48 pixels.`,
    'Absolutely no text, letters, numbers, logos, brand names, trademarks or currency symbols.',
  ].join(' ');
}

/** Makes and saves an offer's logo (a square mark, served at 256 px); returns its app path. OpenAI or Gemini only. */
export async function makeLogo(tenantId: string, offerId: string, prompt: string, draft = false): Promise<string> {
  if (!SAFE.test(tenantId) || !SAFE.test(offerId)) throw new Error('Not a valid id.');
  const stem = draft ? `${offerId}-logo-${Date.now().toString(36)}` : `${offerId}-logo`;
  const provider = imageProvider();
  if (provider === 'claude') throw new Error('No image model is set up (OpenAI or Gemini), so a logo cannot be drawn.');
  const data = provider === 'openai' ? await openaiImage(prompt, '1024x1024') : await geminiImage(prompt);
  const dir = join(assetsDir(), tenantId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${stem}.png`);
  if (!draft) writeFileSync(join(dir, `${offerId}-logo-full.png`), data);
  writeFileSync(`${file}.tmp`, await shrinkBanner(data, 256));
  renameSync(`${file}.tmp`, file);
  return `/api/offer-assets/${tenantId}/${stem}.png?v=${Date.now().toString(36)}`;
}

/**
 * An image a person uploaded for an offer's banner or logo (Nimit, 2026-12-04: the Edit display window). Read as an
 * image and re-encoded as a PNG at the size it is shown, so nothing but pixels is ever saved or served. Saved under
 * its own name; the offer points at it only when the window is saved.
 */
export async function saveUpload(tenantId: string, offerId: string, which: 'banner' | 'logo', data: Buffer): Promise<string> {
  if (!SAFE.test(tenantId) || !SAFE.test(offerId)) throw new Error('Not a valid id.');
  if (data.length > 8_000_000) throw new Error('That image is too large. Use one under 8 MB.');
  let png: Buffer;
  try {
    const sharp = (await import('sharp')).default;
    const img = sharp(data, { limitInputPixels: 60_000_000 }).rotate();
    png = await (which === 'logo' ? img.resize({ width: 256, height: 256, fit: 'cover' }) : img.resize({ width: 720, withoutEnlargement: true, kernel: 'lanczos3' })).png({ compressionLevel: 9 }).toBuffer();
  } catch {
    throw new Error('That file could not be read as an image. Use a PNG, JPG or WebP.');
  }
  const dir = join(assetsDir(), tenantId);
  mkdirSync(dir, { recursive: true });
  const stem = `${offerId}-${which}-up${Date.now().toString(36)}`;
  writeFileSync(join(dir, `${stem}.png`), png);
  return `/api/offer-assets/${tenantId}/${stem}.png`;
}

/**
 * A banner sized for where it is shown (Nimit, 2026-12-03: "why does the image feel pixelated when I zoom out?").
 * The model returns 1536 x 1024; the app shows it at 220-310 px, and a browser shrinking an image 7-10x skips pixels,
 * so thin lines break up. Resized once here with proper smoothing (Lanczos) to 720 px wide, about 2x the largest slot.
 */
export async function shrinkBanner(png: Buffer, width = 720): Promise<Buffer> {
  try {
    const sharp = (await import('sharp')).default;
    return await sharp(png).resize({ width, withoutEnlargement: true, kernel: 'lanczos3' }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  } catch {
    return png; // no resizer: the original still works, just heavier
  }
}

/** The file behind an asset path, or null (only plain names inside the assets folder are ever served). */
export function assetFile(tenantId: string, name: string): Buffer | null {
  if (!SAFE.test(tenantId) || !/^[A-Za-z0-9_-]{1,80}\.(png|svg)$/.test(name)) return null;
  const f = join(assetsDir(), tenantId, name);
  return existsSync(f) ? readFileSync(f) : null;
}
