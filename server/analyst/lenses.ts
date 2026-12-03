// What each tab's agent looks at: its items, and a short prompt module saying what they are and how to read their
// results. One engine (loop.ts), four lenses.
import { REFRESH_EVERY, cohortsFor, refreshOf } from '../cohorts';
import { budgetsPage } from '../budgets';
import { eventsWithStats } from '../eventLibrary';
import { listCampaigns } from '../campaignFiles';
import { incentivesFor, kindOfIncentive } from '../incentives';
import { lineOf, logosFor, scopeText, type Scope } from '../logos';
import { LINE_ITEM } from '../productLines';
import type { TenantConfig } from '../tenants';
import { productsFor } from '../products';
import { listLinks } from '../links';
import { knowledgeFor } from '../knowledgeOverrides';

export type Tab = 'benefits' | 'offers' | 'flows' | 'campaigns' | 'offerings' | 'links' | 'knowledge' | 'catalogue' | 'events' | 'cohorts' | 'budgets';
export const TABS: Tab[] = ['benefits', 'offers', 'flows', 'campaigns', 'offerings', 'links', 'knowledge', 'catalogue', 'events', 'cohorts', 'budgets'];
/** The Ops tabs: changes go live at once, kept with their history (server/analyst/changes.ts). */
export const OPS_TABS = ['offerings', 'links', 'knowledge', 'catalogue', 'events', 'cohorts', 'budgets'] as const;
export const isOpsTab = (t: Tab): t is (typeof OPS_TABS)[number] => (OPS_TABS as readonly string[]).includes(t);
export const isTab = (v: unknown): v is Tab => typeof v === 'string' && (TABS as string[]).includes(v);

