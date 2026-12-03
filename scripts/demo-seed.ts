// Yes Bank's demo set (Nimit, 2026-12-03): every Engage and Create tab filled by the real agents, as a manager would,
// about 90% live. COSTS MONEY: offer agent chats and designer runs (approved: ~₹5,000-6,000 for the core set).
// Re-runnable: an item whose name is already there is skipped. Run on the local server's data, then copy the data.
//   npx vite-node scripts/demo-seed.ts wipe        # back up first! removes Yes Bank journeys, campaigns, offers, benefits
//   npx vite-node scripts/demo-seed.ts offers      # benefits and offers through the offer agent, then approval
//   npx vite-node scripts/demo-seed.ts designs [n] # journeys and campaigns through the designer (n at a time, default 2)
//   npx vite-node scripts/demo-seed.ts chats       # one example chat per page agent (dashboards on the four Engage/Create pages)
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { campaignDir, listCampaigns, loadStores } from '../server/campaignFiles';
import { approvalsDir, decide, syncApprovals } from '../server/approvals';
import { approveIncentive, incentivesDir, incentivesFor } from '../server/incentives';
import { chatsDir, offerTurn } from '../server/offerAgent/index';
import { callTool } from '../server/mcp/tools';
import { isRunning, waitForTurn } from '../server/mcp/runner';
import { resolveTenant } from '../server/tenants';
import { analystTurn } from '../server/analyst/agent';
import { ensureResults } from '../server/results/simulate';

const T = 'TEN-YES';
const tenant = resolveTenant(T)!;
const BY = 'Ops demo';
const caller = { label: 'Demo set', tenantId: T, appUrl: 'http://localhost:5174/smartengage/v2' };

