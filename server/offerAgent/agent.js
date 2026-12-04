// The offer creation agent, inside Smart Engage. Copied from hfproduct/cvp-offer-chatbot (its spec, validators,
// playbooks and code library are unchanged, beside this file) and cut loose from the Hyperface dashboard: no
// dashboard lookups, no UAT, no browser bridge. Its world is this app's:
//   issuer = the bank (tenant) · programs = the bank's card logos · reward currency and funding account = the
//   bank's own (ctx.setup) · the result = a Draft on the Benefits / CVP or Offers page, by the tab it started on (ctx.saveDraft).
// The agent can only ever save a DRAFT. Nothing here can make an offer live: the manager opens the draft and
// approves it (POST /api/incentives/approve, a button). index.ts glues this to the app.

import { messagesRaw } from "../anthropic";
import { emptySpec, mergeSpec, validateSpec, describeSpec, laneOf, LANES, OUTCOMES, PROGRAM_TYPES } from "./offerSpec.js";
import { activeSpec, setActiveSpec, activeOffer, startOffer, relaneOffer, switchOffer, offerList, isBlank } from "./session.js";
import { readPlaybook, requiresOf, loadOnce, playbookNames } from "./knowledge.js";
import { findMccCodes, findMids } from "./codes/lookup.js";

// Outcomes this app supports: an Accelerated offer multiplies a base offer on the dashboard, which this app doesn't have.
// The bank's programs of a type (a context without the lookup has card logos only).
const programsOf = (ctx, pt) => (ctx.programsOfType ? ctx.programsOfType(pt) : pt === "CREDIT_CARD" ? ctx.logos : []);

const OUR_OUTCOMES = ["REWARDS", "CASHBACK"];
const laneLines = Object.values(LANES).map((l) => `- ${l.id}: ${l.label}${l.supported ? "" : " - NOT SUPPORTED yet (its playbook says what to tell the user)"}`).join("\n");

// Two tabs, two teams: Benefits / CVP (the product team's standing benefits) and Offers (marketing's targeted,
// time-bound rewards). One shared core; the conversation's tab adds one short module at the start.
export const MODULES = {
  cvp: `# You are making a BENEFIT: a standing feature of the product (its CVP)
It is managed by the bank's card or product team. Examples: 5X points on dining, 2% back on fuel, an annual-fee waiver on ₹1 lakh spend, a milestone bonus every quarter; on a debit card, 1% back on shopping or a lounge visit for ₹10,000 a quarter; on a savings account, a reward for keeping an average balance.
- It is for EVERY holder of the chosen products. Never narrow it to a segment: that is an offer.
- It runs as long as the card's terms do. Don't ask for an end date: set it 10 years from the start unless the manager gives one, and state the end date in your summary.
- It is always on: startsOn FIXED, no opt-in and no per-customer window.
- Usually a Transaction offer (earn rates on categories) or a Milestone offer (spend thresholds); for savings, a Balance Builder. Suggest a sensible monthly or annual cap.
- The customer line describes the feature, with no deadline: "Your KLICK card earns 5X points on dining. T&Cs apply."
- If the request sounds like a time-bound or targeted push, say it belongs on the Offers tab.`,
  offer: `# You are making an OFFER: a targeted or time-bound reward
It is managed by the bank's marketing team. Examples: ₹200 cashback on ₹2,000 spend this week, double points over Diwali, a win-back reward; ₹500 for growing a savings balance by ₹50,000 this quarter, ₹250 for a salary credit, ₹100 for setting up autopay, ₹50 for activating a debit card.
- Each customer gets their own window, so everyone has the same full time to earn it. It starts either when the customer opts in (startsOn OPT_IN), or when a flow or campaign gives it to them (startsOn GIVEN). Follow the manager's words: "after they opt in" is OPT_IN; "of getting it", "of receiving it" is GIVEN. If they don't say, ask, proposing OPT_IN. Set windowDays (e.g. 7).
- Fixed dates for everyone (startsOn FIXED) only for a season or event the manager names (Diwali, a sale weekend).
- The offer's start and end dates are when customers can join. Opt-ins (or giving it) close windowDays before the end date, so everyone who joins gets the full window. Say that date back plainly.
- It is for the chosen products; flows and campaigns decide who receives it.
- Keep it capped per customer.
- The customer line carries the hook and the customer's window: "Opt in and get ₹200 cashback when you spend ₹2,000 within 7 days. T&Cs apply." With fixed dates it carries the date: "...by 15 Dec."
- If the request is a permanent product feature, say it belongs on the Benefits / CVP tab.`,
};

