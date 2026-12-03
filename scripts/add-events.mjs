// Adds an `events` table to a bank's demo data warehouse: the events the bank sends us, one row per event.
//
//   node scripts/add-events.mjs <warehouse.db>      e.g. data/warehouse/yesbank.db
//
// What an event is (Nimit, 2026-12-02): what the customer does beyond account-level data (accounts, cards,
// balances, mandates and deposits flow in as files and are read from their own tables), plus their transactions:
// in the app, on an application, with customer support, in reply to a message, and each card or debit card
// transaction. The bank sends them as a stream or as daily files (docs/events.md).
//
// The demo has no feed, so this makes them up, seeded per customer (the same input always gives the same events),
// shaped by the customer's real data so they read true: active app users log in often, people who never activated
// a card open the card controls page, loan applications start and are abandoned, complaints follow failed payments.
//   App Login, Rewards Page Viewed, EMI Offers Viewed, Pre-approved Loan Viewed, Credit Limit Page Viewed,
//   Card Controls Opened, FD Calculator Used, Statement Viewed
//   Personal Loan Application Started / Abandoned / Submitted, Personal Loan Decision, Card Upgrade Abandoned,
//   Credit Limit Increase Requested, FD Booking Abandoned, Video KYC Dropped, EMI Conversion Abandoned
//   Card Declined, Card Added to Wallet, International Use Turned On, Foreign Transaction
//   UPI Payment Failed, Autopay Bounced, Card Bill Due in 3 Days
//   Login Failed, Support Ticket Raised, Support Ticket Closed, Chatbot Couldn't Help, Credit Score Checked,
//   Rewards Redeemed, NPS Answered, Replied, Offer Viewed
// Each with the attributes the library gives it (server/eventLibrary.ts), so a journey can filter on them.
//   Transaction             credit card transactions, last 92 days      {amount, category, merchant, region, type, is_emi}
//     One generic event (2026-12-03): region domestic | international, type purchase | refund | system. A journey
//     filters it ("a domestic purchase of ₹10,000 or more"); there is no special event per case (Large Purchase is gone).
//   Debit Card Transaction  debit card purchases, last 92 days          {amount, channel, category}
// The event names are the library's (server/eventLibrary.ts). Safe to re-run (the table is rebuilt).
import { DatabaseSync } from 'node:sqlite';

const [dbPath] = process.argv.slice(2);
if (!dbPath) {
  console.error('usage: node scripts/add-events.mjs <warehouse.db>');
  process.exit(1);
}
const db = new DatabaseSync(dbPath);
const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);

// The data's own "today": the last day anything happened.
const today = db.prepare('SELECT MAX(last_login_date) d FROM customers').get().d;
const DAY = 86400000;
const dateMinus = (d) => new Date(Date.parse(today) - d * DAY).toISOString().slice(0, 10);

// A small seeded generator per customer.
const seedOf = (s) => {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
};
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (r, list) => list[Math.floor(r() * list.length)];

const customers = db.prepare('SELECT customer_id, age, last_login_date, is_active FROM customers').all();
const inactiveCard = new Set(has('cards') ? db.prepare('SELECT customer_id FROM cards WHERE activated = 0').all().map((x) => x.customer_id) : []);
const revoked = new Set(has('mandates') ? db.prepare("SELECT customer_id FROM mandates WHERE status = 'revoked'").all().map((x) => x.customer_id) : []);
const saver = new Set(has('accounts') ? db.prepare('SELECT customer_id FROM accounts').all().map((x) => x.customer_id) : []);

db.exec('DROP TABLE IF EXISTS events');
db.exec(`CREATE TABLE events (
  customer_id TEXT NOT NULL,
  event TEXT NOT NULL,
  category TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  attributes TEXT NOT NULL DEFAULT '{}'
)`);
const ins = db.prepare('INSERT INTO events (customer_id, event, category, occurred_at, attributes) VALUES (?, ?, ?, ?, ?)');
const counts = {};
const add = (c, event, category, daysAgo, attrs) => {
  ins.run(c, event, category, dateMinus(Math.max(0, Math.floor(daysAgo))), JSON.stringify(attrs));
  counts[event] = (counts[event] ?? 0) + 1;
};

