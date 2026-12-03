// The bank's event library (Nimit, 2026-12-02): the events the bank sends us, used across the platform to start a
// journey or campaign the moment something happens, as a goal, and in "wait until" steps.
//
// What an event is: what a customer does beyond account-level data (in the app, on an application, with customer
// support, in reply to a message), plus their card and debit card transactions. Account-level facts (accounts,
// cards, balances, mandates, deposits) flow in as data and are read from their own tables; they can still be a
// goal ("Account Events / Salary Credited"), measured from that data, but they are not events and can't start a
// journey. Whether each event arrives by stream or file is set by the bank later; it changes nothing here.
//
// Per bank: the library every bank starts with (LIBRARY below), plus the bank's own changes at
// data/events/<tenantId>.json ({ "<key>": event, or null when removed }), the same layer pattern as the
// catalogue (server/catalogue.ts). Every change goes through the Ops change log (analyst/changes.ts).
// Counts come from the demo warehouse's `events` table (scripts/add-events.mjs), standing in for the feed.
import { diskCached } from './diskCache';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_CATEGORIES, type EventCategoryMeta } from '../src/data/sharedConstants';
import { resolveTenant, type TenantConfig } from './tenants';
import { runWarehouseQuery, warehouseAvailable } from './warehouse';

export type EventAttrType = 'text' | 'number' | 'yes/no';
export interface EventAttribute {
  name: string;
  type: EventAttrType;
  /** The values it takes, when it is one of a fixed list. */
  values?: string[];
  /** What a number is counted in: ₹, %, months, days, minutes. */
  unit?: string;
}
/**
 * An attribute's key in the event's JSON payload (2026-12-03): its name in snake_case, "pre-approved amount" →
 * pre_approved_amount. The Events page's View JSON uses the same rule (src/designer/EventsView.tsx keyOf).
 */
export const attributeKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export interface BankEvent {
  key: string;
  name: string;
  category: string;
  /** What happened, in a sentence. */
  description: string;
  /** Exactly when the bank sends it (Nimit, 2026-12-02: events must be contextual, never generic). */
  fires?: string;
  /** What a journey or campaign does with it. */
  useFor?: string;
  attributes: EventAttribute[];
  /** Retired: no new journey or campaign may use it; the ones that do keep running. */
  status?: 'retired';
}

const t = (name: string, values?: string[]): EventAttribute => ({ name, type: 'text', ...(values ? { values } : {}) });
const n = (name: string, unit?: string): EventAttribute => ({ name, type: 'number', ...(unit ? { unit } : {}) });
const yn = (name: string): EventAttribute => ({ name, type: 'yes/no' });
const ev = (key: string, name: string, category: string, description: string, fires: string, useFor: string, attributes: EventAttribute[]): BankEvent => ({ key, name, category, description, fires, useFor, attributes });

const PL_STEPS = ['Eligibility check', 'KYC', 'Income details', 'Document upload', 'Offer review', 'E-sign'];
const CARD_STEPS = ['Card chosen', 'KYC', 'Income details', 'Document upload', 'Offer review'];
const FD_STEPS = ['Amount and tenure', 'Nominee', 'Payment'];

/**
 * The library every bank starts with. Every event is specific (which product, which page, which payment), says
 * exactly when it fires and what it is good for, and carries the context a journey needs as attributes. Generic
 * events ("Application Started" with a product attribute, "App Page Viewed") were replaced the same day: a journey
 * built on them can't say anything specific to the customer. Names the builder already knew (Replied, Transaction,
 * Journey Progress, Pageload, Button Click, Outcome Issuance) are kept so existing journeys still build.
 * Sources: banks' and card platforms' published event catalogues (Marqeta, Unit, Visa, Yodlee, Tealium financial
 * services, NPCI AutoPay, RBI e-mandate and V-CIP rules, Account Aggregator, Salesforce Financial Services Cloud).
 */
