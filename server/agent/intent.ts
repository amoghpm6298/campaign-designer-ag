// What a campaign is for (Smart Engage 2.0): chosen when it is created, it
// tells the designer which goal to start from, where to look in the data and
// which levers to use. Shown in the APP STATUS every turn, so the fixed system
// prompt does not grow. Campaigns from before intents existed read as "other".
import type { CampaignIntent, CampaignObject } from './types';
import { CAMPAIGN_INTENTS } from './types';
import { productsFor, productForAgent } from '../products';
import { signalsFor } from '../signals';
import type { TenantConfig } from '../tenants';
import { linesOfScope, type ProductLine } from '../productLines';

export const INTENT_LABEL: Record<CampaignIntent, string> = {
  usage: 'Increase card usage',
  activation: 'Increase card activation',
  adoption: 'Drive product sign-ups',
  churn: 'Reduce churn',
  other: 'Custom campaign',
  deposits: 'Grow savings deposits',
  salary: 'Bring salary in',
  reactivate: 'Reactivate inoperative accounts',
  autopay: 'Set up autopay',
  term_deposit: 'Move idle money to FDs and RDs',
  debit_activation: 'Activate debit cards',
  debit_usage: 'Grow debit card spend',
};

/** The product type an intent is about (bank-wide since 2026-12-02); none for the ones that fit any. */
export const INTENT_LINE: Partial<Record<CampaignIntent, ProductLine>> = {
  usage: 'credit_card',
  activation: 'credit_card',
  churn: 'credit_card',
  deposits: 'savings',
  salary: 'savings',
  reactivate: 'savings',
  autopay: 'savings',
  term_deposit: 'savings',
  debit_activation: 'debit_card',
  debit_usage: 'debit_card',
};

const GUIDE: Record<CampaignIntent, string> = {
  usage:
    'Get existing cardholders to use the card more. Goal: card transactions (Transaction Events / Transaction). Look at spend patterns, categories, frequency and recency. Levers: messages, then offers where words alone won\'t move a bucket.',
  activation:
    'Get cardholders to start using a card they have: the first transaction or activation. Goal: Transaction Events / Transaction (or Card Events / Card Activated when the brief is about activation itself). Look at new cardholders and those inactive since issue. Levers: messages and set-up links (activation, PIN, virtual card), a small first-spend offer where needed.',
  adoption:
    'Sell the product below: get customers to sign up for it. Goal: Product Events / Product Signed Up (the bank reports sign-ups; treat them as instant). Build buckets from who is eligible for the product and WHY each group would want it, from their data. Every message pitches the product, carries it (product: <id>) and links to its product page (link = the product\'s link). An offer is optional, to sweeten it.',
  churn:
    'Keep cardholders who are drifting away. Goal: card transactions (Transaction Events / Transaction) from at-risk customers. Look at declining spend, long gaps, complaints and fees coming due. Levers: messages, retention offers.',
  other: 'Whatever the brief asks for: set the goal, where to look and the levers from the brief.',
  deposits:
    "Grow balances in the bank's savings accounts. Scope: the savings accounts the brief names (or all of them). Goal: Account Events / Balance Reached (an average monthly balance at or above a level) or Deposit Made. Measure the average balance, never a single day's. Look at balances and their trend (amb_3m, balance_change_90d_pct), salary and idle money. Levers: messages at salary time, a balance-build offer that rewards growth over the starting balance. Never ask anyone below their minimum balance to move money out.",
  salary:
    "Get salary credited to the bank's savings accounts: win back salaried customers whose salary stopped (months_since_salary), and bring in salary that lands elsewhere. Scope: the salary account and other savings accounts. Goal: Account Events / Salary Credited. Levers: the salary account's benefits, an easy way to change the salary account with the employer, a salary-credit reward.",
  reactivate:
    "Wake up inoperative accounts (no transaction by the customer for 2+ years) and accounts going quiet (days_since_customer_txn). Scope: savings accounts. Goal: Account Events / Account Reactivated (any transaction the customer makes). RBI rules: reactivation is free, no minimum-balance charge applies to an inoperative account, KYC can be updated at any branch or by video. Never threaten charges or closure. Levers: one simple first action (a UPI payment, a small deposit), KYC help, a small reactivation reward.",
  autopay:
    "Get customers to set up autopay (UPI AutoPay, NACH, standing instructions) for bills, SIPs, EMIs and subscriptions from their savings account: the habit that makes it their main account. Scope: savings accounts. Goal: Account Events / Mandate Set Up. Look at bill payments made by hand, recurring UPI payments, and mandates revoked for low balance (help them first: a revoked mandate is a balance problem, not a sales lead). Levers: the convenience, an autopay cashback.",
  term_deposit:
    "Move idle money into an FD, an RD or an auto-sweep, and renew FDs that are maturing (fd_maturing_30d) before the money leaves. Scope: savings accounts. Goal: Account Events / FD/RD Opened. Look at money that stayed put (idle_balance) and customers without an FD (has_fd). Never suggest it to anyone whose balance would fall below the minimum. Levers: the better rate in plain words, sweep convenience, the bank's FD or RD offering (product: <id> when one is on the list).",
  debit_activation:
    "Get customers to activate their debit card and make a first purchase. Scope: debit cards (or the savings accounts they come with). Goal: Debit Card Events / Debit Card Activated, or Debit Card Transaction for a first purchase. Look at cards not activated (debit_activated) and how long since issue. Levers: one simple action (activate in the app, set the PIN, turn on online use), a small first-purchase reward.",
  debit_usage:
    "Get customers to use their debit card more: shop and online purchases. Scope: debit cards. Goal: Debit Card Events / Debit Card Transaction. Look at debit spend and purchases (debit_spend_90d, debit_txns_30d), top categories, and customers who pay only by UPI. Levers: the card's benefits (tiered by balance), a monthly-spend cashback, festive vouchers.",
};