const PL_STEPS = ['Eligibility check', 'KYC', 'Income details', 'Document upload', 'Offer review', 'E-sign'];
const TOPICS = ['Card blocked', 'Payment failed', 'Charges', 'Reward points', 'Autopay', 'Statement'];
const MERCHANTS = ['Croma', 'Reliance Digital', 'Amazon', 'Flipkart', 'Tanishq', 'MakeMyTrip', 'IKEA'];
const CATS = ['grocery', 'fuel', 'online_shopping', 'travel', 'dining', 'electronics'];
const round = (x, to) => Math.round(x / to) * to;
// The bank's own card names, for card upgrades (cheapest first: an upgrade goes up the list).
const CARDS = has('logos') ? db.prepare('SELECT name FROM logos ORDER BY annual_fee').all().map((x) => String(x.name).replace(/^(YES BANK|YES|IndusInd Bank|IndusInd)\s+/i, '').replace(/\s+IndusInd Bank$/i, '')) : ['Classic', 'Gold', 'Platinum'];
const limitOf = new Map(customers.map((c) => [c.customer_id, 0]));
for (const r of db.prepare('SELECT customer_id, credit_limit FROM customers').all()) limitOf.set(r.customer_id, Number(r.credit_limit) || 100000);

db.exec('BEGIN');
for (const cu of customers) {
  const c = cu.customer_id;
  const r = rng(seedOf(c));
  const sinceLogin = Math.max(0, (Date.parse(today) - Date.parse(cu.last_login_date ?? today)) / DAY);
  const engaged = sinceLogin < 30;
  const platform = cu.age < 35 || r() < 0.6 ? 'Android' : 'iOS';
  const limit = limitOf.get(c) ?? 100000;
  const used = Math.round(15 + r() * 85);
  // App logins over the last 90 days: frequent for engaged customers, none since their last login.
  const logins = engaged ? 2 + Math.floor(r() * 10) : r() < 0.3 ? 1 : 0;
  for (let i = 0; i < logins; i++) {
    const ago = i === 0 ? sinceLogin : sinceLogin + r() * (90 - sinceLogin);
    add(c, 'App Login', 'App Events', ago, { platform, 'days since last login': i === logins - 1 ? Math.round(5 + r() * 60) : Math.round(1 + r() * 9) });
    // What they look at while in the app.
    const x = r();
    if (x < 0.18) add(c, 'Rewards Page Viewed', 'App Events', ago, { 'points balance': round(500 + r() * 40000, 10), 'points expiring in 60 days': r() < 0.3 ? round(r() * 5000, 10) : 0, 'minutes on page': Math.round(1 + r() * 6) });
    else if (x < 0.28) add(c, 'Statement Viewed', 'App Events', ago, { statement: saver.has(c) && r() < 0.4 ? 'Savings account' : 'Credit card', 'amount due': round(2000 + r() * 90000, 100) });
    else if (x < 0.34) add(c, 'EMI Offers Viewed', 'App Events', ago, { 'eligible purchases': 1 + Math.floor(r() * 4), 'largest eligible amount': round(5000 + r() * 80000, 100), 'converted on the page': r() < 0.2 });
    else if (x < 0.39) add(c, 'Credit Limit Page Viewed', 'App Events', ago, { 'current limit': limit, 'limit used': used });
    else if (x < 0.43) add(c, 'Card Controls Opened', 'App Events', ago, { 'online use on': !inactiveCard.has(c) && r() < 0.7, 'international use on': r() < 0.2, 'contactless on': r() < 0.6 });
    else if (x < 0.47 && saver.has(c)) add(c, 'FD Calculator Used', 'App Events', ago, { 'amount entered': round(25000 + r() * 500000, 5000), 'tenure entered': [6, 12, 18, 24, 36][Math.floor(r() * 5)], 'rate shown': [6.5, 7, 7.1, 7.25, 7.5][Math.floor(r() * 5)] });
    else if (x < 0.5) add(c, 'Pre-approved Loan Viewed', 'App Events', ago, { 'pre-approved amount': round(50000 + r() * 950000, 10000), 'interest rate': [10.5, 11.25, 12, 13.5][Math.floor(r() * 4)], 'days until the offer lapses': Math.round(3 + r() * 40) });
  }
  // A personal loan application: started, then abandoned at a step (about half) or submitted and decided.
  if (r() < (engaged ? 0.07 : 0.015)) {
    const amount = round(50000 + r() * 950000, 10000);
    const tenure = [12, 24, 36, 48, 60][Math.floor(r() * 5)];
    const pre = r() < 0.4;
    const ago = r() * 60;
    add(c, 'Personal Loan Application Started', 'Application Events', ago, { 'amount requested': amount, tenure, 'pre-approved': pre, channel: r() < 0.85 ? 'App' : 'Web' });
    if (r() < (pre ? 0.4 : 0.6)) add(c, 'Personal Loan Application Abandoned', 'Application Events', ago - 0.02, { step: pick(r, PL_STEPS), 'amount requested': amount, tenure, 'pre-approved': pre, 'minutes spent': Math.round(2 + r() * 25) });
    else {
      add(c, 'Personal Loan Application Submitted', 'Application Events', ago - r(), { 'amount requested': amount, tenure });
      const d = r();
      add(c, 'Personal Loan Decision', 'Application Events', ago - 1 - r() * 2, { decision: d < 0.6 ? 'Approved' : d < 0.85 ? 'Declined' : 'More documents needed', 'amount approved': d < 0.6 ? round(amount * (0.7 + r() * 0.3), 10000) : 0 });
    }
  }
  if (used > 80 && r() < 0.1) add(c, 'Credit Limit Increase Requested', 'Application Events', r() * 60, { 'current limit': limit, 'limit asked for': round(limit * (1.3 + r()), 10000), decision: pick(r, ['Approved', 'Approved', 'Declined', 'Pending']) });
  if (engaged && CARDS.length > 1 && r() < 0.02) {
    const k = Math.floor(r() * (CARDS.length - 1));
    const to = CARDS[k + 1 + Math.floor(r() * (CARDS.length - 1 - k))];
    add(c, 'Card Upgrade Abandoned', 'Application Events', r() * 60, { 'from card': CARDS[k], 'to card': to, step: pick(r, ['Card chosen', 'KYC', 'Income details', 'Document upload', 'Offer review']) });
  }
  if (saver.has(c) && r() < 0.025) add(c, 'FD Booking Abandoned', 'Application Events', r() * 60, { amount: round(25000 + r() * 500000, 5000), tenure: [6, 12, 18, 24, 36][Math.floor(r() * 5)], step: pick(r, ['Amount and tenure', 'Nominee', 'Payment']) });
  if (r() < 0.01) add(c, 'Video KYC Dropped', 'Application Events', r() * 60, { reason: pick(r, ['Network', 'No agent available', 'Document not ready', 'Left the call']), for: pick(r, ['Savings account', 'Credit card', 'Personal loan']) });
  if (r() < 0.03) add(c, 'EMI Conversion Abandoned', 'Journey Events', r() * 60, { 'purchase amount': round(8000 + r() * 90000, 100), merchant: pick(r, MERCHANTS), 'tenure picked': [3, 6, 9, 12][Math.floor(r() * 4)], step: pick(r, ['Purchase chosen', 'Tenure chosen', 'OTP']) });
  // Cards and payments.
  if (r() < 0.08) {
    const reason = used > 90 && r() < 0.6 ? 'Over limit' : pick(r, ['Online use off', 'International use off', 'Wrong PIN', 'Expired card', 'Suspected fraud']);
    add(c, 'Card Declined', 'Card Events', r() * 90, { reason, amount: round(500 + r() * 30000, 10), where: reason === 'International use off' ? 'Abroad' : reason === 'Online use off' ? 'Online' : pick(r, ['In store', 'Online']), 'merchant category': pick(r, CATS) });
  }
  if (engaged && r() < 0.05) add(c, 'Card Added to Wallet', 'Card Events', r() * 90, { wallet: platform === 'iOS' ? 'Apple Pay' : 'Google Pay' });
  if (r() < 0.02) {
    const ago = r() * 90;
    add(c, 'International Use Turned On', 'Card Events', ago, { card: 'Credit card' });
    if (r() < 0.6) add(c, 'Foreign Transaction', 'Card Events', ago - 2 - r() * 5, { country: pick(r, ['UAE', 'Thailand', 'Singapore', 'UK', 'USA']), amount: round(2000 + r() * 40000, 10), 'first abroad this year': r() < 0.7 });
  }
  if (saver.has(c) && r() < (revoked.has(c) ? 0.5 : 0.03)) add(c, 'UPI Payment Failed', 'Payment Events', r() * 90, { reason: revoked.has(c) ? 'Low balance' : pick(r, ['Low balance', 'Wrong UPI PIN', 'Bank server down', 'Limit reached']), amount: round(200 + r() * 15000, 10), 'paid to': r() < 0.6 ? 'Merchant' : 'Person' });
  if (revoked.has(c) && r() < 0.6) add(c, 'Autopay Bounced', 'Payment Events', r() * 60, { mandate: pick(r, ['UPI AutoPay', 'NACH', 'Card']), biller: pick(r, ['Electricity', 'Mobile and broadband', 'Insurance premium', 'Mutual fund SIP', 'OTT subscription']), amount: round(300 + r() * 5000, 10), reason: 'Low balance' });
  if (r() < 0.25) add(c, 'Card Bill Due in 3 Days', 'Payment Events', r() * 30, { 'amount due': round(1000 + r() * 80000, 10), 'minimum due': round(200 + r() * 4000, 10), 'autopay set up': r() < 0.35 });
  // Security and service.
  if (r() < 0.05) add(c, 'Login Failed', 'Security Events', sinceLogin + r() * 10, { method: pick(r, ['MPIN', 'Password', 'Biometric']), attempts: 3 + Math.floor(r() * 3) });
  if (r() < (revoked.has(c) ? 0.25 : 0.04)) {
    const ago = r() * 90;
    const topic = revoked.has(c) && r() < 0.6 ? 'Autopay' : pick(r, TOPICS);
    add(c, 'Support Ticket Raised', 'Service Events', ago, { topic, channel: pick(r, ['App', 'Call', 'Email', 'Branch']) });
    if (r() < 0.8) {
      const days = Math.round(1 + r() * 12);
      add(c, 'Support Ticket Closed', 'Service Events', Math.max(0, ago - days), { topic, 'days open': days, 'resolved first time': r() < 0.6 });
    }
  }
  if (r() < 0.03) add(c, "Chatbot Couldn't Help", 'Service Events', r() * 60, { topic: pick(r, TOPICS), 'handed to a person': r() < 0.5 });
  // Engagement and replies.
  if (engaged && r() < 0.06) add(c, 'Credit Score Checked', 'Engagement Events', r() * 60, { 'score band': pick(r, ['Below 650', '650 to 749', '750 and above', '750 and above']), 'change since last check': Math.round(-20 + r() * 40) });
  if (engaged && r() < 0.04) add(c, 'Rewards Redeemed', 'Engagement Events', r() * 90, { points: round(500 + r() * 20000, 10), 'redeemed for': pick(r, ['Statement credit', 'Vouchers', 'Air miles', 'Products']) });
  if (r() < 0.03) add(c, 'NPS Answered', 'Engagement Events', r() * 90, { score: Math.floor(r() * 11), about: pick(r, ['App', 'Card', 'Branch', 'Customer care']) });
  if (r() < 0.06) add(c, 'Replied', 'Message Events', r() * 60, { reply: pick(r, ['Interested', 'Call me', 'Not now', 'NO']), channel: r() < 0.8 ? 'WhatsApp' : 'SMS' });
  if (engaged && r() < 0.15) add(c, 'Offer Viewed', 'Offer Events', r() * 45, { offer: pick(r, ['EMI conversion', 'Fuel surcharge waiver', 'Bonus reward points', 'FD rate bonus']), 'days until it ends': Math.round(2 + r() * 30) });
}
db.exec('COMMIT');

