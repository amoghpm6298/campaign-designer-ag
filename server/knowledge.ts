// The agent's Knowledge Base.
//
// Two kinds of knowledge, kept apart on purpose:
//
//  1. AUTHORITATIVE CAPABILITIES — node types, templates, event categories,
//     eligibility attributes, channels. Read from the application's own
//     source via the existing schema artefact generator. These are facts
//     about the product and are NOT user-editable: the user should never be
//     asked to confirm something the code already knows.
//
//  2. CURATED CONTEXT — bank/tenant guidance, costs, principles, brand
//     notes. Seeded from agent-proto's JSON files, user-editable, and every
//     entry carries a verification status. Much of it is INVENTED mock data
//     and is labelled as such; nothing here is a real bank policy.
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSchemaArtefact } from '../agent-proto/schema/generateSchema';
import { COMMS_TEMPLATES, ELIGIBILITY_META, PROGRAM_OPTIONS } from '../src/data/sharedConstants';

const here = dirname(fileURLToPath(import.meta.url));
import { groupKnowledge, docsForAgent } from '../src/data/knowledgeShape';

const readJson = (p: string) => JSON.parse(readFileSync(resolve(here, p), 'utf8'));

/**
 * The issuer's bank context, for callers that need a preference rather than
 * the whole rendered knowledge base.
 *
 * Exported because `agentTools.ts` has to order the channel list the same way
 * the build does, and the two disagreeing is what taught the model to open on
 * email while the context told it not to. One source, read twice.
 */
export const bankContext = () => readJson('../agent-proto/context/bank-context.json');

export type VerificationStatus = 'verified' | 'observation' | 'hypothesis' | 'invented' | 'authoritative';

export interface KnowledgeEntry {
  id: string;
  category: string;
  label: string;
  /** Plain-text value the agent reads. Editable in the Knowledge Base view. */
  value: string;
  /** Where it came from — a file path, an app module, or 'user edit'. */
  source: string;
  status: VerificationStatus;
  /** Which campaigns/issuers it applies to. */
  scope?: string;
  /** Set when a user has edited the seeded value. */
  editedAt?: string;
  /**
   * What kind of knowledge it is (2026-12-03, modelled on the propensity agent's Definitions and Skills): a note
   * (free knowledge; every seeded entry), a definition (a term and its meaning, used exactly), a playbook (how to do
   * something) or about the bank. Absent reads as a note.
   */
  kind?: 'note' | 'definition' | 'playbook' | 'about';
  /** Switched off on the Knowledge Base: kept, but not sent to the designer. */
  off?: boolean;
}

export interface KnowledgeDocument {
  id: string;
  filename: string;
  scope: 'shared' | string;
  sizeBytes: number;
  uploadedAt: string;
  status: 'ready' | 'failed';
  error?: string;
  text?: string;
  /** Switched off on the Knowledge Base: kept, but not sent to the designer. */
  off?: boolean;
}

export interface KnowledgeBase {
  version: string;
  entries: KnowledgeEntry[];
  documents?: KnowledgeDocument[];
}

/** Capabilities the agent may use. Derived from app source; not editable. */
export interface Capabilities {
  nodeTypes: { type: string; label: string; category: string; addableFromPicker: boolean; usableAsEntry: boolean; terminal: boolean; routesOneWay: boolean }[];
  channels: string[];
  templates: { id: string; name: string; channelType: string; accountName: string }[];
  eventCategories: Record<string, string[]>;
  eligibilityAttributes: Record<string, string[]>;
  issuers: Record<string, string[]>;
  smartTagAttributes: string[];
  schemaContentHash: string;
  schemaArtefactVersion: string;
}

export function loadCapabilities(): Capabilities {
  const a = generateSchemaArtefact();
  return {
    nodeTypes: Object.entries(a.nodeTypes).map(([type, m]) => ({
      type,
      label: m.label,
      category: m.category,
      addableFromPicker: m.addableFromPicker,
      usableAsEntry: m.usableAsEntry,
      terminal: m.terminal,
      routesOneWay: m.routesOneWay,
    })),
    channels: Object.keys(a.vocabulary.channels),
    templates: COMMS_TEMPLATES.map((t) => ({
      id: t.id,
      name: t.name,
      channelType: t.channelType,
      accountName: t.accountName,
    })),
    eventCategories: Object.fromEntries(Object.entries(a.vocabulary.eventCategories).map(([k, v]) => [k, v.events])),
    eligibilityAttributes: Object.fromEntries(
      Object.entries(ELIGIBILITY_META).map(([entity, attrs]) => [entity, Object.keys(attrs)]),
    ),
    issuers: PROGRAM_OPTIONS,
    // Smart Tags are issuer-dependent in the product, but the application
    // models them only as an input TYPE — there is no issuer keying in
    // src/. Listed so the agent knows they exist; not presented as resolved.
    smartTagAttributes: Object.entries(ELIGIBILITY_META).flatMap(([entity, attrs]) =>
      Object.entries(attrs)
        .filter(([, meta]) => (meta as { type: string }).type === 'smartTag')
        .map(([name]) => `${entity}.${name}`),
    ),
    schemaContentHash: a.contentHash,
    schemaArtefactVersion: a.schemaArtefactVersion,
  };
}

