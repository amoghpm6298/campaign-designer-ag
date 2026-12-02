// What each tab's agent looks at: its items, and a short prompt module saying what they are and how to read their
// results. One engine (loop.ts), four lenses.
import { listCampaigns } from '../campaignFiles';
import { incentivesFor, kindOfIncentive } from '../incentives';
import { lineOf, logosFor, scopeText, type Scope } from '../logos';
import { LINE_ITEM } from '../productLines';
import type { TenantConfig } from '../tenants';
import { productsFor } from '../products';
import { listLinks } from '../links';
import { knowledgeFor } from '../knowledgeOverrides';

export type Tab = 'benefits' | 'offers' | 'flows' | 'campaigns' | 'offerings' | 'links' | 'knowledge' | 'catalogue';
export const TABS: Tab[] = ['benefits', 'offers', 'flows', 'campaigns', 'offerings', 'links', 'knowledge', 'catalogue'];
/** The Ops tabs: changes go live at once, kept with their history (server/analyst/changes.ts). */
export const OPS_TABS = ['offerings', 'links', 'knowledge', 'catalogue'] as const;
export const isOpsTab = (t: Tab): t is (typeof OPS_TABS)[number] => (OPS_TABS as readonly string[]).includes(t);
export const isTab = (v: unknown): v is Tab => typeof v === 'string' && (TABS as string[]).includes(v);

/** The kind of item a tab holds, in the results tables' words. */
export const ITEM_KIND: Partial<Record<Tab, 'benefit' | 'offer' | 'flow' | 'campaign'>> = { benefits: 'benefit', offers: 'offer', flows: 'flow', campaigns: 'campaign' };
/** The tab that creates each kind, for "ask the Flows agent". */
export const TAB_FOR_KIND: Record<'benefit' | 'offer' | 'flow' | 'campaign', string> = { benefit: 'Benefits / CVP', offer: 'Offers', flow: 'Flows', campaign: 'Campaigns' };

export interface ItemSummary {
  id: string;
  name: string;
  status: string;
  cards: string;
  dates: string;
  detail: string;
  updatedAt: string;
}

