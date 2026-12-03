// The bank's link registry: every destination a message may send a customer
// to, entered by the bank's admin. The agent may read the URLs (to understand
// where a link goes), but a message only ever carries a link's reference; the
// engine swaps it for the real URL when the message is sent (resolveLink), so
// a wrong or invented URL can never go out, and fixing a URL here fixes every
// campaign.
//
//   <CAMPAIGN_DIR>/../links/<tenantId>.json
//
// Short URLs come from the bank's own DLT-whitelisted shortener: the admin
// enters them; we never make them up.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { campaignDir } from './campaignFiles';
import { assembleSms } from '../src/designer/v2/smsText';
import { incentivesFor } from './incentives';
import { resolveTenant } from './tenants';
import { catalogueKey } from './logos';
import { bankHasLine } from './productLines';

export type LinkChannel = 'SMS' | 'WHATSAPP' | 'EMAIL' | 'RCS' | 'PUSH';

export interface BankLink {
  /** Stable internal reference, chosen once, never changes. */
  ref: string;
  label: string;
  /** What the page does, in words: what the agent reasons with. */
  purpose: string;
  url: string;
  /** From the bank's whitelisted shortener. Needed for SMS. */
  shortUrl?: string;
  channels: LinkChannel[];
  status: 'active' | 'retired';
  /** Seeded example data, not the bank's real links. */
  mock?: boolean;
  updatedAt: string;
  updatedBy?: string;
}

const REF = /^[a-z][a-z0-9_]{1,40}$/;
const ALL: LinkChannel[] = ['SMS', 'WHATSAPP', 'EMAIL', 'RCS', 'PUSH'];

export function linksDir(): string {
  return process.env.LINKS_DIR ? resolve(process.env.LINKS_DIR) : resolve(dirname(campaignDir()), 'links');
}

