// What a new campaign is for, chosen in the "Create new campaign" modal, held
// until the campaign's first message carries it to the server (which stores it
// on the campaign). Per browser session; an in-memory copy covers a blocked
// sessionStorage.
import type { CampaignKind } from './kind';

export type CampaignIntent =
  | 'usage' | 'activation' | 'adoption' | 'churn' | 'other'
  | 'deposits' | 'salary' | 'reactivate' | 'autopay' | 'term_deposit' | 'debit_activation' | 'debit_usage'
  // 2026-12-03: the full lifecycle per product, cross-bank goals, and campaign occasions.
  | 'reactivate_card' | 'emi' | 'rewards' | 'first_funding' | 'savings_churn' | 'debit_reactivate'
  | 'upgrade' | 'digital' | 'service'
  | 'festive' | 'limited_offer' | 'event' | 'launch' | 'test_idea'
  // A custom use case under every product (2026-12-03): 'other' is credit cards' (its original meaning).
  | 'custom_savings' | 'custom_debit' | 'custom_bank';
export interface IntentChoice {
  intent: CampaignIntent;
  productId?: string;
  /** The brief typed (or picked) in the modal's last step: sent as the campaign's first message. */
  brief?: string;
  /** Flow (always on) or campaign (one-time): the page it was created from. */
  kind?: CampaignKind;
}

/**
 * Ready-made briefs per intent, offered in the modal's last step, written for
 * the kind being created: a flow's brief says who joins and what they should
 * do within days of joining; a campaign's names a window and a hook. Picking
 * one fills the box; it stays editable.
 */