/** The tab's items, newest first. */
export function itemsFor(tab: Tab, tenant: TenantConfig): ItemSummary[] {
  const logos = logosFor(tenant);
  if (tab === 'benefits' || tab === 'offers') {
    const want = tab === 'benefits' ? 'cvp' : 'offer';
    return incentivesFor(tenant)
      .filter((i) => kindOfIncentive(i) === want)
      .map((i) => ({
        id: i.id,
        name: i.label,
        status: i.status,
        cards: scopeText((i.scope ?? { all: true }) as Scope, logos),
        dates: `${i.validFrom} to ${i.validTo}`,
        detail: i.offerLine,
        updatedAt: i.updatedAt ?? i.approvedAt ?? '',
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  if (tab === 'catalogue')
    return logos.map((l) => ({
      id: l.logo_id,
      name: l.name,
      status: l.status === 'retired' ? 'retired' : 'live',
      cards: LINE_ITEM[lineOf(l)],
      dates: l.launch_date ?? '',
      detail: `${l.tier}${l.network ? `, ${l.network}` : ''}; ${(l.cards ?? 0).toLocaleString('en-IN')} held`,
      updatedAt: '',
    }));
  if (tab === 'offerings')
    return productsFor(tenant).map((p) => ({ id: p.product_id, name: p.product_name, status: p.status, cards: '', dates: '', detail: `${p.product_type}: ${p.description}`, updatedAt: p.updatedAt ?? '' }));
  if (tab === 'links')
    return listLinks(tenant.tenantId).map((l) => ({ id: l.ref, name: l.label, status: l.status, cards: '', dates: '', detail: `${l.purpose}${l.shortUrl ? '' : ' (no short link: not usable in SMS)'}`, updatedAt: l.updatedAt ?? '' }));
  if (tab === 'knowledge')
    return knowledgeFor(tenant.tenantId).entries.map((e) => ({ id: e.id, name: `${e.category}: ${e.label}`, status: e.source === 'your team' ? 'changed by your team' : 'as shipped', cards: '', dates: '', detail: e.value.slice(0, 200), updatedAt: e.editedAt ?? '' }));
  const kind = tab === 'flows' ? 'flow' : 'campaign';
  return listCampaigns(tenant.tenantId)
    .filter((c) => c.kind === kind)
    .map((c) => ({
      id: c.sessionId,
      name: c.name,
      status: c.state === 'active' && kind === 'flow' ? 'live' : c.state,
      cards: c.scope ? scopeText(c.scope as Scope, logos) : 'cards not set',
      dates: c.schedule ? `${c.schedule.startDate}${c.schedule.endDate ? ` to ${c.schedule.endDate}` : ' onwards'}` : 'no dates yet',
      detail: `${c.buckets} buckets, ${c.messages} messages`,
      updatedAt: c.updatedAt,
    }));
}

const LENS: Record<Tab, string> = {
  benefits: `# This tab: Benefits / CVP
The card's standing benefits: earn rates and milestones that every holder of the chosen cards gets, always on.
- What they cost and who earns them: benefit_earnings (per customer, per card logo, per month). Split by card with its logo_id; never join cards by customer, which counts a customer with two cards twice. Per-card figures must add up to the total: check it in SQL.
- What a benefit WOULD cost, or a change to one (a higher rate, a new category, a cap): work it out on the real transactions of the scoped cards' holders. Say it is an estimate on past spend.
- A benefit's spend category is in its setup (get_item); transactions.category holds grocery, online_shopping, fuel, dining, electronics, travel, utilities, others.
- To cost a change (a new rate, cap, category or cards) use estimate_change, then quote its figures. To make the change, draft_change (a draft that replaces the live benefit once approved); a new benefit is draft_item.`,
  offers: `# This tab: Offers
Targeted, time-bound rewards that flows and campaigns attach to their messages.
- Their funnel: offer_events (given → opted_in for opt-in offers → earned), via the flow or campaign that gave them (via_item_id).
- Take-up = customers who earned ÷ customers given. Cost per earner and cost per ₹ of converted spend come from offer_events with conversions.
- Only LIVE flows and campaigns give offers. get_item's usedBy also lists drafts that attach an offer: those haven't run yet. The offer cards on the page count drafts too ("Used in 17"), so say both: how many live ones give it, and how many drafts are waiting.
- An offer no live flow or campaign gives has no events: say it is not used yet, and who it would suit.
- Which offer suits a group of customers: suggest_for with a SELECT of the group's customer_id. Change a live offer with draft_change (a draft that replaces it once approved); a new offer is draft_item.`,
  flows: `# This tab: Flows
Always-on journeys: customers join as they become eligible, and each gets messages timed from their own join day.
- Who joined, when, and in which bucket: journey_entries. Messages: message_sends. Goal reached: conversions.
- Uplift = conversion rate of arm 'treatment' minus arm 'control' (the bucket's holdout), each over its own journey_entries. Always give both rates and the gap in points.
- Weekly views: group joiners by week of entered_date; a week's conversion counts only that week's joiners.
- Plan against actual: compare_to_plan. To change a flow, request_change (a live flow gets a changed copy as a new draft); a new flow is draft_item.`,
  campaigns: `# This tab: Campaigns
One-time pushes: a fixed list at launch, between two dates.
- Who was in it: journey_entries. Messages: message_sends. Goal reached: conversions.
- Uplift = conversion rate of arm 'treatment' minus arm 'control' (the bucket's holdout), each over its own journey_entries. Always give both rates and the gap in points.
- Compare buckets and messages (delivery, open and click rates, then conversion) to say what worked.
- Plan against actual: compare_to_plan. Which campaigns are worth turning into flows: suggest_convert (the person converts it with the ⋯ menu; you never do). To change one, request_change; a new campaign is draft_item.`,
  offerings: `# This tab: Offerings
What the bank sells to its customers: card upgrades, add-on cards, loans, fixed and recurring deposits, auto-sweep, savings account upgrades and salary accounts, insurance. "Drive product sign-ups" flows and campaigns pitch them.
- An offering has: an id (lower-case, set once, never changes), a name, a type (card, loan, fd, rd, sweep, account, insurance, other), a one-line description, who it is for (target_audience_description), who it includes and leaves out in words (eligibility_rules), the same eligibility as conditions on the bank's signals (eligibility: get_signals gives them), a page from Links (link: list_links), and a status (live, paused, retired).
- Write eligibility in signals wherever a signal can say it; a rule no signal can say goes in the words only, and is checked by the bank. Size a rule with size_eligibility before saving it.
- Every offering needs a live page link. If none fits, say which page is needed and that it must be added on the Links tab first.`,
  links: `# This tab: Links
Where messages send customers: the bank's pages. Messages carry a link's ref; the system puts the URL in.
- A link has: a ref (lower-case, set once, never changes), a label, a purpose (what the page lets the customer do, in words: the designer reads it to choose links), the full URL (https), an optional short link from the bank's whitelisted shortener, the channels it may be used on, and a status (active, retired).
- A link needs a short link to be used in SMS. check_links finds links that would block a send.
- Clicks by link: message_sends has a link column (the ref) and clicked.`,
  catalogue: `# This tab: Accounts & cards
The bank's products: its credit card logos, savings account variants and debit card variants. Every flow, campaign, offer and benefit is for one or more of them (its scope), so this list is what the whole platform targets.
- A product has: a reference (lower-case, set once, never changes, e.g. yes_sa_family), a name, a type (credit card, savings account, debit card: set once), a tier (premium, salary, everyday…), a network (Visa, Mastercard, RuPay…), key benefits (a list), and a launch date. A credit card also has a joining fee, an annual fee (₹), a fee waiver rule and a rewards rule in words. A savings account has a minimum average monthly balance (₹), an interest rate (% a year) and its linked debit card (a debit card's reference). A debit card has its linked savings account.
- Fees, rates and rewards are indicative (public sources), never exact terms.
- How many customers hold each: the cards, accounts and debit_cards tables (logo_id / product_id). A product added here has no holders in the data yet: it shows 0, and that's expected.
- You add and edit products only. Retiring one (kept for what uses it, but nothing new can choose it) and removing one are done by an admin, by hand on this page (each product's ⋯ menu). When asked, say so plainly; never try.
- When linking, check the other side exists: add the debit card first, then the savings account that links to it.`,
  knowledge: `# This tab: Knowledge Base
What the campaign designer knows: entries it reads with every flow and campaign it designs (the bank's rules, channels, timing, market facts), plus the team's documents.
- Entries are either as shipped or changed by the team. revert-entry puts one back to how it shipped.
- The designer reads every entry every time, so an entry states one thing plainly. Never leave two entries that disagree: when a change contradicts another entry, say which, and change or remove that one too.
- With each change, say in one sentence what the designer will now do differently.`,
};
export const lensPrompt = (tab: Tab) => LENS[tab];

/** Starter prompts for the empty chat: two to analyse, one to create. */
export const STARTERS: Record<Tab, string[]> = {
  benefits: ['What does each benefit cost us per month, by card?', 'What does the debit card 1% back cost us a month?', 'Draft a fuel benefit for ACE holders'],
  offers: ['Which offer has the best take-up per rupee?', 'Which savings customers suit the balance build reward?', 'Draft a ₹200 cashback for quiet KLICK users'],
  flows: ['How are my live flows doing?', 'How many savings customers have over ₹1 lakh idle and no FD?', 'Draft a flow to welcome new ACE cardholders'],
  campaigns: ['Which campaign converted best?', 'Which campaigns should become flows?', 'Draft a campaign to wake up inoperative savings accounts'],
  offerings: ['Add a travel insurance offering for frequent travellers', 'How many customers qualify for the fixed deposit?', 'What changed on this tab this week?'],
  links: ['Which links would block a send?', 'Which links get the most clicks?', 'Add a link to the EMI conversion page'],
  catalogue: ['Which products have the most customers?', 'Add a Family savings account with a ₹25,000 minimum balance', 'What changed on this tab recently?'],
  knowledge: ['Are any entries contradicting each other?', 'What does the designer know about quiet hours?', 'What did the team change recently?'],
};