/**
 * The seed Knowledge Base, built from agent-proto's existing JSON files so
 * the prototype starts with the context that already exists rather than a
 * fresh invention. Every INVENTED value keeps that label.
 */
export function seedKnowledgeBase(): KnowledgeBase {
  const bank = readJson('../agent-proto/context/bank-context.json');
  const principles = readJson('../agent-proto/context/principles.json');
  const entries: KnowledgeEntry[] = [];

  const push = (e: Omit<KnowledgeEntry, 'id'> & { id?: string }) =>
    entries.push({ id: e.id ?? `${e.category}:${e.label}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'), ...e } as KnowledgeEntry);

  // THE TENANT IS NOT A KNOWLEDGE ENTRY. It used to be, reading
  // `bank.bank.displayName` — which is the fictional Meridian Bank, while the
  // resolved tenant is IndusInd. So the screen showed two different banks at
  // once and the agent was told both. The real tenant already reaches the
  // model in its own section of the context, and the user already has it in
  // the rail, so this said nothing true that was not already said.

  for (const c of bank.channels.available) {
    push({
      category: 'Channel costs & availability',
      label: `${c.channel}`,
      value: `relativeCost ${c.relativeCost}; available: ${c.available}`,
      source: 'agent-proto/context/bank-context.json → channels.available',
      status: 'invented',
      scope: bank.bank.displayName,
    });
  }

  const hc = bank.hardConstraints;
  // A PREFERENCE, not a hard constraint, and the scope says so.
  //
  // It was dumped as a hard constraint, and the agent read it the way anyone
  // would: every campaign came out as a fixed 48-hour clock. The guard is
  // against nagging, not a rhythm to design to — the same day is fine when
  // someone has just opened or clicked. The night window is the real limit.
  push({
    category: 'Preferences',
    label: 'Minimum hours between messages',
    value: `${hc.minHoursBetweenMessages.value} hours is a guard against nagging, not a fixed rhythm. Same day is fine when they have just opened or clicked. The night window below is the real limit.`,
    source: 'agent-proto/context/bank-context.json → hardConstraints',
    status: 'invented',
    scope: 'preference, may be traded off',
  });
  push({ category: 'Operational constraints', label: 'Quiet hours', value: `${hc.quietHours.from}–${hc.quietHours.to}`, source: 'agent-proto/context/bank-context.json → hardConstraints', status: 'invented', scope: 'hard constraint (issuer-owned)' });
  push({ category: 'Operational constraints', label: 'DNC required', value: String(hc.dncRequired.value), source: 'agent-proto/context/bank-context.json', status: 'invented', scope: 'campaign-level user choice' });
  push({ category: 'Operational constraints', label: 'NPA exclusion required', value: String(hc.npaExclusionRequired.value), source: 'agent-proto/context/bank-context.json', status: 'invented', scope: 'campaign-level user choice' });

  // THE MARKET, which the agent was previously designing without.
  //
  // It had no idea which country, currency, regulator or messaging regime it
  // was writing for — so it could not reason about a regulatory activation
  // clock, could not know WhatsApp outranks email for reach here, and would
  // have written "$" or "₹120,000" without noticing either was wrong.
  //
  // Marked 'verified' rather than 'invented', because unlike the fictional
  // bank above these are facts about India.
  //
  // NO REGULATORY OBLIGATIONS LIVE HERE, deliberately. A first version of this
  // block carried an RBI activation rule and the TRAI messaging regime. Both
  // came out: what a regulator requires is issuer-specific compliance context
  // that the bank supplies in its own constraints, it varies between issuers
  // and over time, and a prototype asserting it would have the agent telling a
  // campaign manager what the law says on our authority. The regulator is
  // NAMED so the agent knows the regime; nothing about what it demands.
  const market = bank.market as Record<string, { confidence?: string; note?: string; claim?: string; whyItMatters?: string; name?: string; symbol?: string }> | undefined;
  if (market) {
    push({
      category: 'Market',
      label: 'Country and customers',
      value: `${String(bank.market.country)}. ${String(bank.market.whoTheCustomersAre)}`,
      source: 'agent-proto/context/bank-context.json → market',
      status: 'verified',
      scope: 'market fact',
    });
    for (const [key, v] of Object.entries(market)) {
      if (!v || typeof v !== 'object' || (!v.note && !v.claim)) continue;
      const body = v.claim ? `${v.claim} ${v.whyItMatters ?? ''}`.trim() : String(v.note);
      push({
        category: 'Market',
        label: key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
        value: body,
        source: 'agent-proto/context/bank-context.json → market',
        status: 'verified',
        scope: 'market fact',
      });
    }
  }

  // SAVINGS ACCOUNTS AND DEBIT CARDS (Nimit, 2026-12-02: Smart Engage is bank-wide). Researched from public
  // sources (RBI and NPCI reporting, banks' own offer terms, 2025-26); the designer reads these for savings and debit
  // items. Categories name the product type so the team can see which entries are which.
  const CASA_SOURCE = 'Research, public sources 2025-26 (RBI, NPCI, banks\' offer terms)';
  const casa: [string, string, string][] = [
    ['Savings accounts', 'Why deposits matter now', "Banks' current and savings deposits (CASA) fell to about 36% of deposits from 43% as customers moved money to term deposits paying 6.5-8% against 2.5-4% in savings. Cheap, steady deposits are what the bank wants most: growing balances, salary accounts, and waking up idle or inoperative accounts."],
    ['Savings accounts', 'Measure deposits by average balance', "Judge a deposit goal on the average monthly balance (AMB), never one day's balance. Reward growth over the balance at the start, and don't count money that goes out and comes back in (a balance-build offer that pays on a single day's balance is gamed)."],
    ['Savings accounts', 'Salary accounts', 'A salary account is the anchor of the relationship: the salary comes in, and spending, bills and saving follow from it. Salary usually lands on the 1st or the last working day, and spending peaks in the days after. The best moment to suggest an RD, an FD or setting up autopay is 1-3 days after salary. A salary that stops (a job change) is the moment to win it back.'],
    ['Savings accounts', 'Inoperative accounts (RBI)', 'An account with no transaction made by the customer for 2 years becomes inoperative. The bank must not charge for not keeping the minimum balance on it, reactivating is free, KYC can be updated at any branch or by video, and interest keeps being paid. One transaction by the customer reactivates it. Never threaten charges or closure in a message.'],
    ['Savings accounts', 'Minimum balance', 'Most accounts need a minimum average monthly balance, with a charge if it is missed. Customers just below it are sensitive: help them get back above it, never shame them. Never nudge anyone with a low balance to move money out (to an FD, a SIP or anything else).'],
    ['Savings accounts', 'Autopay and mandates', 'UPI AutoPay registrations doubled to about 5 crore a month in 2025. About 2 crore mandates a month are revoked because the balance was too low: a moment to help, not to sell. NPCI runs autopay debits outside peak hours, after a pre-debit alert. A customer whose bills and SIPs are on autopay from the account treats it as their main account, so setting up autopay is the stickiest habit to build. Few banks reward it yet.'],
    ['Savings accounts', 'Idle money and term deposits', "Money that sits untouched for months could earn more in an FD, an RD or an auto-sweep: offer that, never as a reason to leave the bank. An FD about to mature is a retention moment: renew it, or the money may go elsewhere. Don't suggest an FD to anyone whose balance would drop below their minimum."],
    ['Savings accounts', 'KYC updates', 'KYC must be refreshed periodically, and an overdue KYC can restrict the account. Remind customers before it falls due, with the simplest way to do it (app, video KYC or any branch).'],
    ['Savings accounts', 'Calendar', 'Salary days every month; bonus season in March-April; tax-saving deposits January-March; the festive season (September-November) drives debit and UPI spend.'],
    ['Savings accounts', 'What banks run today', 'Balance build (a reward on the increase in balance over a campaign, e.g. DBS); first funding of a new account (IndusInd: ₹150 for ₹50,000 in 30 days); salary-account bundles (HDFC vouchers for consecutive salary credits plus debit use; HSBC cashback up to twice the salary credit); reactivation rewards for dormant accounts (StanChart partner offers); tier benefits by average balance (lounge, rewards, fee waivers).'],
    ['Debit cards', 'Activation', 'Many debit cards are never activated. Activation offers are small (₹50-150), and activation journeys work: one bank raised debit activation 16% with a joined-up sequence. Ask for one simple action: activate, set the PIN, or turn on online use.'],
    ['Debit cards', 'Spend', 'UPI has taken most small payments. Debit cards win in shops for mid-size bills and online where they earn rewards. Banks reward steady use: cashback for a monthly spend (for example ₹250 for ₹2,500 a month), more for three months in a row, and festive vouchers at ₹25,000 or ₹50,000 of spend.'],
    ['Debit cards', 'Benefits tied to the account', 'Debit benefits usually rise with the average balance: more reward points, airport lounge visits, purchase protection, and insurance that stays active only if the card is used at least once in 30 days. Say which tier a benefit needs.'],
  ];
  for (const [category, label, value] of casa) push({ category, label, value, source: CASA_SOURCE, status: 'verified', scope: category === 'Debit cards' ? 'debit cards' : 'savings accounts' });

  // Dumped as a SENTENCE, not a bare boolean. "false" on its own tells the
  // model nothing about what to do instead.
  push({
    category: 'Preferences',
    label: 'Channel order',
    value: bank.softPreferences.preferLowerCostChannelFirst.value
      ? 'Lead with the lower-cost channel and keep costlier ones for reinforcement.'
      : 'Do not lead with email because it is cheapest. Choose the first touch on reach and on where the customer can act. For Indian retail cardholders that is usually WhatsApp or in-app. Cost breaks a tie between channels that would both work; it never picks the first one.',
    source: 'agent-proto/context/bank-context.json → softPreferences',
    status: 'invented',
    scope: 'preference, may be traded off',
  });
  push({ category: 'Preferences', label: 'Preferred control group %', value: String(bank.softPreferences.preferredControlGroupPct.value), source: 'agent-proto/context/bank-context.json → softPreferences', status: 'invented', scope: 'preference' });
  // UNSPECIFIED MEANS DESIGN THE FULL PLAN.
  //
  // The level used to read "conservative", and the agent treated that as an
  // instruction to propose fewer messages and drop tests. A missing appetite
  // is missing information, not a request for restraint.
  push({
    category: 'Preferences',
    label: 'Risk appetite',
    value: `${bank.riskAppetite.level}. ${bank.riskAppetite.notes.join(' ')}`,
    source: 'agent-proto/context/bank-context.json → riskAppetite',
    status: 'invented',
    scope: 'guidance',
  });

  for (const e of bank.eventsCalendar.entries) {
    push({
      category: 'Events calendar',
      label: `${e.date} — ${e.label}`,
      value: `type: ${e.type}`,
      source: 'agent-proto/context/bank-context.json → eventsCalendar',
      status: 'invented',
      scope: 'bake these dates into the timing of the plan',
    });
  }

  // A title a person would write, never the internal number (Nimit, 2026-12-03: "remove the P-001 terminology
  // altogether"). The id keeps the number, so the bank's saved edits still find their entry.
  const PRINCIPLE_TITLE: Record<string, string> = {
    'P-001': 'No past results to lean on',
    'P-002': 'Never quote a conversion rate',
    'P-003': 'EMI requests stay open for 7 days',
    'P-004': 'Which guardrails really exist',
    'P-005': 'Change one thing per test',
    'P-006': 'Lift needs a control group',
    'P-007': 'Checkpoints from one date run side by side',
    'P-008': 'Stop once they have converted',
    'P-009': 'Fallback is for failed delivery',
    'P-010': "Don't lead with email to save money",
    'P-011': 'No fixed messaging rhythm',
  };
  for (const p of principles.principles) {
    push({
      id: `principle-${p.id}`,
      category: 'Campaign principles',
      label: PRINCIPLE_TITLE[p.id] ?? String(p.statement).split(/[.:]/)[0].slice(0, 60),
      value: p.statement,
      source: p.source,
      status: p.classification === 'verified' ? 'verified' : p.classification === 'observation' ? 'observation' : 'hypothesis',
      scope: p.appliesTo,
    });
  }

  push({
    category: 'Brand guidance',
    label: 'Tone of voice',
    value:
      'Short, plain sentences. No em-dash compound sentences. Never promise an outcome the data does not support. Lead with what the customer gets.',
    source: 'seeded for this prototype (editable)',
    status: 'hypothesis',
    scope: 'all messaging',
  });

  push({
    category: 'Historical learnings',
    label: 'Campaign performance history',
    value:
      'NONE AVAILABLE. No performance data exists for this bank anywhere in the prototype. Do not claim conversion lift or cost savings.',
    source: 'agent-proto/context/bank-context.json → knownGaps',
    status: 'verified',
    scope: 'all campaigns',
  });

  // What kind each shipped entry is (Nimit, 2026-12-03): the bank itself, its definitions, and its playbooks (how it
  // wants things done). Everything else is a general note. Same words; the designer reads them under these headings.
  const KIND: Record<string, KnowledgeEntry['kind']> = {
    'market-country-and-customers': 'about',
    'market-regulator': 'about',
    'savings-accounts-inoperative-accounts-rbi-': 'definition',
    'savings-accounts-measure-deposits-by-average-balance': 'definition',
    'savings-accounts-minimum-balance': 'definition',
    'savings-accounts-salary-accounts': 'definition',
    'brand-guidance-tone-of-voice': 'playbook',
    'market-currency': 'playbook',
    'market-language': 'playbook',
    ...Object.fromEntries(entries.filter((e) => e.id.startsWith('principle-')).map((e) => [e.id, 'playbook' as const])),
  };
  return { version: `seed-${bank.contextVersion}`, entries: entries.map((e) => (KIND[e.id] ? { ...e, kind: KIND[e.id] } : e)) };
}

/**
 * Renders the KB for the model: grouped, with status so it can weigh it.
 *
 * `tenantId` scopes documents: a document uploaded for one tenant is never
 * shown to another. Only 'ready' documents are included — a failed upload
 * contributes nothing, which is why the UI must not call it available.
 */
/**
 * Grouped and scoped the way the agent reads it.
 *
 * Both are thin wrappers over `src/data/knowledgeShape.ts`, which the
 * Knowledge Base screen imports too. One definition, so the page and the
 * prompt cannot disagree about what the agent has.
 */
export const groupedKnowledge = (kb: KnowledgeBase) => groupKnowledge(kb.entries);
export const documentsForAgent = (kb: KnowledgeBase, tenantId?: string) => docsForAgent(kb.documents, tenantId);

export function knowledgeForPrompt(kb: KnowledgeBase, tenantId?: string): string {
  const lines: string[] = [];
  // Switched-off entries are kept on the page and never sent. About the bank, definitions and playbooks (2026-12-03)
  // come first, each in its own section; every other entry is a note and reads exactly as before.
  const on = kb.entries.filter((e) => !e.off);
  const kindOf = (e: KnowledgeEntry) => e.kind ?? 'note';
  const about = on.filter((e) => kindOf(e) === 'about');
  const defs = on.filter((e) => kindOf(e) === 'definition');
  const plays = on.filter((e) => kindOf(e) === 'playbook');
  if (about.length) {
    lines.push('## About the bank');
    for (const e of about) lines.push(`- ${e.label}: ${e.value}`);
  }
  if (defs.length) {
    lines.push('## Definitions (the bank\'s own meanings: use them exactly, never redefine them)');
    for (const e of defs) lines.push(`- ${e.label}: ${e.value}`);
  }
  if (plays.length) {
    lines.push('## Playbooks (how this bank wants these done: follow them when they apply)');
    for (const e of plays) lines.push(`### ${e.label}\n${e.value}`);
  }
  for (const { category: cat, entries: items } of groupedKnowledge({ ...kb, entries: on.filter((e) => kindOf(e) === 'note') })) {
    lines.push(`## ${cat}`);
    for (const e of items) {
      const edited = e.editedAt ? ' [USER-EDITED]' : '';
      lines.push(`- ${e.label}: ${e.value} [status: ${e.status}]${edited}`);
    }
  }
  const docs = documentsForAgent(kb, tenantId).filter((d) => !d.off);
  if (docs.length) {
    lines.push('');
    lines.push('## Uploaded documents');
    lines.push(
      'Supplied by the product team as context. They are NOT verified bank policy unless the document itself says so — weigh them accordingly.',
    );
    for (const d of docs) {
      lines.push(`\n### ${d.filename} (${d.scope === 'shared' ? 'shared' : `tenant ${d.scope}`})`);
      // Capped so one large upload cannot crowd out the rest of the context.
      lines.push(d.text!.slice(0, 20_000));
    }
  }
  return lines.join('\n');
}