type Suggestion = { title: string; brief: string };
export const BRIEF_SUGGESTIONS: Record<CampaignKind, Partial<Record<CampaignIntent, Suggestion[]>>> = {
  flow: {
    usage: [
      { title: 'Light users become regulars', brief: 'An always-on journey for light users: cardholders who used the card only 1 to 3 times in the last 90 days join as they fall into that group. Success is a second transaction within 30 days of joining. WhatsApp first, SMS as backup, at most 4 messages each.' },
      { title: 'Try a new category', brief: 'An always-on journey for cardholders who use the card in only one category (for example only fuel): they join once they have done so for 60 days. Success is a transaction in a new category within 21 days of joining. At most 3 messages each.' },
      { title: 'Spend dips below usual', brief: 'An always-on journey for active cardholders whose spend this month is running well below their usual level. Success is their spend recovering within 30 days of joining. WhatsApp first, at most 3 messages each, offers from our menu if they help, within a monthly budget.' },
    ],
    activation: [
      { title: 'Welcome every new cardholder', brief: 'An always-on welcome journey: every new cardholder joins on the day the card is issued. Success is the first transaction within 30 days of joining. WhatsApp first, SMS as backup, at most 4 messages each. A small first-spend offer from our menu is fine.' },
      { title: 'Issued but not used after 14 days', brief: 'An always-on journey for new cards still unused 14 days after issue: they join on day 14. Success is the first transaction within 21 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
      { title: 'First online purchase', brief: 'An always-on journey for cardholders who have used the card in stores but never online: they join after their third in-store transaction. Success is a first online transaction within 30 days of joining. At most 3 messages each.' },
    ],
    churn: [
      { title: 'Regulars who go quiet', brief: 'An always-on journey for cardholders who used the card regularly but have not transacted for 45 days: they join on day 45. Success is a transaction within 30 days of joining. WhatsApp and SMS, at most 4 messages each. Offers from our menu are fine, within a monthly budget.' },
      { title: 'Spend halves', brief: 'An always-on journey that catches cardholders whose monthly spend has dropped by half or more against their usual level. Success is their spend recovering within 45 days of joining. WhatsApp first, SMS as backup, at most 4 messages each.' },
      { title: 'Annual fee coming due', brief: 'An always-on journey for cardholders whose annual fee is due in 30 days and who use the card little: they join 30 days before the fee date. Success is a transaction before the fee is charged. At most 3 messages each.' },
    ],
    adoption: [
      { title: 'Newly eligible customers', brief: 'An always-on journey selling {product}: customers join as soon as they become eligible for it. Success is a sign-up within 30 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
      { title: 'After a trigger moment', brief: 'An always-on journey selling {product} to customers right after the moment they are most likely to need it (for example a large purchase). Success is a sign-up within 14 days of joining. At most 2 messages each, helpful in tone.' },
      { title: 'Steady cross-sell', brief: 'An always-on journey selling {product} to active customers who use their card or account regularly, as they reach 6 months with the bank. Success is a sign-up within 30 days of joining. WhatsApp first, at most 3 messages each.' },
    ],
    reactivate_card: [
      { title: 'Regulars gone quiet for 60 days', brief: 'An always-on journey for cardholders who used the card at least monthly but have not transacted in 60 days: they join on day 60. Success is a transaction within 30 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
      { title: 'Dormant for 6 months', brief: 'An always-on journey for cards unused for 6 months: they join as they reach 6 months. Success is any transaction within 45 days of joining. At most 3 messages each; a small comeback offer from our menu if words alone do not move them.' },
      { title: 'Moved spend to UPI', brief: 'An always-on journey for cardholders whose card spend stopped while their UPI payments kept going: they join after 45 days without a card transaction. Success is a card transaction within 30 days of joining. WhatsApp first, at most 3 messages each.' },
    ],
    emi: [
      { title: 'Big purchase to EMI', brief: 'An always-on journey: cardholders join right after a purchase of ₹10,000 or more. Success is converting it into an EMI within 14 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
      { title: 'Viewed EMI offers, did not convert', brief: 'An always-on journey for cardholders who opened the EMI offers page and did not convert: they join the day after. Success is an EMI conversion within 7 days of joining. At most 2 messages each.' },
      { title: 'High balance, paying the minimum', brief: 'An always-on journey for cardholders who paid only the minimum due twice in a row: they join after the second time. Success is converting the balance into an EMI within 21 days of joining. At most 3 messages each.' },
    ],
    rewards: [
      { title: 'Rewards about to expire', brief: 'An always-on journey for cardholders whose reward points expire in the next 45 days: they join 45 days before expiry. Success is redeeming points before they expire. At most 3 messages each.' },
      { title: 'Big balance, never redeemed', brief: 'An always-on journey for cardholders with over 5,000 points who have never redeemed: they join as they cross 5,000. Success is a first redemption within 30 days of joining. WhatsApp first, at most 3 messages each.' },
      { title: 'Viewed rewards, did not redeem', brief: 'An always-on journey for cardholders who opened the rewards page and left without redeeming: they join the day after. Success is a redemption within 7 days of joining. At most 2 messages each.' },
    ],
    first_funding: [
      { title: 'New account, no money in yet', brief: 'An always-on journey for new savings accounts with no deposit 3 days after opening: they join on day 3. Success is a first deposit within 21 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
      { title: 'Funded, but below minimum balance', brief: 'An always-on journey for new accounts funded below the minimum balance in their first month: they join at the end of month one. Success is an average balance at or above the minimum in month two. At most 3 messages each.' },
    ],
    savings_churn: [
      { title: 'Money moving out', brief: 'An always-on journey for savings customers who moved more than half their balance to another bank in a month: they join as it happens. Success is their average balance recovering within 60 days of joining. At most 3 messages each; never pressure.' },
      { title: 'Closure request started', brief: 'An always-on journey for customers who started closing their account in the app or branch: they join the same day. Success is the account still open and in use 30 days later. One call-back offer, at most 2 messages.' },
    ],
    debit_reactivate: [
      { title: 'Debit card unused for 90 days', brief: 'An always-on journey for activated debit cards unused for 90 days while the account stays active: they join on day 90. Success is a debit card purchase within 30 days of joining. WhatsApp first, at most 3 messages each.' },
    ],
    upgrade: [
      { title: 'Ready for a better card', brief: 'An always-on journey for cardholders whose spend has outgrown their card (over ₹50,000 a month for 3 months): they join as they qualify. Success is an upgrade within 30 days of joining. At most 3 messages each.' },
      { title: 'Balance fits a higher account', brief: 'An always-on journey for savings customers whose average balance has met a higher variant\'s minimum for 3 months: they join as they qualify. Success is moving to that variant within 30 days of joining. At most 3 messages each.' },
      { title: 'Abandoned an upgrade', brief: 'An always-on journey for cardholders who started a card upgrade and stopped: they join the day after. Success is the upgrade submitted within 7 days of joining. At most 2 messages each.' },
    ],
    digital: [
      { title: 'Never used the app', brief: 'An always-on journey for customers who have not signed in to the app 30 days after opening an account or getting a card: they join on day 30. Success is a first app sign-in within 21 days of joining. SMS and WhatsApp, at most 3 messages each.' },
      { title: 'Card not in a wallet', brief: 'An always-on journey for active cardholders who have not added the card to a phone wallet: they join after their third card purchase. Success is the card added to a wallet within 14 days of joining. At most 2 messages each.' },
      { title: 'Paper statements to e-statements', brief: 'An always-on journey for customers still on paper statements: they join after their next statement. Success is switching to e-statements within 30 days of joining. At most 2 messages each.' },
    ],
    service: [
      { title: 'KYC due', brief: 'An always-on journey for customers whose KYC update is due in 60 days: they join 60 days before. Success is KYC updated before the due date. SMS and WhatsApp, at most 4 messages each, with video KYC as the easy route.' },
      { title: 'No nominee', brief: 'An always-on journey for savings customers with no nominee on the account: they join 30 days after opening. Success is a nominee added within 30 days of joining. At most 2 messages each.' },
      { title: 'Contact details out of date', brief: 'An always-on journey for customers whose messages keep failing to deliver: they join after 3 failed deliveries. Success is updated contact details within 21 days of joining. At most 2 messages each, by the channel that still works.' },
    ],
    other: [
      { title: 'Credit limit increase', brief: 'An always-on journey for cardholders who keep using over 80% of their limit and pay on time: they join as they qualify. Success is accepting a limit increase within 21 days of joining. At most 2 messages each.' },
      { title: 'Late payers to autopay', brief: 'An always-on journey for cardholders who paid a bill late: they join after the late payment. Success is autopay set up within 30 days of joining. WhatsApp first, at most 3 messages each.' },
    ],
    deposits: [
      { title: 'Salary day, save a little', brief: 'An always-on journey for salaried savings customers whose balance runs down to near zero before the next salary: they join the day salary lands. Success is a higher average monthly balance within 60 days of joining. WhatsApp first, at most 3 messages each.' },
      { title: 'Balance slipping', brief: 'An always-on journey for savings customers whose average balance fell by 30% or more over 3 months: they join as they fall into that group. Success is their average balance recovering within 60 days. WhatsApp first, at most 3 messages each, a balance-build offer if it helps.' },
    ],
    salary: [
      { title: 'Salary stopped', brief: 'An always-on journey for salaried customers whose salary has not been credited for 2 months: they join as the second month passes. Success is a salary credit within 60 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
    ],
    reactivate: [
      { title: 'Going quiet', brief: 'An always-on journey for savings customers who have not made a transaction themselves in 6 months: they join as they reach 6 months. Success is any transaction they make within 30 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
    ],
    autopay: [
      { title: 'Bills by hand to autopay', brief: 'An always-on journey for savings customers who paid 2 or more bills by hand last month and have no autopay: they join as they qualify. Success is an autopay mandate set up within 30 days of joining. WhatsApp first, at most 3 messages each.' },
      { title: 'Autopay stopped for low balance', brief: 'An always-on journey for customers whose autopay was revoked because the balance was too low: they join the day after. Success is the mandate set up again within 30 days. Helpful, never pushy. At most 2 messages each.' },
    ],
    term_deposit: [
      { title: 'FD maturing', brief: 'An always-on journey for customers whose FD matures in the next 30 days: they join 30 days before maturity. Success is the FD renewed or a new FD opened within 45 days of joining. WhatsApp first, at most 3 messages each.' },
      { title: 'Idle money to FD', brief: 'An always-on journey for savings customers with over ₹1 lakh that has stayed put for 3 months and no FD: they join as they qualify. Success is an FD opened within 30 days of joining. WhatsApp first, at most 3 messages each.' },
    ],
    debit_activation: [
      { title: 'New debit card', brief: 'An always-on journey for customers whose new debit card is not activated within 7 days of issue: they join on day 7. Success is the card activated within 21 days of joining. WhatsApp first, SMS as backup, at most 3 messages each.' },
    ],
    debit_usage: [
      { title: 'UPI only to debit too', brief: 'An always-on journey for active savings customers who pay only by UPI and have not used their debit card in 90 days: they join as they qualify. Success is a debit card purchase within 30 days of joining. At most 3 messages each.' },
    ],
  },
  campaign: {
    usage: [
      { title: 'Festive spend push', brief: 'A one-time festive campaign for the next 3 weeks: more card spend from active cardholders who spend below ₹5,000 a month. Success is the total extra spend by the end date. WhatsApp first, SMS as backup, at most 4 messages each. Offers from our menu, within a total budget.' },
      { title: 'Quarter-end spend sprint', brief: 'A one-time 2-week push before the quarter ends: get light users (1 to 3 transactions in the last 90 days) to transact again. Success is the number who transact by the end date. At most 3 messages each, with a last call 2 days before the end.' },
      { title: 'Big sale season', brief: 'A one-time campaign around the upcoming online sale season, for the sale weeks: get cardholders to shop online with the card. Success is total online spend by the end date. WhatsApp first, at most 4 messages each.' },
    ],
    activation: [
      { title: 'Clear the unused-card backlog', brief: 'A one-time 6-week campaign to activate every active credit card that has never been used, whatever its age. Split them by how long the card has sat unused. Success is the number of first transactions by the end date. WhatsApp first, SMS as backup, at most 4 messages each.' },
      { title: 'Festive first purchase', brief: 'A one-time festive campaign for the next 4 weeks: get cardholders who have never used their card to make the first purchase for the festival. Success is first transactions by the end date. A first-spend offer from our menu that ends with the campaign is fine.' },
      { title: 'First online purchase drive', brief: 'A one-time 4-week campaign to get in-store-only cardholders to make a first online purchase. Success is the number of first online transactions by the end date. At most 3 messages each.' },
    ],
    churn: [
      { title: 'Win-back drive', brief: 'A one-time 8-week win-back campaign for cardholders who used the card regularly but have not transacted in the last 45 days. Success is the number who transact by the end date. WhatsApp and SMS, at most 4 messages each. Offers from our menu that end with the campaign are fine.' },
      { title: 'Dormant cards before year end', brief: 'A one-time 6-week campaign before the year ends for cards unused in 6 months or more. Success is any transaction by the end date. At most 3 messages each, with a last call a few days before the end.' },
      { title: 'Spend recovery push', brief: 'A one-time 6-week campaign for cardholders whose monthly spend has dropped by half or more. Success is total recovered spend by the end date. WhatsApp first, SMS as backup, at most 4 messages each.' },
    ],
    adoption: [
      { title: 'Launch push', brief: 'A one-time 6-week launch campaign selling {product} to the customers most likely to need it. Success is the number of sign-ups by the end date. WhatsApp first, SMS as backup, at most 3 messages each.' },
      { title: 'Limited-time offer', brief: 'A one-time 4-week campaign selling {product} to active customers, with an offer from our menu that ends with the campaign. Success is sign-ups by the end date. WhatsApp first, at most 3 messages each.' },
      { title: 'A short, focused push', brief: 'A one-time two-week push to sell {product} to the best-fit customers. Success is sign-ups by the end date. At most 2 messages each, WhatsApp first.' },
    ],
    festive: [
      { title: 'Diwali spend push', brief: 'A Diwali campaign over the festive weeks for cardholders who spend below ₹5,000 a month: more card spend, with offers from our menu where they help. Success is total extra card spend by the end date. WhatsApp first, SMS as backup, at most 4 messages each.' },
      { title: 'Christmas travel and dining', brief: 'A Christmas to New Year campaign: more card spend on travel and dining from cardholders who travelled or dined out last year. Success is travel and dining spend by the end date. At most 3 messages each.' },
      { title: 'Year-end fee waiver push', brief: 'A one-time campaign for the last 6 weeks of the year: cardholders close to their annual fee waiver spend get there before the year ends. Success is the number who reach the waiver by the end date. At most 3 messages each, with a last call 3 days before the end.' },
    ],
    limited_offer: [
      { title: 'Cashback for 3 weeks', brief: 'A one-time 3-week campaign promoting a cashback offer from our menu to active cardholders. Success is offer take-up by the end date. WhatsApp first, at most 3 messages each, the last one 2 days before it ends.' },
      { title: 'Bonus FD rate this month', brief: 'A one-time 4-week campaign promoting a bonus FD rate to savings customers with idle balances. Success is FDs opened by the end date. At most 3 messages each. Never to anyone near their minimum balance.' },
    ],
    event: [
      { title: 'Cricket season', brief: 'A campaign for the cricket season: more card spend on food delivery, streaming and match-day shopping. Success is total spend in those categories by the end date. WhatsApp first, at most 4 messages each, timed around big matches.' },
      { title: 'Big online sale', brief: 'A one-time campaign around the upcoming online sale weeks: get cardholders to shop online with the card, with partner offers from our menu. Success is total online spend by the end date. At most 4 messages each.' },
    ],
    launch: [
      { title: 'New card launch', brief: 'A one-time 6-week launch campaign for a new card: tell the customers it suits best and get them to apply. Success is applications by the end date. WhatsApp first, at most 3 messages each.' },
      { title: 'New app feature', brief: 'A one-time 4-week campaign introducing a new app feature to the customers who will use it most. Success is the number who try it by the end date. At most 2 messages each.' },
    ],
    test_idea: [
      { title: 'Does a reminder alone work?', brief: 'A one-time 4-week test: a plain reminder with no offer, against a control group, for light cardholders. Success is the difference in spend against control by the end date. At most 2 messages each.' },
      { title: 'Which message wins?', brief: 'A one-time 3-week A/B test of two message angles (rewards against convenience) for inactive cardholders. Success is the conversion rate of each by the end date. At most 2 messages each.' },
    ],
    reactivate_card: [
      { title: 'Win-back drive', brief: 'A one-time 8-week win-back campaign for cardholders who used the card regularly but have not transacted in the last 45 days. Success is the number who transact by the end date. WhatsApp and SMS, at most 4 messages each. Offers from our menu that end with the campaign are fine.' },
      { title: 'Dormant cards before year end', brief: 'A one-time 6-week campaign before the year ends for cards unused in 6 months or more. Success is any transaction by the end date. At most 3 messages each, with a last call a few days before the end.' },
    ],
    emi: [
      { title: 'EMI conversion drive', brief: 'A one-time 6-week campaign: get cardholders who made a big purchase (₹10,000 or more) in the last 30 days to convert it into an EMI. Success is EMI conversions by the end date. At most 3 messages each.' },
      { title: 'Festive EMI', brief: 'A one-time festive campaign: turn big festive purchases into EMIs, with a reduced-interest offer from our menu that ends with the campaign. Success is EMI conversions by the end date. At most 3 messages each.' },
    ],
    upgrade: [
      { title: 'Upgrade month', brief: 'A one-time 4-week campaign inviting cardholders whose spend has outgrown their card to upgrade. Success is upgrades by the end date. At most 3 messages each.' },
    ],
    service: [
      { title: 'KYC before the deadline', brief: 'A one-time campaign before a KYC deadline: every customer with KYC due updates it in time. Success is the share updated by the deadline. SMS and WhatsApp, at most 4 messages each, with video KYC as the easy route.' },
      { title: 'Add a nominee', brief: 'A one-time 4-week drive to get savings customers with no nominee to add one. Success is nominees added by the end date. At most 2 messages each.' },
    ],
    other: [
      { title: 'Credit limit increase push', brief: 'A one-time 4-week campaign offering a limit increase to cardholders who use over 80% of their limit and pay on time. Success is increases accepted by the end date. At most 2 messages each.' },
      { title: 'Autopay sign-up month', brief: 'A one-time 4-week campaign to get cardholders who pay their bill manually to set up autopay. Success is the number of autopay set-ups by the end date. WhatsApp first, at most 3 messages each.' },
    ],
    deposits: [
      { title: 'Quarter-end balance build', brief: 'A one-time 6-week campaign to grow savings balances: customers with ₹10,000 to ₹2 lakh average balance grow it by ₹25,000 or more by the end date. Success is total balance growth by the end date. WhatsApp first, a balance-build offer from our menu, within a total budget.' },
    ],
    salary: [
      { title: 'Move your salary here', brief: 'A one-time 6-week campaign for savings customers with no salary credit who receive regular large transfers in: get them to make this their salary account. Success is salary credits by the end date. WhatsApp first, at most 3 messages each.' },
    ],
    reactivate: [
      { title: 'Wake up inoperative accounts', brief: 'A one-time 6-week campaign for inoperative savings accounts: get customers to make one transaction to reactivate (it is free; KYC can be updated by video). Success is the number reactivated by the end date. SMS and WhatsApp, at most 3 messages each.' },
    ],
    autopay: [
      { title: 'Autopay month', brief: 'A one-time 4-week campaign to get savings customers to set up autopay for bills, SIPs and subscriptions. Success is the number of mandates set up by the end date. WhatsApp first, at most 3 messages each, an autopay cashback if it helps.' },
    ],
    term_deposit: [
      { title: 'Tax-saving FD season', brief: 'A one-time campaign for January to March: get savings customers with idle balances to open a tax-saving FD. Success is FDs opened by the end date. WhatsApp first, at most 3 messages each. Never to anyone near their minimum balance.' },
    ],
    debit_activation: [
      { title: 'Clear the unactivated debit backlog', brief: 'A one-time 4-week campaign to get customers who never activated their debit card to activate it and make a first purchase. Success is activations by the end date. WhatsApp first, SMS as backup, at most 3 messages each.' },
    ],
    debit_usage: [
      { title: 'Festive debit spend', brief: 'A one-time festive campaign for the next 4 weeks: more debit card spend from active savings customers, with a spend milestone offer from our menu. Success is total debit spend by the end date. WhatsApp first, at most 4 messages each.' },
    ],
  },
};

/** Every intent with a plain name (old items included); the pickers below word them per kind. */
export const INTENTS: { key: CampaignIntent; label: string; hint: string }[] = [
  { key: 'usage', label: 'Increase card usage', hint: 'Get cardholders to use the card more often, or for more.' },
  { key: 'activation', label: 'Activate the card', hint: 'Get cardholders to start using a card they already have.' },
  { key: 'reactivate_card', label: 'Reactivate the card', hint: 'Win back cardholders whose card has gone quiet.' },
  { key: 'churn', label: 'Reduce churn', hint: 'Keep cardholders who are drifting away or about to close.' },
  { key: 'emi', label: 'Convert big purchases to EMI', hint: 'Turn big purchases and high balances into EMIs.' },
  { key: 'rewards', label: 'Redeem rewards', hint: 'Get points redeemed before they expire.' },
  { key: 'first_funding', label: 'First deposit activation', hint: 'Get money into a newly opened account.' },
  { key: 'deposits', label: 'Grow the balance', hint: 'Grow average balances in savings accounts.' },
  { key: 'reactivate', label: 'Reactivate inoperative accounts', hint: 'Wake up quiet and inoperative accounts. Reactivating is free.' },
  { key: 'savings_churn', label: 'Reduce account churn', hint: 'Stop closures and money leaving for another bank.' },
  { key: 'salary', label: 'Bring salary in', hint: 'Win back salaries that stopped, and bring salary here from elsewhere.' },
  { key: 'autopay', label: 'Set up autopay', hint: 'Get bills, SIPs and subscriptions on autopay from the account.' },
  { key: 'term_deposit', label: 'Move idle money to FDs and RDs', hint: 'Put idle balances to work, and renew FDs before they mature.' },
  { key: 'debit_activation', label: 'Activate the debit card', hint: 'Get customers to activate their debit card and make a first purchase.' },
  { key: 'debit_usage', label: 'Increase debit card usage', hint: 'Get customers to shop with their debit card, not only UPI.' },
  { key: 'debit_reactivate', label: 'Reactivate the debit card', hint: 'Win back debit cards that have gone unused.' },
  { key: 'adoption', label: 'Cross-sell a product', hint: 'Sell an FD, a loan, insurance or another card to existing customers.' },
  { key: 'upgrade', label: 'Upgrade', hint: 'Move customers to a better card or account.' },
  { key: 'digital', label: 'Go digital', hint: 'Get customers onto the app, a phone wallet or e-statements.' },
  { key: 'service', label: 'Service and compliance', hint: 'KYC updates, nominees and contact details.' },
  { key: 'festive', label: 'Festive or seasonal push', hint: 'Make the most of Diwali, Christmas, year-end or wedding season.' },
  { key: 'limited_offer', label: 'Limited-time offer', hint: 'Promote an offer that ends on a set date.' },
  { key: 'event', label: 'Event tie-in', hint: "Ride a cricket season, a big sale or a partner's event." },
  { key: 'launch', label: 'New launch', hint: 'Introduce a new card, feature or partner.' },
  { key: 'test_idea', label: 'Test a new idea', hint: 'Try a hunch on a group, then make it a journey if it works.' },
  { key: 'other', label: 'Custom use case', hint: 'Any other credit card use case. Describe it in your own words.' },
  { key: 'custom_savings', label: 'Custom use case', hint: 'Any other savings account use case. Describe it in your own words.' },
  { key: 'custom_debit', label: 'Custom use case', hint: 'Any other debit card use case. Describe it in your own words.' },
  { key: 'custom_bank', label: 'Custom use case', hint: 'Anything else, across the bank. Describe it in your own words.' },
];

export type PickerSection = { title: 'Occasions' | 'Credit cards' | 'Savings accounts' | 'Debit cards' | 'Across the bank'; items: { key: CampaignIntent; label?: string; hint?: string }[] };
/**
 * What the "What do you want this … to do?" picker offers (Nimit, 2026-12-03). Journeys are recurring: the full
 * lifecycle of each product (activate, use more, reactivate, keep), then each product's own extras. Campaigns are for
 * a while: occasions first, then lifecycle goals worded as one-off drives.
 */
export const PICKER: Record<CampaignKind, PickerSection[]> = {
  flow: [
    { title: 'Credit cards', items: [{ key: 'activation' }, { key: 'usage' }, { key: 'reactivate_card' }, { key: 'churn' }, { key: 'emi' }, { key: 'rewards' }, { key: 'other', hint: 'Any other credit card journey. Describe it in your own words.' }] },
    { title: 'Savings accounts', items: [{ key: 'first_funding' }, { key: 'deposits' }, { key: 'reactivate' }, { key: 'savings_churn' }, { key: 'salary' }, { key: 'autopay' }, { key: 'term_deposit' }, { key: 'custom_savings', hint: 'Any other savings account journey. Describe it in your own words.' }] },
    { title: 'Debit cards', items: [{ key: 'debit_activation' }, { key: 'debit_usage' }, { key: 'debit_reactivate' }, { key: 'custom_debit', hint: 'Any other debit card journey. Describe it in your own words.' }] },
    { title: 'Across the bank', items: [{ key: 'adoption' }, { key: 'upgrade' }, { key: 'digital' }, { key: 'service' }, { key: 'custom_bank', hint: 'Any other journey across the bank. Describe it in your own words.' }] },
  ],
  campaign: [
    { title: 'Occasions', items: [{ key: 'festive' }, { key: 'limited_offer' }, { key: 'event' }, { key: 'launch' }, { key: 'test_idea' }] },
    {
      title: 'Credit cards',
      items: [
        { key: 'activation', label: 'Activation drive', hint: 'Get unused cards making a first purchase this month.' },
        { key: 'usage', label: 'Spend push', hint: 'Lift card spend for a short window.' },
        { key: 'reactivate_card', label: 'Win-back drive', hint: 'Bring back cardholders who went quiet.' },
        { key: 'emi', label: 'EMI conversion drive', hint: 'Turn recent big purchases into EMIs.' },
        { key: 'other', hint: 'Any other credit card campaign. Describe it in your own words.' },
      ],
    },
    {
      title: 'Savings accounts',
      items: [
        { key: 'deposits', label: 'Deposit drive', hint: 'Grow balances by a date, such as quarter-end.' },
        { key: 'salary', label: 'Salary account drive', hint: 'Bring salary credits here, from new or lapsed customers.' },
        { key: 'reactivate', label: 'Reactivation drive', hint: 'Wake up inoperative accounts in one push.' },
        { key: 'term_deposit', label: 'FD drive', hint: 'Move idle balances into FDs while a rate lasts.' },
        { key: 'custom_savings', hint: 'Any other savings account campaign. Describe it in your own words.' },
      ],
    },
    {
      title: 'Debit cards',
      items: [
        { key: 'debit_activation', label: 'Activation drive', hint: 'Get unused debit cards activated and used once.' },
        { key: 'debit_usage', label: 'Spend push', hint: 'Get customers shopping with the debit card for a short window.' },
        { key: 'custom_debit', hint: 'Any other debit card campaign. Describe it in your own words.' },
      ],
    },
    {
      title: 'Across the bank',
      items: [
        { key: 'adoption' },
        { key: 'upgrade', label: 'Upgrade drive' },
        { key: 'service', hint: 'Chase KYC, nominees or contact details by a deadline.' },
        { key: 'custom_bank', hint: 'Any other campaign across the bank. Describe it in your own words.' },
      ],
    },
  ],
};

/** The intent's name, as the picker for this kind words it; old intents and the other kind's fall back to the plain name. */
export const intentLabel = (k: string | null | undefined, kind?: CampaignKind) => {
  const key = (k ?? 'other') as CampaignIntent;
  const sec = PICKER[kind ?? 'campaign'].flatMap((x) => x.items).find((x) => x.key === key);
  const base = INTENTS.find((i) => i.key === key);
  if (sec?.label) return sec.label;
  return base?.label ?? (kind === 'flow' ? 'Custom journey' : 'Custom campaign');
};
/** The one-line description, as the picker for this kind words it. */
export const intentHint = (k: CampaignIntent, kind: CampaignKind) => PICKER[kind].flatMap((x) => x.items).find((x) => x.key === k)?.hint ?? INTENTS.find((i) => i.key === k)?.hint ?? '';

const mem = new Map<string, IntentChoice>();
const key = (id: string) => `cd.intent.${id}`;

export function setPendingIntent(sessionId: string, choice: IntentChoice): void {
  mem.set(sessionId, choice);
  try {
    window.sessionStorage.setItem(key(sessionId), JSON.stringify(choice));
  } catch {
    /* the in-memory copy is enough for this tab */
  }
}

export function pendingIntent(sessionId: string): IntentChoice | null {
  if (mem.has(sessionId)) return mem.get(sessionId)!;
  try {
    const raw = window.sessionStorage.getItem(key(sessionId));
    return raw ? (JSON.parse(raw) as IntentChoice) : null;
  } catch {
    return null;
  }
}