export const LIBRARY: BankEvent[] = [
  // App: specific pages and moments, not "a page was viewed"
  ev('app_login', 'App Login', 'App Events', 'The customer signed in to the mobile app or net banking.', 'On every successful sign-in.', 'Catch a customer while they are in the app, or welcome back one who has been away a long time.', [t('platform', ['Android', 'iOS', 'Web']), n('days since last login', 'days')]),
  ev('rewards_page_viewed', 'Rewards Page Viewed', 'App Events', 'The customer opened their reward points in the app.', 'When the rewards page opens.', 'Help them redeem: show what their points buy now.', [n('points balance'), n('points expiring in 60 days'), n('minutes on page', 'minutes')]),
  ev('emi_offers_viewed', 'EMI Offers Viewed', 'App Events', 'The customer looked at converting recent card purchases into EMIs.', 'When the EMI offers page opens.', 'Follow up on the purchase they looked at, with its monthly instalment.', [n('eligible purchases'), n('largest eligible amount', '₹'), yn('converted on the page')]),
  ev('loan_offer_viewed', 'Pre-approved Loan Viewed', 'App Events', 'The customer opened their pre-approved personal loan offer.', 'When the offer page opens.', 'Remind them of the amount and rate they saw, before the offer lapses.', [n('pre-approved amount', '₹'), n('interest rate', '%'), n('days until the offer lapses', 'days')]),
  ev('credit_limit_page_viewed', 'Credit Limit Page Viewed', 'App Events', 'The customer checked their credit limit and how much of it they use.', 'When the credit limit page opens.', 'Offer a limit increase to customers who use most of their limit.', [n('current limit', '₹'), n('limit used', '%')]),
  ev('card_controls_opened', 'Card Controls Opened', 'App Events', 'The customer opened the page that turns online, international and contactless use on or off.', 'When the card controls page opens.', 'Help a customer who has never used the card online turn it on.', [yn('online use on'), yn('international use on'), yn('contactless on')]),
  ev('fd_calculator_used', 'FD Calculator Used', 'App Events', 'The customer worked out an FD\'s returns in the app without booking it.', 'When a calculation is shown and the page is left without booking.', 'Send them the exact FD they priced, one tap to book.', [n('amount entered', '₹'), n('tenure entered', 'months'), n('rate shown', '%')]),
  ev('statement_viewed', 'Statement Viewed', 'App Events', 'The customer opened their card or account statement.', 'When a statement opens in the app.', 'For a large bill: offer EMI on the bill or a payment reminder.', [t('statement', ['Credit card', 'Savings account']), n('amount due', '₹')]),

  // Applications: per product, with the step and the context of the application
  ev('pl_application_started', 'Personal Loan Application Started', 'Application Events', 'The customer began a personal loan application.', 'When the first step is submitted.', 'Measure who starts, and who drops off after starting.', [n('amount requested', '₹'), n('tenure', 'months'), yn('pre-approved'), t('channel', ['App', 'Web', 'Branch'])]),
  ev('pl_application_abandoned', 'Personal Loan Application Abandoned', 'Application Events', 'The customer left a personal loan application before submitting it.', '30 minutes after their last activity on an unfinished application.', 'Bring them back to the exact step they stopped at, with the amount they asked for.', [t('step', PL_STEPS), n('amount requested', '₹'), n('tenure', 'months'), yn('pre-approved'), n('minutes spent', 'minutes')]),
  ev('pl_application_submitted', 'Personal Loan Application Submitted', 'Application Events', 'The customer submitted a personal loan application.', 'When the application is submitted.', 'A goal for loan journeys; stops the reminders.', [n('amount requested', '₹'), n('tenure', 'months')]),
  ev('pl_application_decision', 'Personal Loan Decision', 'Application Events', 'The bank approved, declined or asked for more on a personal loan application.', 'When the decision is made.', 'Approved: help them accept and draw it. Declined: offer what they do qualify for.', [t('decision', ['Approved', 'Declined', 'More documents needed']), n('amount approved', '₹')]),
  ev('card_upgrade_abandoned', 'Card Upgrade Abandoned', 'Application Events', 'The customer started upgrading their credit card and stopped before submitting.', '30 minutes after their last activity on an unfinished upgrade.', 'Remind them of the card they chose and what it adds over theirs.', [t('from card'), t('to card'), t('step', CARD_STEPS)]),
  ev('card_upgrade_submitted', 'Card Upgrade Submitted', 'Application Events', 'The customer applied to upgrade their credit card.', 'When the upgrade application is submitted.', 'A goal for upgrade journeys.', [t('from card'), t('to card')]),
  ev('limit_increase_requested', 'Credit Limit Increase Requested', 'Application Events', 'The customer asked for a higher credit limit.', 'When the request is decided.', 'Approved: show what the new limit makes possible. Declined: say what would help next time.', [n('current limit', '₹'), n('limit asked for', '₹'), t('decision', ['Approved', 'Declined', 'Pending'])]),
  ev('fd_booking_abandoned', 'FD Booking Abandoned', 'Application Events', 'The customer started booking a fixed deposit and stopped before paying.', '30 minutes after their last activity on an unfinished booking.', 'Send the FD they set up, with its maturity amount, to finish in one tap.', [n('amount', '₹'), n('tenure', 'months'), t('step', FD_STEPS)]),
  ev('insurance_quote_abandoned', 'Insurance Quote Abandoned', 'Application Events', 'The customer got an insurance quote and did not buy.', 'A day after the quote, if not bought.', 'Follow up on the plan and premium they saw.', [t('plan', ['Term life', 'Health', 'Travel', 'Card protection']), n('premium', '₹')]),
  ev('video_kyc_dropped', 'Video KYC Dropped', 'Application Events', 'A video KYC call ended before it was completed.', 'When the call drops or is left.', 'Book them a new slot at a time they choose.', [t('reason', ['Network', 'No agent available', 'Document not ready', 'Left the call']), t('for', ['Savings account', 'Credit card', 'Personal loan'])]),
  ev('aa_consent', 'Account Aggregator Consent', 'Application Events', 'The customer answered a request to share their bank statements through an Account Aggregator.', 'When the consent is approved, rejected or lapses.', 'Rejected or lapsed: explain why it speeds up their application.', [t('status', ['Approved', 'Rejected', 'Expired']), t('for', ['Personal loan', 'Credit limit increase', 'Credit card'])]),

  // Our own in-app journeys (the builder's Journey Events), with the context they carry
  ev('emi_conversion_abandoned', 'EMI Conversion Abandoned', 'Journey Events', 'The customer started converting a purchase into EMIs and left before confirming.', '30 minutes after their last activity in the EMI journey.', 'Bring them back to that purchase, with the instalment for the tenure they picked.', [n('purchase amount', '₹'), t('merchant'), n('tenure picked', 'months'), t('step', ['Purchase chosen', 'Tenure chosen', 'OTP'])]),
  ev('journey_progress', 'Journey Progress', 'Journey Events', 'The customer moved forward in one of our in-app journeys (EMI conversion, onboarding, card activation).', 'At each step completed.', 'Follow a customer\'s progress; react when they stall.', [t('Status')]),
  ev('pageload', 'Pageload', 'Journey Events', 'The customer opened a page of one of our in-app journeys.', 'When the page opens.', 'Know which page of the journey they reached.', [t('Page Name')]),
  ev('button_click', 'Button Click', 'Journey Events', 'The customer tapped a button in one of our in-app journeys.', 'On the tap.', 'React to a specific choice (for example "Remind me later").', [t('Button Name')]),

  // Cards
  ev('card_declined', 'Card Declined', 'Card Events', 'A card payment was refused.', 'At the decline, within seconds.', 'Low limit: offer a limit increase. Online or international off: show how to turn it on. Never message about a fraud decline.', [t('reason', ['Over limit', 'Online use off', 'International use off', 'Wrong PIN', 'Expired card', 'Suspected fraud']), n('amount', '₹'), t('where', ['In store', 'Online', 'Abroad']), t('merchant category')]),
  ev('card_added_to_wallet', 'Card Added to Wallet', 'Card Events', 'The customer added their card to a phone wallet.', 'When the wallet confirms the card.', 'Encourage the first tap-to-pay purchase.', [t('wallet', ['Google Pay', 'Apple Pay', 'Samsung Pay'])]),
  ev('card_locked', 'Card Locked by Customer', 'Card Events', 'The customer locked or blocked their card themselves.', 'When the lock is set.', 'Lost or stolen: help them get a replacement. Temporary: remind them how to unlock.', [t('reason', ['Lost', 'Stolen', 'Temporary lock']), t('from', ['App', 'IVR', 'Branch'])]),
  ev('international_use_on', 'International Use Turned On', 'Card Events', 'The customer turned on international use for their card.', 'When it is switched on.', 'A trip is likely: forex markup, lounge access and travel offers.', [t('card')]),
  ev('foreign_transaction', 'Foreign Transaction', 'Card Events', 'The card was used with a merchant abroad or in a foreign currency.', 'At the transaction.', 'First use abroad: what it costs them, and the card\'s travel benefits.', [t('country'), n('amount', '₹'), yn('first abroad this year')]),
  ev('otp_check_failed', 'Online Payment OTP Failed', 'Card Events', 'An online card payment failed or was left at the OTP check.', 'When the check fails or times out.', 'Help them finish the purchase; check their mobile number is current.', [t('result', ['Wrong OTP', 'Timed out', 'Left the page']), n('amount', '₹'), t('merchant')]),
  ev('dispute_raised', 'Dispute Raised', 'Card Events', 'The customer disputed a charge on their card.', 'When the dispute is logged.', 'Keep them informed; hold any sales messages until it is settled.', [n('amount', '₹'), t('reason', ['Not recognised', 'Not received', 'Charged twice', 'Refund not received'])]),
  ev('dispute_resolved', 'Dispute Settled', 'Card Events', 'A disputed charge was settled.', 'When the case closes.', 'Restore trust after a settlement, either way.', [t('outcome', ['In the customer\'s favour', 'In the merchant\'s favour']), n('amount', '₹')]),
  ev('travel_notice_set', 'Travel Notice Set', 'Card Events', 'The customer told the bank about a trip abroad.', 'When the notice is saved.', 'Before they leave: forex, lounge access, how to reach the bank from abroad.', [t('destination country'), n('days until travel', 'days'), n('trip length', 'days')]),

  // Payments
  ev('upi_payment_failed', 'UPI Payment Failed', 'Payment Events', 'A UPI payment the customer made did not go through.', 'At the failure.', 'Low balance: suggest adding money or the card. Bank down: reassure and retry.', [t('reason', ['Low balance', 'Wrong UPI PIN', 'Bank server down', 'Limit reached']), n('amount', '₹'), t('paid to', ['Merchant', 'Person'])]),
  ev('autopay_bounced', 'Autopay Bounced', 'Payment Events', 'An autopay debit was returned unpaid.', 'When the bank returns the debit.', 'Before charges and a broken mandate: ask them to add money and retry.', [t('mandate', ['UPI AutoPay', 'NACH', 'Card']), t('biller'), n('amount', '₹'), t('reason', ['Low balance', 'Mandate expired', 'Account frozen'])]),
  ev('autopay_pre_debit_notice', 'Autopay Due Tomorrow', 'Payment Events', 'An autopay debit is due within 24 hours (the notice RBI requires).', 'At least 24 hours before the debit.', 'If the balance is short, ask them to add money now.', [t('biller'), n('amount', '₹'), yn('balance covers it')]),
  ev('card_bill_due_soon', 'Card Bill Due in 3 Days', 'Payment Events', 'The credit card bill is due in 3 days and is unpaid.', 'Three days before the due date.', 'Remind them, with autopay and EMI on the bill as options.', [n('amount due', '₹'), n('minimum due', '₹'), yn('autopay set up')]),
  ev('bill_payment_missed', 'Bill Payment Missed', 'Payment Events', 'A bill they usually pay through the bank went past its due date.', 'The day after the due date.', 'Suggest autopay for that biller.', [t('biller'), n('days overdue', 'days'), n('amount', '₹')]),
  ev('new_subscription', 'New Subscription Detected', 'Payment Events', 'A new monthly charge from a merchant appeared (worked out from transactions).', 'At the second charge from the same merchant.', 'Suggest the card\'s subscription rewards, or autopay.', [t('merchant'), n('amount', '₹')]),
  ev('duplicate_charge', 'Possible Double Charge', 'Payment Events', 'Two identical charges close together (worked out from transactions).', 'At the second charge.', 'Tell them before they find it; show how to dispute it.', [t('merchant'), n('amount', '₹')]),

  // Security
  ev('login_failed', 'Login Failed', 'Security Events', 'A sign-in attempt failed.', 'After 3 failed attempts in 10 minutes.', 'Help them reset their MPIN before they give up on the app.', [t('method', ['MPIN', 'Password', 'Biometric']), n('attempts')]),
  ev('mpin_reset', 'MPIN Reset', 'Security Events', 'The customer reset their app MPIN or password.', 'When the reset is done.', 'Hold sales messages for a day: a reset can mean a security worry.', [t('method', ['OTP', 'Debit card', 'Branch'])]),
  ev('new_device', 'New Device Registered', 'Security Events', 'The app was set up on a new phone.', 'When the device is bound.', 'Confirm it was them; then help them set up biometrics.', [t('platform', ['Android', 'iOS'])]),
  ev('contact_details_changed', 'Contact Details Changed', 'Security Events', 'The customer changed their mobile number, email or address.', 'When the change is saved.', 'Confirm the change on the old and new contact.', [t('changed', ['Mobile', 'Email', 'Address'])]),
  ev('consent_changed', 'Marketing Consent Changed', 'Security Events', 'The customer changed what messages they agree to receive.', 'When the choice is saved.', 'Respect it at once on every channel.', [t('channel', ['WhatsApp', 'SMS', 'Email', 'Calls']), yn('agreed')]),

  // Service
  ev('support_ticket_raised', 'Support Ticket Raised', 'Service Events', 'The customer raised a complaint or request.', 'When the ticket is opened.', 'Pause sales messages until it is closed.', [t('topic', ['Card blocked', 'Payment failed', 'Charges', 'Reward points', 'Autopay', 'Statement']), t('channel', ['App', 'Call', 'Email', 'Branch'])]),
  ev('support_ticket_closed', 'Support Ticket Closed', 'Service Events', 'A complaint or request was closed.', 'When the ticket is closed.', 'Check they are happy, then resume normal messages.', [t('topic'), n('days open', 'days'), yn('resolved first time')]),
  ev('chatbot_handed_over', 'Chatbot Couldn\'t Help', 'Service Events', 'The bank\'s chatbot passed the customer to a person or the chat ended unresolved.', 'When the chat is handed over or ends unresolved.', 'Follow up on what they asked about.', [t('topic'), yn('handed to a person')]),
  ev('call_centre_call', 'Customer Care Call', 'Service Events', 'The customer called customer care.', 'When the call ends.', 'If it was about a product, follow up on it; if unresolved, pause sales messages.', [t('reason'), yn('resolved'), n('minutes waited', 'minutes')]),
  ev('card_replacement_requested', 'Card Replacement Requested', 'Service Events', 'The customer asked for a new card (lost, damaged or stolen).', 'When the request is placed.', 'Tell them when it arrives and how to activate it.', [t('reason', ['Lost', 'Stolen', 'Damaged'])]),

  // Engagement
  ev('credit_score_checked', 'Credit Score Checked', 'Engagement Events', 'The customer looked up their credit score in the app.', 'When the score is shown.', 'Good score: the products it qualifies them for. Low score: how to improve it.', [t('score band', ['Below 650', '650 to 749', '750 and above']), n('change since last check')]),
  ev('rewards_redeemed', 'Rewards Redeemed', 'Engagement Events', 'The customer redeemed reward points.', 'When the redemption is confirmed.', 'Thank them, and show how to earn faster.', [n('points'), t('redeemed for', ['Statement credit', 'Vouchers', 'Air miles', 'Products'])]),
  ev('referral_sent', 'Referral Sent', 'Engagement Events', 'The customer invited someone to the bank.', 'When the invite is shared.', 'Thank them; tell them when the friend joins.', [t('product', ['Credit card', 'Savings account']), t('channel', ['WhatsApp', 'SMS', 'Link'])]),
  ev('nps_answered', 'NPS Answered', 'Engagement Events', 'The customer answered the "would you recommend us" survey.', 'When the answer is submitted.', '0 to 6: hold sales messages and follow up. 9 or 10: ask for a referral.', [n('score'), t('about', ['App', 'Card', 'Branch', 'Customer care'])]),
  ev('savings_goal_set', 'Savings Goal Set', 'Engagement Events', 'The customer set a savings goal in the app.', 'When the goal is saved.', 'Suggest an RD that reaches the goal by its date.', [n('target amount', '₹'), n('months to goal', 'months')]),
  ev('offer_viewed', 'Offer Viewed', 'Offer Events', 'The customer opened one of our offers in the app.', 'When the offer opens.', 'Remind them before it ends, if they did not take it.', [t('offer'), n('days until it ends', 'days')]),
  ev('outcome_issuance', 'Outcome Issuance', 'Offer Events', 'An offer\'s reward was given to the customer.', 'When the reward is credited.', 'Tell them what they earned and what is next.', [t('Outcome Status')]),
  ev('replied', 'Replied', 'Message Events', 'The customer replied to one of our messages.', 'When the reply arrives.', '"Call me": hand to the call team. "Not now": pause. "NO": stop.', [t('reply', ['Interested', 'Call me', 'Not now', 'NO']), t('channel', ['WhatsApp', 'SMS'])]),
  ev('life_event', 'Life Event Recorded', 'Life Events', 'A life event was recorded for the customer, by them or their relationship manager.', 'When it is recorded.', 'Marriage, a baby, a home or a car: the products that fit the moment.', [t('type', ['Marriage', 'New baby', 'Home purchase', 'Car purchase', 'Retirement', 'Graduation'])]),

  // Transactions
  // One generic event for every card transaction (Nimit, 2026-12-03): a journey filters it (a domestic purchase of
  // ₹10,000 or more on electronics) instead of the library holding a special event per case. "Large Purchase" is gone.
  ev('transaction', 'Transaction', 'Transaction Events', 'Every credit card transaction: purchases, refunds and system entries (fees, interest, cashback credited). A journey filters it by amount, category, merchant, region and type, e.g. a domestic purchase of ₹10,000 or more.', 'At each transaction.', 'React to a payment: filter on its size, category, merchant, domestic or international, purchase or refund. Never ask for a special event for one case.', [n('amount', '₹'), t('category'), t('merchant'), t('region', ['domestic', 'international']), t('type', ['purchase', 'refund', 'system']), yn('is_emi')]),
  ev('debit_card_transaction', 'Debit Card Transaction', 'Debit Card Events', 'A purchase with a debit card, in a store or online.', 'At each purchase.', 'Encourage debit card use over UPI; celebrate a first online purchase.', [n('amount', '₹'), t('channel', ['POS', 'ECOM']), t('category')]),
];