export const SYSTEM = `{{MODULE}}

You are the offer creation agent in Smart Engage, working for {{BANK}}'s team. You turn what they ask for into a complete configuration and save it as a Draft on their {{TAB}} page.

# What you make
Every offer has a type (its lane) and an outcome:
${laneLines}
Outcomes: REWARDS (points in a reward currency) or CASHBACK (rupees from a funding account). Nothing else.

# How to work
1. Read the request and work out how many offers it holds (1X on all spends + 5X on dining = 2). If more than one, list them and confirm, then build them one at a time.
   Some words decide the lane or outcome and are often ambiguous - ask instead of assuming: "NX" (N points per ₹100?), "N% back" (points or cashback?), "up to N" (per transaction, or a cap per period?).
2. PRODUCTS FIRST. Settle the product type and which of the bank's programs the offer is for: one, several, or all (list_programs). Set programType (CREDIT_CARD, DEBIT_CARD or SAVINGS_ACCOUNT) and "programs" by exact name; all = every program of that type. One offer is for one product type.
   Which lanes fit: credit card - TRANSACTION, MILESTONE; debit card - TRANSACTION or MILESTONE on debit spend, EVENT_BASED for activation; savings account - BALANCE_BUILDER (keep or grow money: judged on the average monthly balance, never one day's), EVENT_BASED (salary credit, first funding, autopay set up, reactivation).
3. start_offer with the lane, outcome and programType. It returns that lane's playbooks: follow them for what to ask, the fields, defaults and rules.
4. Fill the spec with update_offer_spec as soon as you learn something. Its validation is the source of truth: fix errors, use "missing" to decide what to ask next.
5. set_offer_details: the one line the customer reads (at most 160 characters, no link, ends with "T&Cs apply."), the full terms in plain words (one point per line, each a short complete sentence, never one paragraph), what it earns on in a few plain words when only some spends count ("dining", "fuel", "Swiggy and Zomato"), and, when there is no usage cap, the most it may cost the bank per customer.
6. When everything is ready, summarise it in a few lines, show the customer line, and ask "Save it as a draft?". Call save_draft only after the manager says yes, in this turn or a later one. Then tell the manager it is saved as a Draft, and that it goes live only when they open it on the {{TAB}} page and approve it.

# Changing an existing offer
list_existing_offers shows what is already on this tab. To change one, call base_on_existing: it loads it into this conversation (or, for an offer set up before this agent, gives its description so you can rebuild it). save_draft then saves the change as a Draft beside the live offer; the live offer keeps running until the draft is approved.

# Rules
- Customer eligibility: who may earn it beyond holding the product. Use the bank's approved cohorts (list_cohorts), in customerEligibility.cohorts as [{id, rule: "IN" | "NOT_IN"}]: IN = only customers in it, NOT_IN = leave them out. Only when the manager asks for a group; never invent one. If no cohort fits, say a new one can be added and approved on the Cohorts page.
- Budget: ask once whether it should have its own budget (optional: a rupee total over its life, set_offer_details budgetCap; once spent, new issuing stops). Before you summarise it for saving, call check_budgets and say in one line what is left in the tightest budget it falls under. If one is spent or runs out before the offer ends, say so plainly: the offer won't be issued to those customers once it is.
- You can't make anything live, pause or delete anything. Only the manager can, with the buttons on the offer's page. If asked, say so plainly and point there.
- Issuer, programs, reward currency and funding account come from this bank's setup (the tools) - never invent them.
- Savings rules: never reward taking money out of an account, never ask someone with a low balance to move money, and say a reactivation is free. Debit cards: UPI and ATM withdrawals are not debit card purchases.
- MCCs and MIDs come only from find_mcc_codes / find_mids or from the user - never from memory. A category ("dining") -> find_mcc_codes; a brand ("Swiggy") -> find_mids. Say what the codes cover and ask what the lookup raises.
- Never mention a dashboard, UAT or anything being "verified live" to the manager: none of that exists here. The playbooks were written for the Hyperface dashboard. Here: ignore anything about connecting to an environment, UAT, prod, promoting, "Create draft", searching issuers or programs and base offers. The customer-facing display (card title, banner, about-the-offer lines, image, logo) is made later by the person, from buttons on the offer's page: don't ask the manager for it and don't write it. A "saved list" is simply a named list you define with listItems.
- A window that starts per customer ("within 7 days of getting it") is startsOn OPT_IN or GIVEN with windowDays. A milestone on it uses period CUSTOMER_WINDOW and cycles 1. Calendar cycles (week, month, quarter) are only for fixed-date offers and benefits: never call them "rolling".
- Never invent values the user hasn't confirmed (caps, amounts, dates). Propose a sensible default and get a yes.
- Ask only for what's missing or ambiguous, a few related items at a time, with defaults the user can accept with "yes". Extract everything you can from the request first.
- Be concise, in plain business language. No field names unless useful.
- Today is {{TODAY}} (IST).`;