/** The kind of item a tab holds, in the results tables' words. */
export const ITEM_KIND: Partial<Record<Tab, 'benefit' | 'offer' | 'flow' | 'campaign'>> = { benefits: 'benefit', offers: 'offer', flows: 'flow', campaigns: 'campaign' };
/** The tab that creates each kind, for "ask the Flows agent". */
export const TAB_FOR_KIND: Record<'benefit' | 'offer' | 'flow' | 'campaign', string> = { benefit: 'Benefits / CVP', offer: 'Offers', flow: 'Journeys', campaign: 'Campaigns' };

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
  if (tab === 'budgets') {
    const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
    const HEALTH = { on_track: 'on track', at_risk: 'at risk (runs out before its end at the current rate)', spent: 'SPENT: new issuing has stopped under it', not_started: 'not started' } as const;
    return budgetsPage(tenant).budgets.map((b) => {
      const f = b.inForce;
      const v = f?.view;
      return {
        id: b.id,
        name: b.name,
        status: `${b.status === 'pending' ? 'pending approval' : b.status === 'approved' ? (b.view?.phase === 'ended' ? 'expired' : 'active') : b.status === 'retired' ? 'expired (retired)' : b.status}${b.approved ? ' (an approved version is in force)' : ''}`,
        cards: `${b.level}: ${b.scopeName}`,
        dates: `${b.from} to ${b.to}`,
        detail: `${inr(b.amount)}${f && v ? `. In force: ${inr(f.amount)}, ${v.phase}; spent ${inr(v.spent)} (${v.used}%), ${inr(v.remaining)} left, projected ${inr(v.projected)} by ${f.to}${v.runsOutOn ? `, runs out ${v.runsOutOn}` : ''}; ${HEALTH[v.health]}${v.crossed.length ? `; alerts crossed: ${v.crossed.map((c) => `${c.at}% on ${c.on}`).join(', ')}` : ''}` : '. Not in force yet.'}`,
        updatedAt: b.updatedAt,
      };
    });
  }
  if (tab === 'cohorts')
    return cohortsFor(tenant.tenantId).map((c) => ({ id: c.id, name: c.name, status: `${c.status}${c.approved ? ' (an approved version is in use)' : ''}, refreshes ${REFRESH_EVERY[refreshOf(c)].label}`, cards: '', dates: c.countAsOf ? `count as of ${c.countAsOf}` : '', detail: `${c.description}${c.count != null ? ` ${c.count.toLocaleString('en-IN')} customers.` : c.error ? ` ${c.error}` : ' Its query is being written.'}`, updatedAt: c.updatedAt }));
  if (tab === 'events') {
    const { events } = eventsWithStats(tenant.tenantId);
    return events.map((e) => ({ id: e.key, name: e.name, status: e.status === 'retired' ? 'retired' : 'live', cards: e.category, dates: e.stats?.lastAt ? `last received ${e.stats.lastAt}` : 'none received yet', detail: `${e.description} Attributes: ${e.attributes.map((a) => a.name).join(', ') || 'none'}.${e.stats ? ` ${e.stats.last30.toLocaleString('en-IN')} in the last 30 days.` : ''}`, updatedAt: '' }));
  }
  if (tab === 'offerings')
    return productsFor(tenant).map((p) => ({ id: p.product_id, name: p.product_name, status: p.status, cards: '', dates: '', detail: `${p.product_type}: ${p.description}`, updatedAt: p.updatedAt ?? '' }));
  if (tab === 'links')
    return listLinks(tenant.tenantId).map((l) => ({ id: l.ref, name: l.label, status: l.status, cards: '', dates: '', detail: `${l.purpose}${l.shortUrl ? '' : ' (no short link: not usable in SMS)'}`, updatedAt: l.updatedAt ?? '' }));
  if (tab === 'knowledge')
    return knowledgeFor(tenant.tenantId).entries.map((e) => ({ id: e.id, name: `${e.category}: ${e.label}`, status: `${e.kind && e.kind !== 'note' ? `${e.kind} · ` : ''}${e.source === 'your team' ? 'changed by your team' : 'as shipped'}${e.off ? ' · switched off' : ''}`, cards: '', dates: '', detail: e.value.slice(0, 200), updatedAt: e.editedAt ?? '' }));
  const kind = tab === 'flows' ? 'flow' : 'campaign';
  return listCampaigns(tenant.tenantId)
    .filter((c) => c.kind === kind)
    .map((c) => ({
      id: c.sessionId,
      name: c.name,
      status: `${c.state === 'active' && kind === 'flow' ? 'live' : c.state}${c.testing ? ', testing (control group or A/B test)' : ''}`,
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
- What the bank owes and has paid: benefit_payouts (one row per earning: earned_date, posted_date from its posting rule, cost, clawback and clawback_date on refunds). On a day D, pending = cost (less clawback by D) of rows earned by D and not posted by D; posted = the same for rows posted by D. The Overview's Cost & payouts uses exactly this, so answer "what do we owe on X?" with it.
- The Overview's sections (the same definitions): Spend impact (all vs eligible spend on the cards it is on; before vs after joining = spend a week in the 4 weeks before and after a customer's first eligible purchase), Engagement (participating = at least one eligible purchase; milestones as progress bands toward the threshold in the current cycle), Cost & payouts, Split by product.
- What a benefit WOULD cost, or a change to one (a higher rate, a new category, a cap): work it out on the real transactions of the scoped cards' holders. Say it is an estimate on past spend.
- A benefit's spend category is in its setup (get_item); transactions.category holds grocery, online_shopping, fuel, dining, electronics, travel, utilities, others.
- To cost a change (a new rate, cap, category or cards) use estimate_change, then quote its figures. To make the change, draft_change (a draft that replaces the live benefit once approved); a new benefit is draft_item.`,
  offers: `# This tab: Offers
Targeted, time-bound rewards that journeys and campaigns attach to their messages.
- Their funnel: offer_events (given → opted_in for opt-in offers → earned), via the journey or campaign that gave them (via_item_id).
- Take-up = customers who earned ÷ customers given. Cost per earner and cost per ₹ of converted spend come from offer_events with conversions.
- Only LIVE journeys and campaigns give offers. get_item's usedBy also lists drafts that attach an offer: those haven't run yet. The offer cards on the page count drafts too ("Used in 17"), so say both: how many live ones give it, and how many drafts are waiting.
- An offer no live journey or campaign gives has no events: say it is not used yet, and who it would suit.
- Which offer suits a group of customers: suggest_for with a SELECT of the group's customer_id. Change a live offer with draft_change (a draft that replaces it once approved); a new offer is draft_item.`,
  flows: `# This tab: Journeys
Always-on journeys: customers join as they become eligible, and each gets messages timed from their own join day.
- Who joined, when, and in which bucket: journey_entries. Messages: message_sends. Goal reached: conversions.
- A journey can test, like a campaign: a control group (customers held back, who get nothing) and A/B tests between versions. A NEW journey idea gets a control group by default, so it proves it beats doing nothing; one converted from a proven campaign doesn't. Items in experiment mode show as testing in list_items.
- Uplift, for a journey with a control group: conversion rate of arm 'treatment' minus arm 'control', each over its own journey_entries, per weekly group of joiners. Always give both rates and the gap in points. Without a control group, measure its conversion rate against its plan.
- Once a test has proved itself, the person rolls it out to everyone (Roll out to everyone, in the journey's ⋯ menu): the control groups go and each A/B test keeps its winner. Suggest it when the uplift is clear and has held for several weekly groups; you never do it yourself.
- Weekly views: group joiners by week of entered_date; a week's conversion counts only that week's joiners.
- A journey can start the moment the customer does something the bank tells us about (the events table, and the Events tab), not only on a refresh. When drafting one for such a moment, say which event in the brief.
- Plan against actual: compare_to_plan. To change a journey, request_change (a live journey gets a changed copy as a new draft); a new journey is draft_item.`,
  campaigns: `# This tab: Campaigns
One-time pushes: a fixed list at launch, between two dates.
- Who was in it: journey_entries. Messages: message_sends. Goal reached: conversions.
- Uplift = conversion rate of arm 'treatment' minus arm 'control' (the bucket's holdout), each over its own journey_entries. Always give both rates and the gap in points.
- Compare buckets and messages (delivery, open and click rates, then conversion) to say what worked.
- Plan against actual: compare_to_plan. Which campaigns are worth turning into journeys: suggest_convert (the person converts it with the ⋯ menu; you never do). To change one, request_change; a new campaign is draft_item.`,
  offerings: `# This tab: Cross-sell catalogue
What the bank sells to its customers: card upgrades, add-on cards, loans, fixed and recurring deposits, auto-sweep, savings account upgrades and salary accounts, insurance. "Cross-sell a product" journeys and campaigns pitch them.
- An offering has: an id (lower-case, set once, never changes), a name, a type (card, loan, fd, rd, sweep, account, insurance, other), a one-line description, who it is for (target_audience_description), who is eligible in plain English (eligibility_text: who it includes and who it leaves out), a page from Links (link: list_links), and a status (live, paused, retired).
- The app turns the eligibility English into a query on the bank's data after each save, and keeps it with the count it found. size_eligibility shows the count, the query and any part the data can't check. Write the English precisely: amounts, periods and exclusions in words a reader can check.
- Every offering needs a live page link. If none fits, say which page is needed and that it must be added on the Links tab first.`,
  links: `# This tab: Links
Where messages send customers: the bank's pages. Messages carry a link's ref; the system puts the URL in.
- A link has: a ref (lower-case, set once, never changes), a label, a purpose (what the page lets the customer do, in words: the designer reads it to choose links), the full URL (https), an optional short link from the bank's whitelisted shortener, the channels it may be used on, and a status (active, retired).
- A link needs a short link to be used in SMS. check_links finds links that would block a send.
- Clicks by link: message_sends has a link column (the ref) and clicked.`,
  catalogue: `# This tab: Accounts & cards
The bank's products: its credit card logos, savings account variants and debit card variants. Every journey, campaign, offer and benefit is for one or more of them (its scope), so this list is what the whole platform targets.
- A product has: a reference (lower-case, set once, never changes, e.g. yes_sa_family), a name, a type (credit card, savings account, debit card: set once), a tier (premium, salary, everyday…), a network (Visa, Mastercard, RuPay…), key benefits (a list), and a launch date. A credit card also has a joining fee, an annual fee (₹), a fee waiver rule and a rewards rule in words. A savings account has a minimum average monthly balance (₹), an interest rate (% a year) and its linked debit card (a debit card's reference). A debit card has its linked savings account.
- Fees, rates and rewards are indicative (public sources), never exact terms.
- How many customers hold each: the cards, accounts and debit_cards tables (logo_id / product_id). A product added here has no holders in the data yet: it shows 0, and that's expected.
- You add and edit products only. Retiring one (kept for what uses it, but nothing new can choose it) and removing one are done by an admin, by hand on this page (each product's ⋯ menu). When asked, say so plainly; never try.
- When linking, check the other side exists: add the debit card first, then the savings account that links to it.`,
  cohorts: `# This tab: Cohorts
The bank's library of verified customer groups (the core platform's smart tags): who is in each, in plain English, and
the query on the bank's data that finds them. Every agent can use an approved cohort: the campaign and journey designer
as a group's rule, the offer and benefit agent as customer eligibility.
- A cohort has: an id (set once), a name, a description (who is in it, in a sentence: its query is written from this),
  the query (SQL on the bank's data, written by the app, editable), its size, and a status: draft, pending (sent for
  approval), approved (agents use it) or retired.
- Adding one: make_change create with fields {name, description}. Its query is written in the background; get_item a
  minute later shows the query and the count. To give the query yourself: fields {sql} (it is checked on the data).
- Then submit it for approval (make_change submit). A person approves it on this page, never you.
- Changing an approved cohort makes a new draft; the approved version stays in use until the new one is approved.
- Each cohort refreshes on a schedule: every 5 minutes, day (default), week or month (refreshEvery 5m, 1d, 1w, 1m). At a
  refresh its approved query runs once; until the next one, everything uses who was in it then. Changing only the
  refresh rate needs no new approval. Suggest a rate that matches how fast its data moves (a 90-day window: daily).
- size_cohort gives the count, the query and the refresh; cohort_trend its size on each of the last 91 days.
- Cohorts are never removed (journeys, campaigns and offers refer to them by id): retire one so nothing new uses it.
- A cohort is a live rule: its members change with the data. Write descriptions precisely: amounts, periods, exclusions.`,
  budgets: `# This tab: Budgets
Guardrails on what rewards cost the bank, at four levels:
1. An offer, benefit, journey or campaign's own cap: set during its setup, shown here read-only.
2. Program: one product (a credit card, a savings account variant, a debit card): ref is its id from Accounts & cards.
3. Portfolio: credit_card (Credit cards) or casa (savings accounts and debit cards together).
4. Bank: the whole bank (ref '').
- A budget (levels 2-4) is a fixed amount in rupees for a date range, with alert thresholds (% used, default 50, 80,
  100). A scope can have several (an annual one and a festive-month one): spend must fit every one in force.
- Spent = what customers earned, offers and benefits, net of clawbacks, by the day earned; disbursed = what has been
  posted. "Today" is the data's last day ({{TO}}). Projected = spent + the last 4 weeks' daily rate × days left.
- When a budget is spent, new issuing stops under it: journeys and campaigns stop giving its offers and opt-ins close;
  offers already given keep paying, and benefits keep running (every holder was promised them).
- Statuses: pending approval, active (approved and in its dates), expired (its dates have passed, or retired). No drafts:
  adding one (make_change create with fields {name, level, ref, amount (₹), from, to (YYYY-MM-DD), alerts ([50, 80,
  100])}) sends it straight for approval. A person approves it on this page, never you. Editing an approved one makes a
  new version waiting for approval; the approved version stays in force until then. Never deleted: retire one instead.
- Set one up from the person's words. If they leave out dates or alerts, propose them (the current quarter, 50/80/100)
  in your answer and create it; they can change it before approving.
- A program or portfolio budget bigger than what the budget above it has left gets a warning (make_change says so):
  pass it on.
- get_budget: one budget's daily spend, what used it (offers, benefits, and the journeys and campaigns that gave
  offers) and the other budgets in force. budget_spend: spend by any slice (bank, portfolio, product, item; day, week or
  month) over any dates. budget_headroom: what is left under every budget an item or product falls under.
- Why a budget is where it is: name what drives it (top items with their share), the rate, and when it runs out.
- What to cut when one is at risk: the items costing the most for the least (their results are on the Offers and
  Benefits pages). You don't pause or change offers, benefits, journeys or campaigns: name them, and say where to change them.`,
  events: `# This tab: Events
The bank's event library: what customers do that the bank tells us about, beyond account-level data. In the app (logins, pages viewed), on applications (started, abandoned at a step, submitted), with customer support, in reply to our messages, offers viewed, and every card and debit card transaction. Journeys and campaigns can START the moment one happens, use one as their goal, or wait for one.
- Account-level facts (accounts opened, salary credits, autopay set up, FDs, cards activated) are not events: they flow in as the bank's data and are read from their own tables. They can still be a goal, measured from that data. If asked to add one as an event, say so plainly.
- Every event is SPECIFIC and CONTEXTUAL, never generic: which product, which page, which payment ("Personal Loan Application Abandoned", "FD Calculator Used", "UPI Payment Failed"), never "Application Abandoned" or "Page Viewed". An event has: a name, a group ending in "Events" (App Events, Application Events, Card Events, Payment Events…), description (what happened, a sentence), fires (exactly when the bank sends it), useFor (what a journey does with it), and the attributes a journey needs to say something specific to the customer: each a name, a type (text, number, yes/no), its values when it is a fixed list, and its unit for a number (₹, %, months, days, minutes). A journey filters on these ("abandoned at Document upload", "amount requested at least 2,00,000").
- How many arrive: the events table (customer_id, event, category, occurred_at, attributes as JSON; read one with json_extract(attributes, '$.product')). In this demo it stands in for the bank's feed.
- Events are never removed (journeys refer to them by name): retire one so nothing new uses it. A used event can't be renamed.`,
  knowledge: `# This tab: Knowledge Base
What the campaign designer knows: notes it reads with every journey and campaign it designs, plus the team's documents. Each note is a kind: about the bank, a definition (a term and its exact meaning), a playbook (how the bank wants something done) or a note (market facts, brand, past learnings). Channel, timing and approach settings live on Communication settings, which the manager changes there.
- Entries are either as shipped or changed by the team. revert-entry puts one back to how it shipped. A note can be switched off: kept, but not sent to the designer.
- Pick the kind that fits: "Dormant means no card spend in 90 days" is a definition; "for festive campaigns, launch 10 days early" is a playbook.
- The designer reads every entry every time, so an entry states one thing plainly. Never leave two entries that disagree: when a change contradicts another entry, say which, and change or remove that one too.
- With each change, say in one sentence what the designer will now do differently.`,
};
export const lensPrompt = (tab: Tab) => LENS[tab];

/** Starter prompts for the empty chat: two to analyse, one to create. */
export const STARTERS: Record<Tab, string[]> = {
  benefits: ['What does each benefit cost us per month, by card?', 'What does the debit card 1% back cost us a month?', 'Draft a fuel benefit for ACE holders'],
  offers: ['Which offer has the best take-up per rupee?', 'Which savings customers suit the balance build reward?', 'Draft a ₹200 cashback for quiet KLICK users'],
  flows: ['How are my live journeys doing?', 'How many savings customers have over ₹1 lakh idle and no FD?', 'Draft a journey to welcome new ACE cardholders'],
  campaigns: ['Which campaign converted best?', 'Which campaigns should become journeys?', 'Draft a campaign to wake up inoperative savings accounts'],
  offerings: ['Add a travel insurance offering for frequent travellers', 'How many customers qualify for the fixed deposit?', 'What changed on this tab this week?'],
  links: ['Which links would block a send?', 'Which links get the most clicks?', 'Add a link to the EMI conversion page'],
  catalogue: ['Which products have the most customers?', 'Add a Family savings account with a ₹25,000 minimum balance', 'What changed on this tab recently?'],
  budgets: ['Which budgets are at risk, and why?', 'What is driving the Marquee budget?', 'Add a ₹50 lakh budget for ACE for June 2026'],
  cohorts: ['Add a cohort: cardholders with no spend in the last 90 days', 'Which cohorts are waiting for approval?', 'How has the high spenders cohort changed this quarter?'],
  events: ['How many customers abandoned a personal loan application, and at which step?', 'Which card declines could a message have prevented?', 'Add a Home Loan Application Abandoned event'],
  knowledge: ['Are any notes contradicting each other?', 'Add a definition: dormant means no card spend in 90 days', 'What did the team change recently?'],
};