// ---------- the roster ----------
type OfferBrief = { name: string; kind: 'cvp' | 'offer'; lane: string; brief: string; live: boolean };
const DATES = 'Valid from 1 December 2026 to 31 March 2027.';
const OFFERS: OfferBrief[] = [
  { name: 'ACE bill payments 5% cashback', kind: 'cvp', lane: 'Earn rates', live: true, brief: `For YES BANK ACE cardholders: 5% cashback on utility and bill payments made with the card, capped at ₹500 a month. Always on.` },
  { name: 'MARQUEE travel and dining 4X', kind: 'cvp', lane: 'Earn rates', live: true, brief: `For YES BANK MARQUEE cardholders: 4X reward points on travel and dining spends. Give it its own budget of ₹25 lakh.` },
  { name: 'ELITE+ quarterly milestone', kind: 'cvp', lane: 'Spend milestones', live: true, brief: `For YES BANK ELITE+ cardholders: spend ₹1 lakh in a calendar quarter and get 2,000 bonus reward points. Once a quarter.` },
  { name: 'RESERV annual fee waiver', kind: 'cvp', lane: 'Spend milestones', live: true, brief: `For YES BANK RESERV cardholders: the ₹2,499 annual fee is waived (paid back as ₹2,499 cashback) when card spend in the card year reaches ₹3 lakh. Funded from the YES BANK Cashback Pool.` },
  { name: 'Savings balance reward', kind: 'cvp', lane: 'Balance rewards', live: true, brief: `For all savings account holders: ₹100 a quarter when the average monthly balance over the quarter is ₹1 lakh or more.` },
  { name: 'Debit online 1% back', kind: 'cvp', lane: 'Earn rates', live: false, brief: `For all debit cards: 1% cashback on online purchases, capped at ₹200 a month.` },
  // The full engine (Nimit, 2026-12-03): MCC and MID lists together, exclusions, minimum amounts, slabs, cohorts.
  { name: 'Weekend dining 2-tier cashback', kind: 'cvp', lane: 'Earn rates', live: true, brief: `For YES BANK ELITE+ and RESERV cardholders: cashback on dining, either restaurant MCCs or Swiggy and Zomato (by merchant ID), on transactions of ₹500 or more, excluding fuel and wallet loads. 5% on the first ₹5,000 of eligible spend in a month and 10% above that (slabs), capped at ₹1,000 a month. Not for the High spenders cohort. Own budget ₹15 lakh.` },
  { name: 'Frequent traveller milestone tiers', kind: 'offer', lane: 'Milestone Offers', live: true, brief: `Only for the Frequent travellers cohort, on every credit card: spend on airlines and hotels (travel MCCs) within 60 days of getting it. Spend ₹50,000 and get ₹500 cashback; spend ₹1 lakh and get ₹1,500 cashback (two tiers). Once per customer. ${DATES}` },
  { name: 'Online shopping 5% (no wallets)', kind: 'offer', lane: 'Transaction Offers', live: true, brief: `For all credit cards: 5% cashback on online shopping with Amazon and Flipkart (by merchant ID) or e-commerce MCCs, on transactions of ₹1,000 or more, excluding wallet loads, gift cards and EMI transactions. Up to ₹300 a month and ₹1,500 over the offer. Not for the Online shoppers without EMI cohort, who get their own campaign. ${DATES}` },
  // Balance (Nimit, 2026-12-03): "I don't want to come across as credit card skewed": CASA matches cards on every tab.
  { name: 'Pro Plus bonus interest', kind: 'cvp', lane: 'Balance rewards', live: true, brief: `For YES BANK Savings Pro Plus accounts: 0.5% a year bonus interest on the part of the average monthly balance above ₹2 lakh, paid quarterly, capped at ₹1,500 a quarter.` },
  { name: 'SMART Salary monthly ₹200', kind: 'cvp', lane: 'Balance rewards', live: true, brief: `For YES BANK SMART Salary accounts: ₹200 cashback every month the salary is credited to the account and the average monthly balance stays at ₹25,000 or more.` },
  { name: 'Debit Mastercard spend ₹25,000', kind: 'cvp', lane: 'Spend milestones', live: true, brief: `For YES BANK Mastercard World Debit cards: spend ₹25,000 on the debit card in a calendar month and get ₹250 cashback. Once a month. UPI and ATM withdrawals do not count.` },
  { name: 'Debit Signature lounge visits', kind: 'cvp', lane: 'Spend milestones', live: true, brief: `For YES BANK Visa Signature Debit cards: spend ₹15,000 on the debit card in a quarter to unlock 2 complimentary domestic airport lounge visits for the next quarter. Shown to the customer; posted as 2 lounge passes worth ₹1,000 each.` },
  { name: 'Debit groceries 5%', kind: 'offer', lane: 'Transaction Offers', live: true, brief: `For all debit cards: 5% cashback on grocery purchases (grocery MCCs) of ₹500 or more, up to ₹100 a month. ${DATES}` },
  { name: 'Debit first online ₹100', kind: 'offer', lane: 'Milestone Offers', live: true, brief: `Given by a journey to debit cardholders who have never shopped online with the card: ₹100 cashback on the first online purchase of ₹1,000 or more within 30 days of getting it. Once per customer. ${DATES}` },
  { name: 'Debit fuel 10%', kind: 'offer', lane: 'Transaction Offers', live: true, brief: `For all debit cards: 10% cashback on fuel purchases (fuel MCCs) of ₹400 or more, up to ₹150 a month. ${DATES}` },
  { name: 'KLICK food delivery 10%', kind: 'offer', lane: 'Transaction Offers', live: true, brief: `10% cashback on Swiggy and Zomato with YES BANK KLICK, up to ₹150 a month. ${DATES}` },
  { name: 'Diwali electronics 5X', kind: 'offer', lane: 'Transaction Offers', live: true, brief: `5X reward points on electronics purchases for every credit card, for the festive season. Give it its own budget of ₹20 lakh. ${DATES}` },
  { name: 'Spend ₹25,000, get ₹500', kind: 'offer', lane: 'Milestone Offers', live: true, brief: `Opt-in offer for all credit cards: spend ₹25,000 within 30 days of opting in and get a ₹500 shopping voucher. Once per customer. ${DATES}` },
  { name: 'New card first ₹5,000', kind: 'offer', lane: 'Milestone Offers', live: true, brief: `Given by a journey to new credit cardholders: spend ₹5,000 within 30 days of getting it and earn 1,000 bonus points. Once per customer. ${DATES}` },
  { name: 'Dormant win-back ₹300', kind: 'offer', lane: 'Milestone Offers', live: true, brief: `Only for the Dormant cardholders cohort, on every credit card: spend ₹10,000 within 30 days of getting it and get ₹300 cashback. Once per customer. ${DATES}` },
  { name: 'Grow your balance ₹250', kind: 'offer', lane: 'Balance Builder', live: true, brief: `For all savings accounts: grow your average balance by ₹50,000 over the quarter and get ₹250. Once per customer. ${DATES}` },
  { name: 'First deposit ₹150', kind: 'offer', lane: 'Balance Builder', live: true, brief: `For new savings accounts: deposit ₹10,000 or more within 15 days of getting it and get ₹150. Once per customer. ${DATES}` },
  { name: 'Salary credit ₹250', kind: 'offer', lane: 'Single Event Offers', live: true, brief: `For all savings accounts: get ₹250 when your first salary is credited to the account. Once per customer. ${DATES}` },
  { name: 'Autopay ₹100', kind: 'offer', lane: 'Single Event Offers', live: true, brief: `For all savings accounts: get ₹100 cashback when you set up your first autopay mandate. Once per customer. ${DATES}` },
  { name: 'Debit first purchase ₹50', kind: 'offer', lane: 'Transaction Offers', live: false, brief: `For all debit cards: ₹50 cashback on the first purchase of ₹500 or more, for the New cardholders cohort but not the High spenders cohort. Once per customer. ${DATES}` },
];