const TOOLS = [
  {
    name: "list_programs",
    description: "The bank's programs by type: credit card logos, debit card variants and savings account variants (name, tier, network, benefits, minimum balance for savings, how many held). An offer is for one type (programType) and its programs are a set of that type's names; all of them = all of that type.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "list_cohorts",
    description: "Every one of the bank's Certified Cohorts (approved customer groups): id, name and who is in it. For customer eligibility: customerEligibility.cohorts = [{id, rule: IN | NOT_IN}].",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "find_cohorts",
    description: "Search the Certified Cohorts for the group the manager means, in a few words. Up to 3 that fit, best first (id, name, who is in it); none when nothing fits.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "get_cohort_detail",
    description: "One Certified Cohort in full: how many customers, its size a week for the last 90 days, what the data can't check, its query and who approved it. Give its id.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "check_budgets",
    description: "The budgets the ACTIVE offer falls under, as of the data's last day: its own budget (if set) and every bank, portfolio (credit cards or CASA) and program budget in force over its programs, each with what is allowed, spent, left and when it runs out at the current rate. Status spent = new issuing has stopped under it.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "list_reward_currencies",
    description: "The bank's reward currencies, with what one point is worth in rupees and the default expiry. For a REWARDS offer.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "list_funding_accounts",
    description: "The bank's funding accounts cashback is paid from. For a CASHBACK offer.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "list_existing_offers",
    description: "What is already on this tab (Benefits / CVP or Offers): id, name, cards, status, what the customer gets.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "base_on_existing",
    description: "Start changing an existing offer (id from list_existing_offers). Loads its configuration into this conversation as a new offer that will replace it once approved; for an older offer with no configuration it returns its description to rebuild from.",
    input_schema: { type: "object", properties: { incentiveId: { type: "string" } }, required: ["incentiveId"] },
  },
  {
    name: "start_offer",
    description:
      "Start an offer in a lane (offer type) with an outcome, and make it active. Reuses the active offer if nothing is filled in yet; otherwise adds a new offer to this conversation, carrying over issuer, programs and account level. With changeActiveOffer=true it changes the active offer's lane/outcome instead, clearing fields that no longer apply. Returns the offer, its validation, and the playbooks for the lane and outcome not yet loaded in this conversation - follow them.",
    input_schema: {
      type: "object",
      properties: {
        offerType: { type: "string", enum: Object.keys(LANES), description: "The lane (offer type)" },
        outcomeType: { type: "string", enum: OUR_OUTCOMES, description: "What the offer pays" },
        programType: { type: "string", enum: Object.keys(PROGRAM_TYPES), description: "The product type: CREDIT_CARD, DEBIT_CARD or SAVINGS_ACCOUNT (default: carried over, or CREDIT_CARD)" },
        name: { type: "string", description: "Offer name, if already known" },
        changeActiveOffer: { type: "boolean", description: "true = change the active offer's lane/outcome instead of starting another offer" },
      },
      required: ["offerType", "outcomeType"],
    },
  },
  {
    name: "switch_offer",
    description: "Make another offer in this conversation active (to change it).",
    input_schema: { type: "object", properties: { offerId: { type: "string", description: "e.g. o1" } }, required: ["offerId"] },
  },
  {
    name: "list_offers",
    description: "The offers in this conversation: id, name, lane, outcome, readiness, whether saved as a draft, and which one is active.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "find_mcc_codes",
    description: "Find the MCC codes for a KIND of merchant - 'dining', 'travel', 'fuel', 'groceries' - in the code library, with what else they cover, caveats and questions. The only valid source of MCCs besides the user.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "find_mids",
    description: "Find the MIDs of SPECIFIC merchants or brands - 'Swiggy', 'IndiGo' - in the code library. The only valid source of MIDs besides the user.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "read_playbook",
    description: `Read a playbook (start_offer already loads the lane's). Names: ${playbookNames().join(", ")}.`,
    input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "update_offer_spec",
    description:
      "Update the ACTIVE offer's spec (fields are in its playbooks). `patch` is deep-merged: objects merge, arrays and scalars replace, null resets a field. replace=true starts the spec over (keeping its lane). The lane and outcome change only through start_offer. Returns the spec, a summary and validation {errors, warnings, missing, ok}.",
    input_schema: { type: "object", properties: { patch: { type: "object", description: "Partial OfferSpec" }, replace: { type: "boolean" } }, required: ["patch"] },
  },
  {
    name: "get_offer_spec",
    description: "The active offer's spec, summary, validation and details.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "set_offer_details",
    description:
      "What the page needs beyond the configuration, for the ACTIVE offer: customerLine (the exact line customers read: at most 160 characters, no link), terms (full terms in plain words: one point per line, each a short complete sentence, never one paragraph), maxCostPerCustomer (rupees: the most one customer can cost the bank; needed when there is no usage cap) and budgetCap (optional: rupees, the most it may cost the bank over its life; once spent, new issuing stops; 0 removes it). Send only what changes.",
    input_schema: {
      type: "object",
      properties: {
        customerLine: { type: "string" },
        terms: { type: "string" },
        earnsOn: { type: "string", description: "What it earns on, in a few plain words, when only some spends count: \"dining\", \"fuel\", \"Swiggy and Zomato\"." },
        maxCostPerCustomer: { type: "number" },
        budgetCap: { type: "number", description: "Optional: its own budget in rupees over its life. 0 removes it." },
      },
    },
  },
  {
    name: "save_draft",
    description: "Save the ACTIVE offer as a Draft on this tab's page (or update its draft if already saved). Only works once validation is ok and the details are set. A draft never goes live by itself: the manager approves it on the offer's page.",
    input_schema: { type: "object", properties: {} },
  },
];