const fileFor = (tenantId: string, dir: string) => {
  if (!/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid tenant id.');
  return join(dir, `${tenantId}.json`);
};

/** Example links so the agent has real references from day one. Marked mock. */
function seedFor(tenantId: string): BankLink[] {
  const at = '2026-11-13T00:00:00.000Z';
  const bank = tenantId === 'TEN-YES' ? { web: 'https://www.yesbank.in/cards', short: 'https://yesb.in' } : { web: 'https://www.indusind.com/in/en/personal/cards', short: 'https://indus.in' };
  const mk = (ref: string, label: string, purpose: string, path: string, code: string | null): BankLink => ({
    ref,
    label,
    purpose,
    url: `${bank.web}/${path}`,
    ...(code ? { shortUrl: `${bank.short}/${code}` } : {}),
    channels: ['SMS', 'WHATSAPP', 'EMAIL'],
    status: 'active',
    mock: true,
    updatedAt: at,
  });
  return [
    mk('activate_card', 'Activate your card', 'Opens card activation in the app (deep link), with the web page as fallback. The customer activates in under a minute.', 'activate', 'Ac7k2'),
    mk('set_pin', 'Set your card PIN', 'Opens PIN setting in the app. Needed before ATM or in-store PIN use.', 'set-pin', 'Pn4q8'),
    mk('virtual_card', 'Use your virtual card', 'Shows the virtual card details in the app and how to add it to UPI apps or pay online.', 'virtual-card', 'Vc2m9'),
    mk('card_benefits', 'Your card benefits', 'The page listing this card’s benefits: rewards, lounge access, fee waivers, EMI options.', 'benefits', 'Bn5t3'),
    mk('emi_convert', 'Convert a purchase to EMI', 'Lets the customer pick a recent purchase and convert it to EMI in the app.', 'emi', 'Em8r1'),
    mk('rewards', 'Your reward points', 'Shows the customer’s reward points balance and how to redeem them.', 'rewards', 'Rw3h6'),
    mk('help_activation', 'Help with activation', 'Help-centre article: activation steps and what to do if activation fails. No short link yet.', 'help/activation', null),
  ];
}

/** The product pages the starting product list links to (server/products.ts). Marked mock. */
function productLinkSeeds(tenantId: string): BankLink[] {
  const at = '2026-11-23T00:00:00.000Z';
  const bank = tenantId === 'TEN-YES' ? { web: 'https://www.yesbank.in/cards', short: 'https://yesb.in' } : { web: 'https://www.indusind.com/in/en/personal/cards', short: 'https://indus.in' };
  const mk = (ref: string, label: string, purpose: string, path: string, code: string): BankLink => ({
    ref,
    label,
    purpose,
    url: `${bank.web}/${path}`,
    shortUrl: `${bank.short}/${code}`,
    channels: ['SMS', 'WHATSAPP', 'EMAIL'],
    status: 'active',
    mock: true,
    updatedAt: at,
  });
  return [
    mk('apply_upgrade', 'Upgrade your card', 'Opens the card upgrade application, pre-filled for the customer.', 'upgrade', 'Up3k1'),
    mk('apply_addon', 'Get an add-on card', 'Opens the add-on card application for a family member.', 'add-on', 'Ad5n2'),
    mk('apply_loan_on_card', 'Loan on your card', 'Shows the pre-approved loan on the card and lets the customer take it in the app.', 'loan-on-card', 'Lc7q4'),
    mk('apply_balance_transfer', 'Transfer a balance', 'Lets the customer move another card’s balance to this card at a lower rate.', 'balance-transfer', 'Bt2w8'),
    mk('buy_card_protection', 'Card protection plan', 'Explains the card protection plan and lets the customer buy it in the app.', 'protection', 'Cp9e3'),
    mk('apply_travel_card', 'Apply for the travel card', 'Opens the travel credit card application.', 'travel-card', 'Tr4m6'),
  ];
}

/**
 * The savings account and debit card pages (Nimit, 2026-12-02: stage 4 of the bank-wide work), for a bank with savings
 * accounts: where messages send account holders to act. Examples, like the card pages; the bank swaps in its own.
 */
function savingsLinkSeeds(tenantId: string): BankLink[] {
  const t = resolveTenant(tenantId);
  if (!t || !bankHasLine(catalogueKey(t), 'savings')) return [];
  const at = '2026-12-02T00:00:00.000Z';
  const bank = tenantId === 'TEN-YES' ? { web: 'https://www.yesbank.in/accounts', short: 'https://yesb.in' } : { web: 'https://www.indusind.com/in/en/personal/accounts', short: 'https://indus.in' };
  const mk = (ref: string, label: string, purpose: string, path: string, code: string): BankLink => ({
    ref,
    label,
    purpose,
    url: `${bank.web}/${path}`,
    shortUrl: `${bank.short}/${code}`,
    channels: ['SMS', 'WHATSAPP', 'EMAIL'],
    status: 'active',
    mock: true,
    updatedAt: at,
  });
  return [
    mk('add_money', 'Add money to your account', 'Opens add money in the app: UPI from another bank, or the account details for a transfer.', 'add-money', 'Am4f2'),
    mk('set_up_autopay', 'Set up autopay', 'Lists the customer\'s bills and subscriptions and sets up UPI AutoPay or a standing instruction from this account.', 'autopay', 'Ap6t1'),
    mk('activate_debit_card', 'Activate your debit card', 'Opens debit card activation in the app: set the PIN and turn on shop and online use.', 'debit-card/activate', 'Dc3v8'),
    mk('debit_card_controls', 'Debit card controls', 'Turns online, contactless and international use on or off, and sets limits, in the app.', 'debit-card/controls', 'Dk5r2'),
    mk('update_kyc', 'Update your KYC', 'Updates KYC by video call or at any branch. Keeps the account fully usable.', 'kyc', 'Ky7p4'),
    mk('open_fd', 'Open or renew an FD', 'Opens a fixed deposit from the savings balance in the app, or renews one that is maturing.', 'fixed-deposit', 'Fd2k9'),
    mk('open_rd', 'Start a recurring deposit', 'Starts a recurring deposit with a monthly amount taken from the account.', 'recurring-deposit', 'Rd8m3'),
    mk('turn_on_sweep', 'Turn on auto-sweep', 'Moves balance above a chosen amount into an FD automatically, and back when needed.', 'sweep', 'Sw1q7'),
    mk('upgrade_account', 'Upgrade your account', 'Upgrades the savings account to a higher tier in the app, with its benefits and minimum balance shown first.', 'upgrade', 'Ua9h5'),
    mk('upgrade_debit_card', 'Upgrade your debit card', 'Shows the premium debit card, its benefits and fee, and upgrades the card in the app.', 'debit-card/upgrade', 'Du6c2'),
    mk('debit_card_emi', 'EMI on your debit card', 'Shows the pre-approved EMI limit and converts a recent debit card purchase into monthly payments.', 'debit-card/emi', 'De3n7'),
    mk('apply_first_credit_card', 'Get your first credit card', 'Opens the pre-approved credit card application, filled in from the account.', 'credit-card/apply', 'Cc8f4'),
    mk('debit_card_protection', 'Debit card protection plan', 'Explains the debit card protection plan and lets the customer buy it in the app.', 'debit-card/protection', 'Dp2s9'),
    mk('change_salary_account', 'Make this your salary account', 'Gives the account details and a ready letter to share with the employer, so salary is credited here.', 'salary-account', 'Sa4x6'),
  ];
}

export function listLinks(tenantId: string, dir = linksDir()): BankLink[] {
  const p = fileFor(tenantId, dir);
  let links: BankLink[];
  if (!existsSync(p)) links = seedFor(tenantId);
  else {
    try {
      links = JSON.parse(readFileSync(p, 'utf8')) as BankLink[];
    } catch {
      links = seedFor(tenantId);
    }
  }
  // The product pages are there for every bank, unless the bank already has a link with that reference.
  const have = new Set(links.map((l) => l.ref));
  return [...links, ...[...productLinkSeeds(tenantId), ...savingsLinkSeeds(tenantId)].filter((l) => !have.has(l.ref))];
}

function write(tenantId: string, links: BankLink[], dir: string): void {
  const p = fileFor(tenantId, dir);
  mkdirSync(dir, { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(links, null, 1));
  renameSync(tmp, p);
}

const isUrl = (s: unknown) => typeof s === 'string' && /^https:\/\/[^\s/]+\.[^\s]+$/i.test(s.trim());

/** Adds or changes a link. A ref, once created, never changes. */
export function saveLink(tenantId: string, input: Partial<BankLink>, by = 'admin', dir = linksDir()): { ok: boolean; error?: string; link?: BankLink } {
  const ref = String(input.ref ?? '').trim();
  if (!REF.test(ref)) return { ok: false, error: 'A reference is lower-case letters, digits and underscores, starting with a letter (e.g. activate_card).' };
  if (!String(input.label ?? '').trim()) return { ok: false, error: 'Give the link a label.' };
  if (!isUrl(input.url)) return { ok: false, error: 'The full URL must start with https://' };
  if (input.shortUrl && !isUrl(input.shortUrl)) return { ok: false, error: 'The short URL must start with https://' };
  const channels = (input.channels ?? ALL).filter((c): c is LinkChannel => ALL.includes(c as LinkChannel));
  const links = listLinks(tenantId, dir);
  const prev = links.find((l) => l.ref === ref);
  const link: BankLink = {
    ref,
    label: String(input.label).trim(),
    purpose: String(input.purpose ?? prev?.purpose ?? '').trim(),
    url: String(input.url).trim(),
    ...(input.shortUrl ? { shortUrl: String(input.shortUrl).trim() } : {}),
    channels: channels.length ? channels : ALL,
    status: input.status === 'retired' ? 'retired' : 'active',
    updatedAt: new Date().toISOString(),
    updatedBy: by,
  };
  write(tenantId, prev ? links.map((l) => (l.ref === ref ? link : l)) : [...links, link], dir);
  return { ok: true, link };
}

export function retireLink(tenantId: string, ref: string, dir = linksDir()): { ok: boolean; error?: string } {
  const links = listLinks(tenantId, dir);
  if (!links.some((l) => l.ref === ref)) return { ok: false, error: `No link "${ref}".` };
  write(tenantId, links.map((l) => (l.ref === ref ? { ...l, status: 'retired' as const, updatedAt: new Date().toISOString() } : l)), dir);
  return { ok: true };
}

/** Deletes a link for good. Callers check first that nothing uses it (server/analyst/changes.ts keeps it restorable). */
export function deleteLink(tenantId: string, ref: string, dir = linksDir()): { ok: boolean; error?: string } {
  const links = listLinks(tenantId, dir);
  if (!links.some((l) => l.ref === ref)) return { ok: false, error: `No link "${ref}".` };
  write(tenantId, links.filter((l) => l.ref !== ref), dir);
  return { ok: true };
}

/** Puts a link back exactly as it was (an undo or a restore). */
export function putLink(tenantId: string, link: BankLink, by = 'admin', dir = linksDir()): void {
  const links = listLinks(tenantId, dir);
  const saved = { ...link, updatedAt: new Date().toISOString(), updatedBy: by };
  write(tenantId, links.some((l) => l.ref === link.ref) ? links.map((l) => (l.ref === link.ref ? saved : l)) : [...links, saved], dir);
}

/** Why a link reference cannot be used on a channel, or null if it can. */
export function linkProblem(links: BankLink[], ref: string, channel: string | undefined): string | null {
  const l = links.find((x) => x.ref === ref);
  if (!l) return `there is no link "${ref}"`;
  if (l.status === 'retired') return `the link "${l.label}" (${ref}) was retired`;
  const ch = (channel ?? 'SMS').toUpperCase();
  if (!l.channels.includes(ch as LinkChannel)) return `the link "${l.label}" (${ref}) is not allowed on ${ch}`;
  if (ch === 'SMS' && !l.shortUrl) return `the link "${l.label}" (${ref}) has no short link yet, so it cannot go by SMS`;
  return null;
}

/**
 * The engine's contract: the URL to send for a reference on a channel. SMS
 * gets the short URL; WhatsApp, email and the rest get the full URL. Throws
 * for anything that cannot be sent, so a bad link stops the send instead of
 * going out.
 */
export function resolveLink(tenantId: string, ref: string, channel: string, dir = linksDir()): string {
  const links = listLinks(tenantId, dir);
  const problem = linkProblem(links, ref, channel);
  if (problem) throw new Error(`Cannot send: ${problem}.`);
  const l = links.find((x) => x.ref === ref)!;
  return channel.toUpperCase() === 'SMS' ? l.shortUrl! : l.url;
}

/**
 * What the agent sees of a link: everything, URLs included, so it understands
 * where a link really goes and can count SMS length with the short link. It
 * still never WRITES a URL into a message: messages carry the reference, and
 * the edit tools refuse any URL in copy or CTA.
 */
export const forAgent = (l: BankLink) => ({
  ref: l.ref,
  label: l.label,
  purpose: l.purpose,
  url: l.url,
  ...(l.shortUrl ? { shortUrl: l.shortUrl, shortUrlLength: l.shortUrl.length } : {}),
  channels: l.channels,
  smsReady: !!l.shortUrl,
  ...(l.status === 'retired' ? { retired: true } : {}),
});

/** The engine's contract for SMS: the exact text sent (copy, the offer line, CTA, then the short link), same as the preview. */
export function smsTextFor(tenantId: string, step: { copy?: string; cta?: string; link?: string; incentive?: string }, dir = linksDir()): string {
  const url = step.link ? resolveLink(tenantId, step.link, 'SMS', dir) : undefined;
  const offer = step.incentive ? incentivesFor(resolveTenant(tenantId)).find((i) => i.id === step.incentive)?.offerLine : undefined;
  return assembleSms(step.copy ?? '', step.cta, url, offer);
}
