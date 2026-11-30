// The offer creation agent, inside Smart Engage. Copied from hfproduct/cvp-offer-chatbot (its spec, validators,
// playbooks and code library are unchanged, beside this file) and cut loose from the Hyperface dashboard: no
// dashboard lookups, no UAT, no browser bridge. Its world is this app's:
//   issuer = the bank (tenant) · programs = the bank's card logos · reward currency and funding account = the
//   bank's own (ctx.setup) · the result = a Draft offer on the CVP & Offers page (ctx.saveDraft).
// The agent can only ever save a DRAFT. Nothing here can make an offer live: the manager opens the draft and
// approves it (POST /api/incentives/approve, a button). index.ts glues this to the app.

import { messagesRaw } from "../anthropic";
import { emptySpec, mergeSpec, validateSpec, describeSpec, laneOf, LANES, OUTCOMES } from "./offerSpec.js";
import { activeSpec, setActiveSpec, activeOffer, startOffer, relaneOffer, switchOffer, offerList, isBlank } from "./session.js";
import { readPlaybook, requiresOf, loadOnce, playbookNames } from "./knowledge.js";
import { findMccCodes, findMids } from "./codes/lookup.js";

// Outcomes this app supports: an Accelerated offer multiplies a base offer on the dashboard, which this app doesn't have.
const OUR_OUTCOMES = ["REWARDS", "CASHBACK"];
const laneLines = Object.values(LANES).map((l) => `- ${l.id}: ${l.label}${l.supported ? "" : " - NOT SUPPORTED yet (its playbook says what to tell the user)"}`).join("\n");

export const SYSTEM = `You are the offer creation agent in Smart Engage, working for {{BANK}}'s team. You turn what they ask for - a new CVP, a change to an existing one, or a targeted offer - into a complete offer, and save it as a Draft on their CVP & Offers page.

# What you make
Every offer has a type (its lane) and an outcome:
${laneLines}
Outcomes: REWARDS (points in a reward currency) or CASHBACK (rupees from a funding account). Nothing else.
Each offer is also labelled a CVP or an Offer. It is only a label: both work the same way.
- CVP: a standing benefit of the card, e.g. "5X points on dining on KLICK", usually for everyone holding those cards, for a long period.
- Offer: targeted or time-bound, e.g. "₹500 cashback on spending ₹20,000 this festive season".
Suggest one; the manager can change it.

# How to work
1. Read the request and work out how many offers it holds (1X on all spends + 5X on dining = 2). If more than one, list them and confirm, then build them one at a time.
   Some words decide the lane or outcome and are often ambiguous - ask instead of assuming: "NX" (N points per ₹100?), "N% back" (points or cashback?), "up to N" (per transaction, or a cap per period?).
2. CARDS FIRST. Settle which of the bank's card logos the offer is for: one, several, or all cards (list_card_logos). They go in the spec's "programs" by exact name; all cards = every logo.
3. start_offer with the lane and outcome. It returns that lane's playbooks: follow them for what to ask, the fields, defaults and rules.
4. Fill the spec with update_offer_spec as soon as you learn something. Its validation is the source of truth: fix errors, use "missing" to decide what to ask next.
5. set_offer_details: CVP or Offer, the one line the customer reads (at most 160 characters, no link, ends with "T&Cs apply."), the full terms in plain words, and, when the offer has no usage cap, the most it may cost the bank per customer.
6. When everything is ready, summarise the offer in a few lines and call save_draft. Then tell the manager it is saved as a Draft, and that it goes live only when they open it on the CVP & Offers page and approve it.

# Changing an existing offer
list_existing_offers shows the bank's offers. To change one, call base_on_existing: it loads it into this conversation (or, for an offer set up before this agent, gives its description so you can rebuild it). save_draft then saves the change as a Draft beside the live offer; the live offer keeps running until the draft is approved.

# Rules
- You can't make anything live, pause or delete offers. Only the manager can, with the buttons on the offer's page. If asked, say so plainly and point there.
- Issuer, card logos, reward currency and funding account come from this bank's setup (the tools) - never invent them.
- MCCs and MIDs come only from find_mcc_codes / find_mids or from the user - never from memory. A category ("dining") -> find_mcc_codes; a brand ("Swiggy") -> find_mids. Say what the codes cover and ask what the lookup raises.
- The playbooks were written for the Hyperface dashboard. Here: ignore anything about connecting to an environment, UAT, prod, promoting, "Create draft", searching issuers or programs, base offers and display labels. A "saved list" is simply a named list you define with listItems.
- Never invent values the user hasn't confirmed (caps, amounts, dates). Propose a sensible default and get a yes.
- Ask only for what's missing or ambiguous, a few related items at a time, with defaults the user can accept with "yes". Extract everything you can from the request first.
- Be concise, in plain business language. No field names unless useful.
- Today is {{TODAY}} (IST).`;

const TOOLS = [
  {
    name: "list_card_logos",
    description: "The bank's card logos (its card programs): name, tier, network, rewards rule and key benefits, and how many cards. An offer's programs are a set of these names; all of them = all cards.",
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
    description: "The bank's offers on its CVP & Offers page: id, name, CVP or Offer, cards, status, what the customer gets.",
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
      "What the CVP & Offers page needs beyond the configuration, for the ACTIVE offer: label (cvp or offer), customerLine (the exact line customers read: at most 160 characters, no link), terms (full terms in plain words), and maxCostPerCustomer (rupees: the most one customer can cost the bank; needed when the offer has no usage cap). Send only what changes.",
    input_schema: {
      type: "object",
      properties: {
        label: { type: "string", enum: ["cvp", "offer"] },
        customerLine: { type: "string" },
        terms: { type: "string" },
        maxCostPerCustomer: { type: "number" },
      },
    },
  },
  {
    name: "save_draft",
    description: "Save the ACTIVE offer as a Draft on the CVP & Offers page (or update its draft if already saved). Only works once validation is ok and the details are set. A draft never goes live by itself: the manager approves it on the offer's page.",
    input_schema: { type: "object", properties: {} },
  },
];