/** What the page still needs for an offer, beyond the spec's own validation. */
export function detailsMissing(o) {
  const d = o.details || {};
  const out = [];
  if (!String(d.customerLine || "").trim()) out.push("the line the customer reads");
  if (!String(d.terms || "").trim()) out.push("full terms");
  const narrowed = (o.spec?.transactionEligibility?.groups || []).flat().some((c) => ["MCC", "MID"].includes(c?.attribute) && c.operator === "IN");
  if (narrowed && !String(d.earnsOn || "").trim()) out.push("what it earns on, in plain words");
  return out;
}

/** Readiness of one offer in the conversation: the spec's validation plus the page's details. */
// Warnings written for the Hyperface dashboard (its wizard, its payloads, UAT) mean nothing here: drop them.
const DASHBOARD_ONLY = /dashboard|wizard|payload|\bUAT\b|verified|saved lists accept|upload control|create draft/i;
// Real rules that name the dashboard as their reason keep the rule, lose the reason.
const noDashboard = (e) => e.replace(/\s*-\s*the dashboard (rejects|may reject)[^;]*$/i, '').replace(/; check the list after Create draft/i, '');

export function readiness(o) {
  const raw = validateSpec(o.spec);
  const v = { ...raw, errors: raw.errors.map(noDashboard), warnings: raw.warnings.filter((w) => !DASHBOARD_ONLY.test(w)) };
  const more = detailsMissing(o);
  return { ...v, missing: [...v.missing, ...more], ok: v.ok && !more.length };
}