type DesignBrief = { kind: 'flow' | 'campaign'; intent: string; scope?: string[]; productId?: string; brief: string; live: boolean };
const DESIGNS: DesignBrief[] = [
  // Journeys
  { kind: 'flow', intent: 'activation', scope: ['yes_ace'], live: true, brief: 'Always on for every new ACE cardholder: get them to make a first purchase within 30 days of issue. Success is a first transaction within 30 days. WhatsApp first, SMS fallback, at most 3 messages each. Use the new-card first spend offer if it fits.' },
  { kind: 'flow', intent: 'usage', scope: ['yes_elite_plus', 'yes_ace'], live: true, brief: 'Always on for ELITE+ and ACE cardholders who spend under ₹5,000 a month: build a monthly spend habit. Success is ₹10,000 or more spend in a month. At most 3 messages a month. Budget ₹2 lakh a month for offers.' },
  { kind: 'flow', intent: 'reactivate_card', scope: ['all'], live: true, brief: 'Always on for the Dormant cardholders cohort (use it as the group), plus cardholders who used to transact every month but have not transacted in 60 days. Get them to transact again within 30 days of joining. WhatsApp and SMS, at most 3 messages each. Use the dormant win-back offer.' },
  { kind: 'flow', intent: 'churn', scope: ['yes_klick'], live: true, brief: 'Always on for KLICK cardholders whose monthly spend has dropped by more than half against their last 3 months: keep them spending. Success is spend back to their usual level within 45 days. At most 3 messages each.' },
  { kind: 'flow', intent: 'emi', scope: ['all'], live: true, brief: 'Always on, started by the Transaction event filtered to a domestic purchase of ₹10,000 or more that is not already an EMI: nudge them to convert it to an EMI within 7 days. If they open EMI Offers Viewed or abandon an EMI conversion (EMI Conversion Abandoned), follow up on that. Success is an EMI conversion within 14 days. At most 2 messages each.' },
  { kind: 'flow', intent: 'first_funding', live: true, brief: 'Always on for newly opened savings accounts with no deposit yet: get a first deposit of ₹10,000 or more within 15 days. If they drop out of video KYC (Video KYC Dropped), help them finish it first. Success is the first deposit within 15 days. WhatsApp first, at most 3 messages each. Use the first deposit offer.' },
  { kind: 'flow', intent: 'salary', live: true, brief: 'Always on for savings customers with no salary credit (leave out the Salary customers cohort) who receive regular large transfers in: make this their salary account. Success is a salary credit within 60 days. At most 3 messages each. Use the salary credit offer.' },
  { kind: 'flow', intent: 'deposits', live: false, brief: 'Always on for savings customers whose average balance is between ₹10,000 and ₹1 lakh: grow it by ₹25,000 or more. Success is the balance growth within 90 days. At most 3 messages each.' },
  { kind: 'flow', intent: 'debit_activation', live: true, brief: 'Always on for new debit cards: get a first purchase within 30 days of issue. Success is a first debit card purchase. At most 3 messages each. UPI and ATM withdrawals do not count.' },
  { kind: 'flow', intent: 'adoption', productId: 'fixed_deposit', live: true, brief: 'Always on, started when a savings customer uses the FD Calculator (FD Calculator Used) or abandons an FD booking (FD Booking Abandoned) and has no FD: get them to open a fixed deposit. Success is an FD opened within 30 days. At most 2 messages each. Never to anyone near their minimum balance.' },
  { kind: 'flow', intent: 'reactivate', live: true, brief: 'Always on for savings accounts that become inoperative (no customer transaction in 2 years): get one transaction to reactivate (it is free; KYC can be updated by video). Success is the account active again within 30 days. At most 3 messages each.' },
  { kind: 'flow', intent: 'debit_usage', live: true, brief: 'Always on for debit cardholders who use the card less than twice a month: build the habit with groceries and fuel. Success is 4 or more debit card purchases in a month. At most 3 messages a month. Use the debit grocery or fuel offers.' },
  { kind: 'flow', intent: 'debit_reactivate', live: true, brief: 'Always on for debit cards unused for 90 days: get them using it again, online first. Success is a debit card purchase within 30 days. At most 3 messages each. Use the debit first online offer.' },
  { kind: 'flow', intent: 'adoption', productId: 'travel_insurance', live: true, brief: 'Always on, started by the Transaction event filtered to international purchases (region international): offer Travel Shield insurance for their trip. Success is a policy bought within 14 days. At most 2 messages each.' },
  // Campaigns
  { kind: 'campaign', intent: 'festive', scope: ['all'], live: true, brief: 'A one-time Diwali campaign from 1 to 31 December 2026: more card spend on electronics, fashion and gifting. Treat the High spenders cohort and the EMI-ready spenders cohort as their own groups, and leave out the Near their credit limit cohort. Success is total festive spend by the end date. WhatsApp first, at most 4 messages each. Use the Diwali electronics offer. Budget ₹10 lakh for offers.' },
  { kind: 'campaign', intent: 'limited_offer', scope: ['yes_klick'], live: true, brief: 'A one-time 3-week campaign from 7 to 28 December 2026 promoting the KLICK food delivery cashback to active KLICK cardholders. Success is offer take-up by the end date. WhatsApp first, at most 3 messages each.' },
  { kind: 'campaign', intent: 'launch', scope: ['yes_marquee'], live: true, brief: 'A one-time 6-week campaign from 7 December 2026 to 17 January 2027 telling MARQUEE cardholders about 4X rewards on travel and dining. Success is travel and dining spend by the end date. At most 3 messages each.' },
  { kind: 'campaign', intent: 'test_idea', scope: ['all'], live: false, brief: 'A one-time 4-week test from 7 December 2026 to 3 January 2027: a plain reminder with no offer, against a control group, for light cardholders. Success is the difference in spend against control by the end date. At most 2 messages each.' },
  { kind: 'campaign', intent: 'emi', scope: ['all'], live: true, brief: 'A one-time 6-week campaign from 7 December 2026 to 17 January 2027 for the EMI-ready spenders cohort: get cardholders who made a big purchase (₹10,000 or more) in the last 30 days to convert it into an EMI. Success is EMI conversions by the end date. At most 3 messages each.' },
  { kind: 'campaign', intent: 'deposits', live: true, brief: 'A one-time 6-week campaign from 7 December 2026 to 17 January 2027 to grow savings balances: customers with ₹10,000 to ₹2 lakh average balance grow it by ₹25,000 or more. Success is total balance growth by the end date. WhatsApp first, at most 3 messages each. Use the grow your balance offer.' },
  { kind: 'campaign', intent: 'debit_usage', live: true, brief: 'A one-time 4-week campaign from 7 December 2026 to 3 January 2027: more debit card spend online and in shops for debit cardholders who use it less than twice a month. Success is debit card spend by the end date. At most 3 messages each.' },
  { kind: 'campaign', intent: 'upgrade', scope: ['yes_ace', 'yes_klick', 'yes_paisasave'], live: true, brief: 'A one-time 4-week campaign from 7 December 2026 to 3 January 2027 inviting ACE, KLICK and PaisaSave cardholders whose spend has outgrown their card to upgrade, plus anyone who started and abandoned an upgrade (Card Upgrade Abandoned) in the window, as their own group. Success is upgrades by the end date. At most 3 messages each.' },
  { kind: 'campaign', intent: 'reactivate', live: true, brief: 'A one-time 6-week campaign from 7 December 2026 to 17 January 2027 for inoperative savings accounts: get customers to make one transaction to reactivate (it is free; KYC can be updated by video). Success is the number reactivated by the end date. At most 3 messages each.' },
  { kind: 'campaign', intent: 'term_deposit', live: true, brief: 'A one-time campaign from 1 January to 31 March 2027: get savings customers with idle balances above ₹1 lakh to open a tax-saving FD. Success is FDs opened by the end date. WhatsApp first, at most 3 messages each. Never to anyone near their minimum balance.' },
  { kind: 'campaign', intent: 'debit_activation', live: true, brief: 'A one-time 4-week campaign from 7 December 2026 to 3 January 2027 for debit cards issued in the last 6 months and never used: get a first purchase. Success is first debit card purchases by the end date. At most 3 messages each.' },
  { kind: 'campaign', intent: 'adoption', productId: 'recurring_deposit', live: true, brief: 'A one-time 4-week campaign from 7 December 2026 to 3 January 2027: get salaried savings customers with steady monthly surplus to start a recurring deposit. Success is RDs opened by the end date. At most 3 messages each.' },
];

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- wipe ----------
function wipe() {
  const ids = listCampaigns(T).map((c) => c.sessionId);
  for (const id of ids) {
    rmSync(join(campaignDir(), id), { recursive: true, force: true });
    rmSync(join(approvalsDir(), `${id}.json`), { force: true });
    rmSync(join('eval/runs', `ui-${id}`), { recursive: true, force: true });
  }
  // An empty menu, not no file: no file brings back the example menu.
  mkdirSync(incentivesDir(), { recursive: true });
  writeFileSync(join(incentivesDir(), `${T}.json`), '[]');
  rmSync(join(chatsDir(), T), { recursive: true, force: true });
  rmSync(join(campaignDir(), '..', 'offer-assets', T), { recursive: true, force: true });
  log(`wiped ${ids.length} journeys and campaigns, the offer menu, offer chats and banners`);
}