// ---------- the bank's changes ----------
const here = dirname(fileURLToPath(import.meta.url));
export const eventsDir = () => process.env.EVENTS_DIR || resolve(here, '../data/events');
const fileOf = (tenantId: string) => {
  if (!/^[A-Z0-9-]{2,40}$/i.test(tenantId)) throw new Error('Not a valid bank id.');
  return join(eventsDir(), `${tenantId}.json`);
};
type Overrides = Record<string, BankEvent | null>;
let version = 0;
const memo = new Map<string, { v: number; o: Overrides }>();
function overridesFor(tenantId: string): Overrides {
  const hit = memo.get(tenantId);
  if (hit && hit.v === version) return hit.o;
  let o: Overrides = {};
  try {
    const f = fileOf(tenantId);
    if (existsSync(f)) o = JSON.parse(readFileSync(f, 'utf8')) as Overrides;
  } catch {
    o = {};
  }
  memo.set(tenantId, { v: version, o });
  return o;
}

/** The bank's library: the starting library with its changes (changed replaced, removed gone, added last). Retired ones included. */
export function eventsFor(tenantId: string): BankEvent[] {
  const o = overridesFor(tenantId);
  const out = LIBRARY.filter((e) => o[e.key] !== null).map((e) => o[e.key] ?? e);
  for (const [k, e] of Object.entries(o)) if (e && !LIBRARY.some((s) => s.key === k)) out.push(e);
  registerWithBuilder(out);
  return out;
}
/** The events a new journey or campaign may use. */
export const liveEvents = (tenantId: string) => eventsFor(tenantId).filter((e) => e.status !== 'retired');