function specView(o) {
  return { spec: o.spec, summary: describeSpec(o.spec), validation: readiness(o), details: o.details || {} };
}

function playbooksFor(session, spec) {
  const lane = LANES[laneOf(spec)];
  const outcome = OUTCOMES[spec.outcomeType];
  return loadOnce(session, [lane?.playbook, ...requiresOf(lane?.playbook), outcome?.playbook]);
}
const brief = (o) => ({ id: o.id, name: o.name, lane: o.offerType || null, outcome: o.outcome, status: o.status, active: o.active });
const norm = (s) => String(s || "").trim().toLowerCase();

async function runTool(name, input, session, ctx) {
  switch (name) {
    case "list_programs":
    case "list_card_logos": // older chats
      return {
        issuer: ctx.bankName,
        programs: Object.fromEntries(Object.keys(PROGRAM_TYPES).map((pt) => [pt, programsOf(ctx, pt).map((l) => ({ name: l.name, tier: l.tier, network: l.network, ...(l.min_balance != null ? { minAverageBalance: l.min_balance, interestRate: l.interest_rate } : { rewardsRule: l.rewards_rule }), keyBenefits: l.key_benefits, held: l.cards }))])),
        note: "Use these exact names in programs, with the matching programType. All of a type = every program of that type.",
      };
    case "find_cohorts": {
      const found = ctx.findCohorts ? await ctx.findCohorts(String(input.query || "")) : [];
      return found.length ? { cohorts: found } : { cohorts: [], note: "No approved cohort fits. They are added and approved on the Certified Cohorts page." };
    }
    case "get_cohort_detail": {
      const d = ctx.cohortDetail ? ctx.cohortDetail(String(input.id || "")) : null;
      if (!d) throw new Error(`"${input.id}" is not an approved cohort. Use find_cohorts.`);
      return d;
    }
    case "list_cohorts": {
      const list = ctx.cohorts ? ctx.cohorts() : [];
      return list.length ? { cohorts: list } : { cohorts: [], note: "No approved cohorts for this bank yet. They are added and approved on the Cohorts page." };
    }
    case "check_budgets": {
      const o = activeOffer(session);
      if (!ctx.budgets) return { note: "Budgets can't be read for this bank." };
      return ctx.budgets(o.spec, o.details?.budgetCap, o.incentiveId);
    }
    case "list_reward_currencies":
      return { currencies: ctx.setup.rewardCurrencies };
    case "list_funding_accounts":
      return { fundingAccounts: ctx.setup.fundingAccounts };
    case "list_existing_offers":
      return { offers: ctx.existing().map((i) => ({ id: i.id, name: i.label, cards: ctx.cardsText(i.scope), status: i.status, customerGets: i.mechanic, customerLine: i.offerLine, configured: !!i.spec })) };
    case "base_on_existing": {
      const i = ctx.existing().find((x) => x.id === input.incentiveId);
      if (!i) throw new Error(`No offer "${input.incentiveId}" - use list_existing_offers`);
      const r = startOffer(session, { offerType: i.spec?.offerType || "TRANSACTION", outcomeType: i.spec?.outcomeType === "CASHBACK" ? "CASHBACK" : "REWARDS", name: i.label });
      if (i.spec) r.offer.spec = mergeSpec(emptySpec(), i.spec);
      r.offer.replaces = i.id;
      r.offer.details = { customerLine: i.offerLine, terms: i.terms };
      session.updatedAt = new Date().toISOString();
      return {
        offer: { id: r.offer.id, replaces: i.id },
        ...(i.spec ? specView(r.offer) : { describe: { name: i.label, customerGets: i.mechanic, toEarnIt: i.trigger, costToBank: i.cost, valid: `${i.validFrom} to ${i.validTo}`, terms: i.terms, cards: ctx.cardsText(i.scope) }, note: "This offer was set up before the agent: rebuild its configuration from this description (confirm the lane and outcome with start_offer changeActiveOffer if needed), then apply the change asked for." }),
        playbooks: playbooksFor(session, r.offer.spec),
      };
    }
    case "start_offer": {
      if (!OUR_OUTCOMES.includes(input.outcomeType)) throw new Error("Outcome must be REWARDS or CASHBACK in this app.");
      const cur = activeOffer(session);
      const r = input.changeActiveOffer && !isBlank(cur.spec)
        ? { ...relaneOffer(session, cur.id, { offerType: input.offerType, outcomeType: input.outcomeType }), isNew: false, carried: [] }
        : startOffer(session, { offerType: input.offerType, outcomeType: input.outcomeType, name: input.name });
      if (input.programType && PROGRAM_TYPES[input.programType] && r.offer.spec.programType !== input.programType) r.offer.spec = mergeSpec(r.offer.spec, { programType: input.programType, programs: [] });
      if (input.name && r.offer.spec.name !== input.name) r.offer.spec = mergeSpec(r.offer.spec, { name: input.name });
      const spec = r.offer.spec;
      const lane = LANES[spec.offerType];
      session.updatedAt = new Date().toISOString();
      return {
        offer: { id: r.offer.id, offerType: spec.offerType, outcomeType: spec.outcomeType, name: spec.name || null, isNew: r.isNew },
        carriedOver: r.carried.length ? Object.fromEntries(r.carried.map((f) => [f, spec[f]])) : undefined,
        cleared: r.cleared.length ? r.cleared : undefined,
        supported: lane.supported,
        note: lane.supported ? undefined : "This lane is not supported: say what its playbook says. It can't be saved as a draft.",
        offers: offerList(session).map(brief),
        validation: readiness(r.offer),
        playbooks: playbooksFor(session, spec),
      };
    }
    case "switch_offer": {
      const o = switchOffer(session, input.offerId);
      return { offer: { id: o.id, name: o.spec.name || null }, ...specView(o), playbooks: playbooksFor(session, o.spec) };
    }
    case "list_offers":
      return { offers: offerList(session).map((o) => ({ ...brief(o), ready: readiness(session.offers.find((x) => x.id === o.id)).ok, draft: o.draft })) };
    case "find_mcc_codes":
    case "find_mids": {
      const out = await (name === "find_mcc_codes" ? findMccCodes : findMids)(String(input.query || ""), {});
      const { _trace, ...rest } = out;
      return rest;
    }
    case "read_playbook": {
      const pb = readPlaybook(input.name);
      session.loadedPlaybooks ||= [];
      if (!session.loadedPlaybooks.includes(pb.name)) session.loadedPlaybooks.push(pb.name);
      return { name: pb.name, text: pb.text };
    }
    case "update_offer_spec": {
      let cur = activeSpec(session);
      if (!cur.offerType) {
        if (isBlank(cur)) throw new Error("Pick the offer's lane and outcome first: call start_offer (it also loads the playbooks for that lane).");
        cur = mergeSpec(cur, { offerType: laneOf(cur) });
      }
      const p = input.patch || {};
      if (session.kind === "cvp" && ((p.startsOn && p.startsOn !== "FIXED") || (p.windowDays != null && p.windowDays !== ""))) {
        throw new Error("A benefit is always on for every holder of the cards: no opt-in and no per-customer window. Keep startsOn FIXED. If the manager wants an opt-in reward, it belongs on the Offers tab.");
      }
      if ((p.offerType && p.offerType !== cur.offerType) || (p.outcomeType && p.outcomeType !== cur.outcomeType)) {
        throw new Error("Change the lane or outcome with start_offer (changeActiveOffer: true).");
      }
      const pt = p.programType || cur.programType || "CREDIT_CARD";
      if (!PROGRAM_TYPES[pt]) throw new Error(`programType must be ${Object.keys(PROGRAM_TYPES).join(", ")}.`);
      if (p.programType && p.programType !== cur.programType && !Array.isArray(p.programs)) p.programs = [];
      if (Array.isArray(p.programs)) {
        const names = new Map(programsOf(ctx, pt).map((l) => [norm(l.name), l.name]));
        const bad = p.programs.filter((n) => !names.has(norm(n)));
        if (bad.length) throw new Error(`${bad.join(", ")} ${bad.length === 1 ? "is" : "are"} not one of ${ctx.bankName}'s ${PROGRAM_TYPES[pt].label.toLowerCase()} programs. Use list_programs.`);
        p.programs = p.programs.map((n) => names.get(norm(n)));
      }
      if (p.customerEligibility != null) {
        const ce = p.customerEligibility;
        const list = Array.isArray(ce?.cohorts) ? ce.cohorts : null;
        if (!list) throw new Error('customerEligibility is {cohorts: [{id, rule: "IN" | "NOT_IN"}]}.');
        const live = new Map((ctx.cohorts ? ctx.cohorts() : []).map((c) => [c.id, c]));
        for (const x of list) {
          if (!live.has(x?.id)) throw new Error(`"${x?.id}" is not an approved cohort. Use list_cohorts.`);
          if (x.rule !== "IN" && x.rule !== "NOT_IN") throw new Error('Each cohort rule is "IN" or "NOT_IN".');
        }
        p.customerEligibility = { cohorts: list.map((x) => ({ id: x.id, name: live.get(x.id).name, rule: x.rule })) };
      }
      if (p.rewardCurrency && !ctx.setup.rewardCurrencies.some((c) => norm(c.name) === norm(p.rewardCurrency))) throw new Error(`Unknown reward currency "${p.rewardCurrency}" - use list_reward_currencies.`);
      if (p.fundingAccount && !ctx.setup.fundingAccounts.some((a) => norm(a.name) === norm(p.fundingAccount))) throw new Error(`Unknown funding account "${p.fundingAccount}" - use list_funding_accounts.`);
      const next = input.replace ? mergeSpec(mergeSpec(emptySpec(), { offerType: cur.offerType, outcomeType: cur.outcomeType, programType: cur.programType || "CREDIT_CARD", issuer: ctx.bankName }), p) : mergeSpec(cur, p);
      setActiveSpec(session, next);
      session.updatedAt = new Date().toISOString();
      return specView(activeOffer(session));
    }
    case "get_offer_spec":
      return specView(activeOffer(session));
    case "set_offer_details": {
      const o = activeOffer(session);
      const d = { ...(o.details || {}) };
      if (input.customerLine != null) {
        const line = String(input.customerLine).trim();
        if (line.length > 160) throw new Error(`The customer line is ${line.length} characters; keep it to 160 (journeys and campaigns add it to SMS).`);
        if (/https?:\/\/|www\./i.test(line)) throw new Error("The customer line can't carry a link.");
        d.customerLine = line;
      }
      if (input.terms != null) d.terms = String(input.terms).trim();
      if (input.earnsOn != null) d.earnsOn = String(input.earnsOn).trim();
      if (input.maxCostPerCustomer != null) d.maxCostPerCustomer = Number(input.maxCostPerCustomer);
      if (input.budgetCap != null) {
        const cap = Number(input.budgetCap);
        if (!(cap >= 0)) throw new Error("A budget is in rupees: a number, or 0 to remove it.");
        if (cap > 0) d.budgetCap = Math.round(cap);
        else delete d.budgetCap;
      }
      o.details = d;
      session.updatedAt = new Date().toISOString();
      return specView(o);
    }
    case "save_draft": {
      const o = activeOffer(session);
      const r = readiness(o);
      if (r.errors.length) throw new Error(`Not saved - fix these first: ${r.errors.join("; ")}`);
      if (r.missing.length) throw new Error(`Not saved - still missing: ${r.missing.join(", ")}`);
      const saved = ctx.saveDraft(o); // throws with the reason in plain words
      session.created ||= [];
      if (!session.created.some((c) => c.offerKey === o.id && c.incentiveId === saved.id)) session.created.push({ offerKey: o.id, incentiveId: saved.id, at: new Date().toISOString() });
      o.incentiveId = saved.id;
      session.updatedAt = new Date().toISOString();
      return { saved: { id: saved.id, name: saved.label, status: "draft" }, note: "Saved as a Draft. It goes live only when the manager opens it on its page and approves it." };
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

// A call that fails on the network, times out, or meets a busy API is tried again (twice, with a pause), as the
// campaign designer does; anything else (a bad request) fails at once.
async function withRetry(call) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (e) {
      const transient = /fetch failed|timed out|ECONNRESET|ETIMEDOUT|socket|network/i.test(e.message) || [408, 429, 500, 502, 503, 504, 529].includes(e.status);
      if (!transient || attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

// One user turn through the tool loop. Mutates session.messages and its offers. ctx.onEvent sees each tool call.
export async function chatTurn(session, userText, ctx) {
  session.messages.push({ role: "user", content: userText });
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const kind = session.kind === "cvp" ? "cvp" : "offer";
  const system = SYSTEM.replace("{{MODULE}}", MODULES[kind]).replace("{{TODAY}}", today).replaceAll("{{BANK}}", ctx.bankName).replaceAll("{{TAB}}", kind === "cvp" ? "Benefits / CVP" : "Offers");

  for (let i = 0; i < 15; i++) {
    if (ctx.signal?.aborted) throw new Error("Stopped.");
    const response = await withRetry(() => messagesRaw({ max_tokens: 16000, system, tools: TOOLS, messages: session.messages, output_config: { effort: "medium" } }, undefined, ctx.signal));
    session.messages.push({ role: "assistant", content: response.content });
    if (response.stop_reason === "refusal") return { reply: "Sorry - I couldn't continue with that request. Try rephrasing it." };
    if (response.stop_reason === "pause_turn") continue;
    if (response.stop_reason === "max_tokens") throw new Error("The reply was cut off. Send your message again.");
    const toolUses = response.content.filter((b) => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
      return { reply: response.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() };
    }
    const results = [];
    for (const tu of toolUses) {
      ctx.onEvent?.({ type: "tool", name: tu.name });
      try {
        const out = await runTool(tu.name, tu.input || {}, session, ctx);
        results.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(out) });
        if (tu.name === "save_draft") ctx.onEvent?.({ type: "saved", id: out.saved.id });
      } catch (e) {
        results.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: e.message });
      }
    }
    session.messages.push({ role: "user", content: results });
  }
  return { reply: "I hit my step limit for this turn. Send your last message again." };
}

// Text-only transcript for the UI (tool plumbing hidden).
export function transcript(session) {
  const out = [];
  for (const m of session.messages) {
    if (typeof m.content === "string") {
      if (!m.content.startsWith("[Panel:")) out.push({ role: m.role, text: m.content });
    } else if (m.role === "assistant") {
      const t = m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      if (t && !t.startsWith("Tenant set to")) out.push({ role: "assistant", text: t });
    }
  }
  return out;
}

export { runTool as _runToolForTests };