// ---------- offers and benefits ----------
async function turn(chatId: string | null, text: string, kind: 'cvp' | 'offer') {
  const g = offerTurn(T, chatId, text, BY, kind);
  while (true) {
    const n = await g.next();
    if (n.done) return n.value;
  }
}
async function offers() {
  const have = new Set(incentivesFor(tenant).map((i) => i.label.toLowerCase()));
  for (const o of OFFERS) {
    // An agent may split one brief into several ("… - Tier 1", "… - Tier 2"): any label starting with the name counts.
    if ([...have].some((h) => h.startsWith(o.name.toLowerCase()))) {
      log(`skip ${o.name}`);
      continue;
    }
    let v = await turn(null, `A new ${o.kind === 'cvp' ? 'benefit' : 'offer'} (${o.lane}): ${o.brief} Call it "${o.name}".`, o.kind);
    for (let i = 0; i < 4 && !v.saved.length; i++)
      v = await turn(v.chatId, i < 2 ? 'Use your sensible defaults for anything still open (no usage cap unless I gave one; standard posting and expiry). Then save it as a draft.' : 'Yes, save it as a draft now.', o.kind);
    const id = v.saved[v.saved.length - 1]?.incentiveId;
    if (!id) {
      log(`NOT SAVED ${o.name}: ${v.turns[v.turns.length - 1]?.content?.slice(0, 300)}`);
      continue;
    }
    if (o.live) {
      const r = approveIncentive(tenant, id, BY);
      log(`${r.ok ? 'live' : `approve failed (${r.error})`} ${o.name} (${id})`);
    } else log(`draft ${o.name} (${id})`);
  }
  // Display text and banners are written in the background: give them time before the process ends.
  log('waiting for display text and banners…');
  await new Promise((r) => setTimeout(r, 120_000));
}