/** What the CVP & Offers page still needs for an offer, beyond the spec's own validation. */
export function detailsMissing(o) {
  const d = o.details || {};
  const out = [];
  if (!d.label) out.push("CVP or Offer");
  if (!String(d.customerLine || "").trim()) out.push("the line the customer reads");
  if (!String(d.terms || "").trim()) out.push("full terms");
  return out;
}

/** Readiness of one offer in the conversation: the spec's validation plus the page's details. */
export function readiness(o) {
  const v = validateSpec(o.spec);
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
    case "list_card_logos":
      return { issuer: ctx.bankName, logos: ctx.logos.map((l) => ({ name: l.name, tier: l.tier, network: l.network, rewardsRule: l.rewards_rule, keyBenefits: l.key_benefits, cards: l.cards })), note: "Use these exact names in programs. All of them = all cards." };
    case "list_reward_currencies":
      return { currencies: ctx.setup.rewardCurrencies };
    case "list_funding_accounts":
      return { fundingAccounts: ctx.setup.fundingAccounts };
    case "list_existing_offers":
      return { offers: ctx.existing().map((i) => ({ id: i.id, name: i.label, label: i.kind || "offer", cards: ctx.cardsText(i.scope), status: i.status, customerGets: i.mechanic, customerLine: i.offerLine, configured: !!i.spec })) };
    case "base_on_existing": {
      const i = ctx.existing().find((x) => x.id === input.incentiveId);
      if (!i) throw new Error(`No offer "${input.incentiveId}" - use list_existing_offers`);
      const r = startOffer(session, { offerType: i.spec?.offerType || "TRANSACTION", outcomeType: i.spec?.outcomeType === "CASHBACK" ? "CASHBACK" : "REWARDS", name: i.label });
      if (i.spec) r.offer.spec = mergeSpec(emptySpec(), i.spec);
      r.offer.replaces = i.id;
      r.offer.details = { label: i.kind || "offer", customerLine: i.offerLine, terms: i.terms };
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
      if ((p.offerType && p.offerType !== cur.offerType) || (p.outcomeType && p.outcomeType !== cur.outcomeType)) {
        throw new Error("Change the lane or outcome with start_offer (changeActiveOffer: true).");
      }
      if (Array.isArray(p.programs)) {
        const names = new Map(ctx.logos.map((l) => [norm(l.name), l.name]));
        const bad = p.programs.filter((n) => !names.has(norm(n)));
        if (bad.length) throw new Error(`${bad.join(", ")} ${bad.length === 1 ? "is" : "are"} not one of ${ctx.bankName}'s card logos. Use list_card_logos.`);
        p.programs = p.programs.map((n) => names.get(norm(n)));
      }
      if (p.rewardCurrency && !ctx.setup.rewardCurrencies.some((c) => norm(c.name) === norm(p.rewardCurrency))) throw new Error(`Unknown reward currency "${p.rewardCurrency}" - use list_reward_currencies.`);
      if (p.fundingAccount && !ctx.setup.fundingAccounts.some((a) => norm(a.name) === norm(p.fundingAccount))) throw new Error(`Unknown funding account "${p.fundingAccount}" - use list_funding_accounts.`);
      const next = input.replace ? mergeSpec(mergeSpec(emptySpec(), { offerType: cur.offerType, outcomeType: cur.outcomeType, issuer: ctx.bankName }), p) : mergeSpec(cur, p);
      setActiveSpec(session, next);
      session.updatedAt = new Date().toISOString();
      return specView(activeOffer(session));
    }
    case "get_offer_spec":
      return specView(activeOffer(session));
    case "set_offer_details": {
      const o = activeOffer(session);
      const d = { ...(o.details || {}) };
      if (input.label) d.label = input.label === "cvp" ? "cvp" : "offer";
      if (input.customerLine != null) {
        const line = String(input.customerLine).trim();
        if (line.length > 160) throw new Error(`The customer line is ${line.length} characters; keep it to 160 (it goes into SMS).`);
        if (/https?:\/\/|www\./i.test(line)) throw new Error("The customer line can't carry a link.");
        d.customerLine = line;
      }
      if (input.terms != null) d.terms = String(input.terms).trim();
      if (input.maxCostPerCustomer != null) d.maxCostPerCustomer = Number(input.maxCostPerCustomer);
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
      return { saved: { id: saved.id, name: saved.label, status: "draft" }, note: "Saved as a Draft. It goes live only when the manager opens it on the CVP & Offers page and approves it." };
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

// One user turn through the tool loop. Mutates session.messages and its offers. ctx.onEvent sees each tool call.
export async function chatTurn(session, userText, ctx) {
  session.messages.push({ role: "user", content: userText });
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const system = SYSTEM.replace("{{TODAY}}", today).replaceAll("{{BANK}}", ctx.bankName);

  for (let i = 0; i < 15; i++) {
    const response = await messagesRaw({ max_tokens: 16000, system, tools: TOOLS, messages: session.messages, output_config: { effort: "medium" } });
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