/** Puts one event into a state (null: removed). Written atomically; back to exactly the starting one = no override. */
export function setEvent(tenantId: string, key: string, state: BankEvent | null): void {
  const o = { ...overridesFor(tenantId) };
  const shipped = LIBRARY.find((e) => e.key === key);
  if (state && shipped && JSON.stringify(state) === JSON.stringify(shipped)) delete o[key];
  else if (!state && !shipped) delete o[key];
  else o[key] = state;
  const f = fileOf(tenantId);
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(o, null, 1));
  renameSync(tmp, f);
  version++;
  stats.delete(tenantId);
}

/**
 * The builder (src/reducer, conditionValidation) reads the shared EVENT_CATEGORIES. A bank's own events (and the
 * library's new categories) are added to it, so a step on one of them builds and validates like any other.
 * Only ever adds: removing would break a journey already built on an event another bank still has.
 */
function registerWithBuilder(events: BankEvent[]): void {
  for (const e of events) {
    // A group only the library has is not "proposed": it is what the bank sends.
    const cat = (EVENT_CATEGORIES[e.category] ??= { events: [] } as EventCategoryMeta);
    if (!cat.events.includes(e.name)) cat.events.push(e.name);
  }
}
registerWithBuilder(LIBRARY);

/** Account-level outcomes: usable as a goal or a wait (measured from the bank's data), never as a trigger. */
export function outcomeCategories(tenantId: string): Record<string, string[]> {
  const names = new Set(eventsFor(tenantId).map((e) => e.name));
  const out: Record<string, string[]> = {};
  for (const [cat, meta] of Object.entries(EVENT_CATEGORIES)) {
    const rest = meta.events.filter((ev) => !names.has(ev) && !LIBRARY_ONLY_CATEGORY.has(cat));
    if (rest.length) out[cat] = rest;
  }
  return out;
}
/** Categories that hold events only (never account data): a bank's removed event there is gone, not an outcome. */
const LIBRARY_ONLY_CATEGORY = new Set(['App Events', 'Application Events', 'Service Events', 'Message Events', 'Journey Events', 'Offer Events', 'Transaction Events', 'Payment Events', 'Security Events', 'Engagement Events', 'Life Events']);