// ---------- journeys and campaigns ----------
async function design(d: DesignBrief): Promise<string> {
  const r = (await callTool(caller, 'create_campaign', { brief: d.brief, kind: d.kind, intent: d.intent, questions: 'assume', ...(d.scope ? { scope: d.scope } : {}), ...(d.productId ? { productId: d.productId } : {}) })) as { campaignId: string };
  const id = r.campaignId;
  log(`started ${d.kind} ${d.intent} → ${id}`);
  const settle = async () => {
    while (isRunning(id)) await waitForTurn(id, 60_000);
    return (await callTool(caller, 'get_campaign', { campaignId: id })) as Record<string, unknown>;
  };
  let st = await settle();
  for (let i = 0; i < 2 && st.canSubmit === undefined; i++) {
    log(`${id} not finished (${String(st.next ?? st.error ?? '').slice(0, 120)}); asking it to finish`);
    await callTool(caller, 'request_changes', { campaignId: id, request: 'Continue: fix any problems and finish building it, making your own sensible calls.' });
    st = await settle();
  }
  const name = String(st.name ?? id);
  if (st.canSubmit === undefined) {
    log(`LEFT AS DRAFT (not built) ${name} ${id}`);
    return id;
  }
  if (!d.live) {
    log(`draft ${name} ${id}`);
    return id;
  }
  await approveAndSubmit(id, d, name);
  return id;
}
/**
 * The bank approves every message (Comm approvals), then it is submitted. When submit refuses it (a build check), the
 * designer gets the problems once to fix, and it is tried again.
 */