export const isIntent = (v: unknown): v is CampaignIntent => typeof v === 'string' && (CAMPAIGN_INTENTS as string[]).includes(v);

/** The intent block for the APP STATUS. */
export function intentBlock(c: CampaignObject, tenant: Pick<TenantConfig, 'tenantId' | 'warehouse'> | null): string {
  const intent: CampaignIntent = isIntent(c.intent) ? c.intent : 'other';
  const lines = ['## What this campaign is for (chosen by the manager when creating it)', `- ${INTENT_LABEL[intent]}: ${GUIDE[intent]}`];
  if (intent === 'adoption') {
    const p = productsFor(tenant).find((x) => x.product_id === c.productId);
    lines.push(p ? `- The product: ${JSON.stringify(productForAgent(p, signalsFor(tenant)))}` : `- The product "${c.productId ?? ''}" is not on the bank's product list: ask the manager which product (list_products).`);
  }
  return lines.join('\n');
}

/**
 * What the item's product types mean for the design (bank-wide since 2026-12-02), in the APP STATUS so the fixed
 * prompt doesn't grow. Shown only for savings accounts and debit cards: a credit card item reads exactly as before.
 * The types come from the scope, or before it is set, from the intent.
 */
const LINE_GUIDE: Record<'savings' | 'debit_card', string> = {
  savings: `## Savings accounts in this item
- What counts: deposits and balances are judged on the average monthly balance (AMB, signal amb_3m), never one day's balance. Goals: Account Events (Deposit Made, Balance Reached, Salary Credited, Account Reactivated, Mandate Set Up, FD/RD Opened).
- The data: accounts, balances_monthly, account_txns (salary, UPI, ATM, bill pay, autopay, debit purchases), mandates, term_deposits; savings signals (amb_3m, balance_change_90d_pct, below_min_balance, idle_balance, salary_account, months_since_salary, inoperative, days_since_customer_txn, active_mandates, mandate_revoked_low_balance_90d, upi_txns_30d, has_fd, fd_maturing_30d, kyc_due).
- Timing: salary lands on the 1st or the last working day; ask for saving, autopay or an FD 1-3 days after it, when money is there.
- Rules: an inoperative account (2+ years without the customer's own transaction) costs nothing to reactivate and is never charged for a low balance: never threaten charges or closure. Never nudge anyone with a low balance to move money out. Balances are restricted signals: route on them, never quote someone's balance in a message.
- Offers: only savings offers (balance build, salary credit, autopay, first funding, reactivation) fit; list_incentives lists what fits this item's products.`,
  debit_card: `## Debit cards in this item
- What counts: Debit Card Events (Debit Card Activated, Debit Card Transaction).
- The data: debit_cards, and debit purchases in account_txns (channel POS or ECOM, with a category); debit signals (debit_activated, days_since_debit_issued, debit_spend_90d, debit_txns_30d, debit_top_category).
- Customers pay small amounts by UPI; the debit card wins in shops for mid-size bills and online where it earns rewards. One simple ask: activate, set the PIN, turn on online use, or make a first purchase.
- Debit benefits often depend on the account's average balance: say which tier a benefit needs.
- Offers: only debit offers (activation, debit spend) fit; list_incentives lists what fits this item's products.`,
};
export function productLineBlock(c: CampaignObject): string {
  const lines = c.scope ? linesOfScope(c.scope as never) : INTENT_LINE[isIntent(c.intent) ? c.intent : 'other'] ? [INTENT_LINE[c.intent as CampaignIntent]!] : [];
  const scopeAll = !!c.scope && 'all' in (c.scope as object);
  return (['savings', 'debit_card'] as const)
    .filter((l) => lines.includes(l) && !scopeAll)
    .map((l) => LINE_GUIDE[l])
    .join('\n\n');
}