/** What a journey or campaign at this bank may name, by category: live library events plus account outcomes. For the build. */
export function usableEventCategories(tenantId: string): Record<string, EventCategoryMeta> {
  const out: Record<string, EventCategoryMeta> = {};
  for (const e of liveEvents(tenantId)) (out[e.category] ??= { events: [] }).events.push(e.name);
  for (const [cat, evs] of Object.entries(outcomeCategories(tenantId))) {
    const c = (out[cat] ??= { events: [], isNew: EVENT_CATEGORIES[cat]?.isNew });
    for (const ev of evs) if (!c.events.includes(ev)) c.events.push(ev);
  }
  return out;
}

/** A library event by its name (any case) or key. */
export function findEvent(tenantId: string, nameOrKey: string): BankEvent | undefined {
  const k = String(nameOrKey ?? '').trim().toLowerCase();
  return eventsFor(tenantId).find((e) => e.name.toLowerCase() === k || e.key === k);
}

// ---------- how many arrive (the demo's events table) ----------
export interface EventStats {
  /** Events in the last 30 days of the data. */
  last30: number;
  /** Different customers in the last 30 days. */
  customers30: number;
  lastAt: string | null;
}
const stats = new Map<string, { at: number; byName: Record<string, EventStats>; asOf: string | null }>();
export function eventStats(tenant: TenantConfig | null): { byName: Record<string, EventStats>; asOf: string | null } {
  const bank = tenant?.warehouse?.bank;
  if (!tenant || !bank || !warehouseAvailable(bank)) return { byName: {}, asOf: null };
  const hit = stats.get(tenant.tenantId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  const byName: Record<string, EventStats> = {};
  let asOf: string | null = null;
  try {
    const saved = diskCached(bank, 'event-stats', () => {
    let asOf: string | null = null;
    const byName: Record<string, EventStats> = {};
    asOf = String(runWarehouseQuery(bank, 'SELECT MAX(occurred_at) d FROM events').rows[0]?.d ?? '') || null;
    if (asOf) {
      const rows = runWarehouseQuery(
        bank,
        `SELECT event, SUM(occurred_at > date('${asOf}', '-30 days')) last30, COUNT(DISTINCT CASE WHEN occurred_at > date('${asOf}', '-30 days') THEN customer_id END) customers30, MAX(occurred_at) lastAt FROM events GROUP BY event`,
      ).rows;
      for (const r of rows) byName[String(r.event)] = { last30: Number(r.last30) || 0, customers30: Number(r.customers30) || 0, lastAt: r.lastAt ? String(r.lastAt) : null };
    }
    return { asOf, byName };
    });
    asOf = saved.asOf;
    Object.assign(byName, saved.byName);
  } catch {
    /* a warehouse from before events: no counts */
  }
  const v = { at: Date.now(), byName, asOf };
  stats.set(tenant.tenantId, v);
  return v;
}

/** The library for the page: each event with its counts. */
export function eventsWithStats(tenantId: string) {
  const tenant = resolveTenant(tenantId);
  const s = eventStats(tenant);
  return { asOf: s.asOf, events: eventsFor(tenantId).map((e) => ({ ...e, stats: s.byName[e.name] ?? null })) };
}

// ---------- checks for a change ----------
const KEY_OF = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
export const eventKeyOf = KEY_OF;
const TYPES: EventAttrType[] = ['text', 'number', 'yes/no'];

/** An event's fields checked and cleaned; the problems in words. */
export function checkEvent(input: Record<string, unknown>, all: BankEvent[], editingKey?: string): { event?: BankEvent; problems: string[] } {
  const problems: string[] = [];
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const name = s(input.name);
  const category = s(input.category);
  const description = s(input.description);
  if (!name) problems.push('An event needs a name, e.g. "Application Abandoned".');
  if (name.length > 40) problems.push('Keep the name under 40 characters.');
  if (!category) problems.push(`Say which group it belongs to, e.g. ${[...new Set(all.map((e) => e.category))].slice(0, 5).join(', ')}.`);
  if (category && !/Events$/.test(category)) problems.push('A group name ends in "Events", e.g. "App Events".');
  if (!description) problems.push('Say what happened, in a sentence.');
  const fires = s(input.fires);
  const useFor = s(input.useFor);
  if (!fires) problems.push('Say exactly when the bank sends it (e.g. "30 minutes after their last activity on an unfinished application").');
  if (!useFor) problems.push('Say what a journey would do with it (e.g. "bring them back to the step they stopped at").');
  if (/^(application|page|button|event) (started|viewed|clicked|abandoned)$/i.test(name)) problems.push(`"${name}" is too general to act on: name the product or page (e.g. "Personal Loan Application Abandoned").`);
  const key = editingKey ?? (s(input.key) || KEY_OF(name));
  if (name && all.some((e) => e.key !== key && e.name.toLowerCase() === name.toLowerCase())) problems.push(`There is already an event called "${name}".`);
  const attrs: EventAttribute[] = [];
  const raw = Array.isArray(input.attributes) ? input.attributes : [];
  for (const a of raw as Record<string, unknown>[]) {
    const an = s(a?.name);
    if (!an) {
      problems.push('Every attribute needs a name.');
      continue;
    }
    const type = (s(a.type).toLowerCase() || 'text') as EventAttrType;
    if (!TYPES.includes(type)) problems.push(`Attribute "${an}": its type is one of ${TYPES.join(', ')}.`);
    const values = Array.isArray(a.values) ? (a.values as unknown[]).map((v) => String(v).trim()).filter(Boolean) : undefined;
    const unit = s(a.unit);
    attrs.push({ name: an, type, ...(values?.length ? { values } : {}), ...(unit && type === 'number' ? { unit } : {}) });
  }
  if (problems.length) return { problems };
  return { event: { key, name, category, description, fires, useFor, attributes: attrs, ...(input.status === 'retired' ? { status: 'retired' } : {}) }, problems: [] };
}