async function approveAndSubmit(id: string, d: DesignBrief, name: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const c = loadStores(id).campaign!;
    for (const rec of syncApprovals(id, c, tenant)) if (rec.status !== 'approved') decide(id, rec.fp, 'approve', BY);
    const s0 = c.schedule;
    const dates = d.kind === 'flow' ? { startDate: '2026-12-07' } : s0?.startDate && s0?.endDate ? { startDate: s0.startDate, endDate: s0.endDate } : { startDate: '2026-12-07', endDate: '2027-01-03' };
    try {
      await callTool(caller, 'submit_campaign', { campaignId: id, ...dates });
      log(`live ${name} ${id}`);
      return;
    } catch (e) {
      const why = (e as Error).message;
      log(`SUBMIT REFUSED ${name} ${id}: ${why.replace(/\s+/g, ' ').slice(0, 200)}`);
      if (attempt) return;
      await callTool(caller, 'request_changes', { campaignId: id, request: `Fix these before it can go live, then finish building:\n${why}` });
      while (isRunning(id)) await waitForTurn(id, 60_000);
    }
  }
}

/** Designs that are built but not yet live (a refused submit, an interrupted run): finish and submit them. */
async function finish() {
  for (const c of listCampaigns(T)) {
    if (existsSync(join(campaignDir(), c.sessionId, 'submission.json'))) continue;
    const intent = String(loadStores(c.sessionId).campaign?.intent ?? '');
    const raw = JSON.stringify(loadStores(c.sessionId).campaign ?? {});
    const d = DESIGNS.find((x) => x.intent === intent && x.kind === c.kind && (!x.productId || raw.includes(x.productId)));
    if (!d?.live) continue;
    await approveAndSubmit(c.sessionId, d, c.name);
  }
}