// Transactions, from the bank's own transaction data (the same rows the warehouse holds).
const fromSql = (event, category, select) => {
  const before = db.prepare('SELECT COUNT(*) n FROM events').get().n;
  db.exec(`INSERT INTO events (customer_id, event, category, occurred_at, attributes) ${select}`);
  counts[event] = db.prepare('SELECT COUNT(*) n FROM events').get().n - before;
};
if (has('transactions')) {
  const recent = `transaction_date >= date((SELECT MAX(transaction_date) FROM transactions), '-92 days')`;
  // Seeded from the transaction id, so a re-run gives the same: travel is abroad 1 in 5 times, anything else 1 in 50.
  const nn = `CAST(substr(transaction_id, -2) AS INTEGER)`;
  const region = `CASE WHEN (category = 'travel' AND ${nn} < 20) OR ${nn} < 2 THEN 'international' ELSE 'domestic' END`;
  fromSql('Transaction', 'Transaction Events', `SELECT customer_id, 'Transaction', 'Transaction Events', transaction_date, json_object('amount', amount, 'category', category, 'merchant', merchant, 'region', ${region}, 'type', 'purchase', 'is_emi', is_emi) FROM transactions WHERE ${recent}`);
  // Refunds: about 2 in 100 purchases, 3 days later. System entries: a fee, interest or cashback credited, about 1 in 200.
  fromSql('Transaction (refunds)', 'Transaction Events', `SELECT customer_id, 'Transaction', 'Transaction Events', date(transaction_date, '+3 days'), json_object('amount', amount, 'category', category, 'merchant', merchant, 'region', ${region}, 'type', 'refund', 'is_emi', 0) FROM transactions WHERE ${recent} AND ${nn} IN (7, 57) AND date(transaction_date, '+3 days') <= (SELECT MAX(transaction_date) FROM transactions)`);
  fromSql('Transaction (system)', 'Transaction Events', `SELECT customer_id, 'Transaction', 'Transaction Events', transaction_date, json_object('amount', CASE substr(transaction_id, -3, 1) WHEN '1' THEN 499 WHEN '2' THEN round(amount * 0.035, 2) ELSE round(amount * 0.01, 2) END, 'category', 'fees and charges', 'merchant', 'YES BANK', 'region', 'domestic', 'type', 'system', 'is_emi', 0) FROM transactions WHERE ${recent} AND substr(transaction_id, -3) IN ('123', '456')`);
}
if (has('account_txns'))
  fromSql('Debit Card Transaction', 'Debit Card Events', `SELECT customer_id, 'Debit Card Transaction', 'Debit Card Events', txn_date, json_object('amount', amount, 'channel', channel, 'category', category) FROM account_txns WHERE debit_card_id IS NOT NULL AND txn_date >= date((SELECT MAX(txn_date) FROM account_txns), '-92 days')`);

db.exec('CREATE INDEX events_event_time ON events (event, occurred_at)');
db.exec('CREATE INDEX events_customer ON events (customer_id, event)');
for (const [e, n] of Object.entries(counts)) console.log(e.padEnd(24), n);
console.log('total', db.prepare('SELECT COUNT(*) n FROM events').get().n, 'up to', today);