async function designs(n: number) {
  const have = listCampaigns(T);
  const todo = DESIGNS.filter((d) => !have.some((c) => {
    const k = loadStores(c.sessionId).campaign as Record<string, unknown> | null;
    return k?.kind === d.kind && JSON.stringify(k?.intent ?? '').includes(`"${d.intent}"`) && (!d.productId || JSON.stringify(k).includes(d.productId));
  }));
  log(`${todo.length} to design, ${n} at a time`);
  const queue = [...todo];
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) {
      const d = queue.shift()!;
      try {
        await design(d);
      } catch (e) {
        log(`FAILED ${d.kind} ${d.intent}: ${(e as Error).message.slice(0, 200)}`);
      }
    }
  }));
}

// ---------- one example chat per page agent ----------
// Questions that show what each page's agent is for. None changes anything; the four item pages also save a dashboard.
const CHATS: [string, string][] = [
  ['benefits', 'Which benefit costs us the most per holder who actually uses it, and is the MARQUEE 4X travel and dining worth it against its own ₹25 lakh budget? Save the charts as a dashboard called "Benefit cost".'],
  ['offers', 'The Diwali electronics 5X has its own ₹20 lakh budget: how much is used, which cards drive it, and when does it run out at this rate? Then rank every offer by take-up per rupee and save it as a dashboard called "Offer performance".'],
  ['flows', 'Which of my live journeys converts best against its plan, and where do customers drop off in the weakest one? Save it as a dashboard called "Journey health".'],
  ['campaigns', 'How is the Diwali spend push doing for each of its groups, especially High spenders against EMI-ready spenders, and is it ahead of its control group? Save it as a dashboard called "Campaign results".'],
  ['offerings', 'Among savings customers with more than ₹1 lakh sitting idle, how many qualify for the fixed deposit, how many for the recurring deposit, and how many hold neither today?'],
  ['links', 'Which links would block a send right now, and which link gets the most clicks from WhatsApp messages?'],
  ['knowledge', 'We are planning the January tax-saving FD campaign. What do our notes and documents say about timing, tone and customers near their minimum balance, and does anything contradict?'],
  ['catalogue', 'Which debit card has the lowest share of active cards, and how many of its holders also hold one of our credit cards?'],
  ['events', 'How many customers abandoned an FD booking in the last month, and how many of them came back to the FD calculator afterwards?'],
  ['cohorts', 'How has the Dormant cardholders cohort moved over the last 90 days, and which offers and journeys use it today?'],
  ['budgets', 'Which budgets will run out before their end at the current rate, what is driving the Marquee one, and what would you cut first?'],
];
async function chats() {
  ensureResults(T);
  rmSync(join(campaignDir(), '..', 'analyst-chats', T), { recursive: true, force: true });
  rmSync(join(campaignDir(), '..', 'dashboards', T), { recursive: true, force: true });
  for (const [tab, q] of CHATS) {
    try {
      const g = analystTurn(T, tab as never, null, q, 'Campaign manager');
      let last: { messages?: { text?: string }[] } | undefined;
      while (true) {
        const n = await g.next();
        if (n.done) {
          last = n.value as typeof last;
          break;
        }
      }
      log(`${tab}: ${String(last?.messages?.[last.messages.length - 1]?.text ?? '').replace(/\s+/g, ' ').slice(0, 160)}`);
    } catch (e) {
      log(`${tab} FAILED: ${(e as Error).message.slice(0, 200)}`);
    }
  }
}

const step = process.argv[2];
if (step === 'wipe') wipe();
else if (step === 'offers') await offers();
else if (step === 'designs') await designs(Number(process.argv[3]) || 2);
else if (step === 'chats') await chats();
else if (step === 'finish') await finish();
else console.log('wipe | offers | designs [n] | finish | chats');
void existsSync;
void readdirSync;
void readFileSync;
process.exit(0);
