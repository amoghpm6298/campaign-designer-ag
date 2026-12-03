// The toolkit. Every tool is offered on every round and none is refused
// because of where the conversation is. The prompt says which tool usually
// fits when; the agent decides. The two warehouse tools exist only for a
// tenant that has a warehouse: that is a capability the tenant lacks, not a
// stage gate.

import { budgetBrief, budgetStatusOf } from '../budgets';
import { cohortBrief, cohortDetail, findCohorts, liveCohorts } from '../cohorts';
import { productForAgent, productsFor } from '../products';
import { AGENT_TOOLS, runTool, type ToolDef } from '../agentTools';
import { CONDITION, STEP_DEF } from './journeySchema';
import { buildFromBlueprint } from '../blueprint';
import { findEvent, liveEvents, usableEventCategories } from '../eventLibrary';
import { buildCampaignProposal } from '../../agent-proto/campaignFields';
import { validateCampaignGraph } from '../../agent-proto/validate';
import { bankContext } from '../knowledge';
import { readKnowledge, searchKnowledge } from '../knowledgeSearch';
import { attributeKey } from '../eventLibrary';
import type { TenantConfig } from '../tenants';
import type { Channel } from '../../src/data/sharedConstants';
import { countCustomers, runWarehouseQuery, warehouseSchema } from '../warehouse';
import { citationProblems, nextQid } from './citations';
import { checkJourneys, endingGaps, linkProblemsIn, planToBlueprint } from './compile';
import { forAgent, type BankLink } from '../links';
import { signalsFor, signalsForAgent } from '../signals';
import { logoForAgent, logosFor, parseScope, scopeText, shortLogoName, withinScope } from '../logos';
import { parseAnalytics, runChart } from '../analytics';
import { linesOfScope } from '../productLines';
import { incentiveForAgent, offersFor, qualifyingShare, validFor, coversScope } from '../incentives';
import { todayIST } from './schedule';
import { costLine, offerProblems } from './offerChecks';
import { funnelReport } from '../costModel';
import { syncApprovals } from '../approvals';
import { autoSizeBuckets } from './autoSize';
import { bucketContext } from '../../src/designer/v2/contextView';
import {
  addQuestions,
  editJourney,
  isAgentFlag,
  log,
  MAX_QUESTIONS_PER_CALL,
  outline,
  addContext,
  removeBucket,
  setFlag,
  updateCampaign,
  upsertBucket,
} from './state';
import { AGENT_FLAGS, type AgentQuestion, type AgentState, type CampaignObject } from './types';
import type { BpStep } from '../blueprint';
import { stripJourneyIds } from './stepIds';
import { contextKey, currentEntries, entryHistory } from '../../src/designer/v2/contextView';

const STEPS = { type: 'array', items: { $ref: '#/$defs/step' } } as const;
const GROUP = {
  type: 'object',
  properties: {
    entity: { type: 'string', description: 'Customer, Account, Card, Transaction or Milestone (see list_audience_attributes), or Signal: conditions on named signals from list_signals (attribute = the signal key).' },
    conditions: { type: 'array', items: CONDITION },
    lookbackDays: { type: 'number', description: 'Transaction only.' },
    existence: { type: 'string', enum: ['exists', 'none'], description: 'Transaction only. "none" = NO matching transaction in the lookback window.' },
  },
  required: ['entity'],
} as const;

/** Operators for a trigger event's attribute filters. */
const WHERE_OPS = ['is', 'is not', 'is any of', 'at least', 'at most'] as const;


const BASE_TOOLS: ToolDef[] = [
  {
    name: 'ask_questions',
    title: 'Putting questions to you',
    description:
      'Ask the manager questions. They appear as a form, grouped by aspect, with tappable answers. Each question asks ONE thing in one short sentence (no examples inside the question: put them in options). Every question gets tappable answers and a why (what its answer changes in the campaign); the form always adds "Other" for a custom answer, so never write "Other". answerType: "single" when one answer applies, "multi" when several can, "yesno" only when Yes and No each mean one clear thing (never for an A-or-B question; no options needed). For single/multi give 1-4 short options in the manager\'s voice; one option means "this is what I propose". After calling this, file anything outstanding, write one or two sentences and end your turn.',
    input_schema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          maxItems: MAX_QUESTIONS_PER_CALL,
          items: {
            type: 'object',
            properties: {
              aspect: { type: 'string', description: 'Short label of the campaign aspect, 1-3 words, e.g. "Goal", "Success", "Incentive", "Timing", "Buckets".' },
              text: { type: 'string', description: 'One short question, one thing.' },
              why: { type: 'string', description: 'One short sentence: what the answer changes in the campaign. Shown to the manager under the question.' },
              answerType: { type: 'string', enum: ['yesno', 'single', 'multi'] },
              options: { type: 'array', items: { type: 'string' }, maxItems: 4, description: 'single/multi only: 1-4 answers. Leave out for yesno.' },
            },
            required: ['aspect', 'text', 'why', 'answerType'],
          },
        },
      },
      required: ['questions'],
    },
  },
  {
    name: 'get_campaign',
    title: 'Reading the campaign',
    description:
      'Read the CAMPAIGN OBJECT as it is saved: what the engine will execute, nothing else. part: "all" (default: settings and every bucket with its journey outline), "shell" (settings only), "everyone_else", or a bucket id (that bucket in full, with its journey and each step\'s address for edit_journey).',
    input_schema: { type: 'object', properties: { part: { type: 'string' } } },
  },
  {
    name: 'create_campaign',
    title: 'Creating the campaign',
    description:
      'Create the campaign, once, in the CAMPAIGN OBJECT (saved straight to file). Same fields as edit_campaign: name, description, goal, entry, everyoneElse, schedule, and in a flow its refresh (membership), maxAttempts and afterJourney; budgetCap when the manager gave an offer budget.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        goalLine: { type: 'string', description: 'The goal in one short line for the canvas, in the manager\'s words, at most 70 characters: e.g. "Get lapsed ACE cardholders spending again".' },
        scope: { type: 'object', description: 'Which card logos it is for (or use set_scope): {logos: [ids or names]} or {all: true}.', properties: { all: { type: 'boolean' }, logos: { type: 'array', items: { type: 'string' } } } },
        goal: { type: 'object', properties: { eventCategory: { type: 'string' }, eventType: { type: 'string' }, conditions: { type: 'array', items: CONDITION } }, required: ['eventCategory', 'eventType'] },
        entry: {
          type: 'object',
          description: 'How customers come in. EITHER an audience {entity, conditions[], groups[]} (who is eligible, pulled at launch or on the refresh), OR an event {event, where[]}: a customer joins the moment the bank sends that event (a name from list_event_types events, never an outcome from data), optionally only when its attributes match.',
          properties: {
            entity: { type: 'string' },
            conditions: { type: 'array', items: CONDITION },
            groups: { type: 'array', items: GROUP },
            event: { type: 'string', description: 'The trigger event, by its name in the bank\'s library, e.g. "Application Abandoned".' },
            where: {
              type: 'array',
              description: 'Filters on the event\'s own attributes, e.g. {attribute: "product", operator: "is", value: "Personal loan"}.',
              items: { type: 'object', properties: { attribute: { type: 'string' }, operator: { type: 'string', enum: [...WHERE_OPS] }, value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'array', items: { type: 'string' } }] } }, required: ['attribute', 'operator', 'value'] },
            },
          },
        },
        membership: { type: 'object', description: 'Set by the app from the kind (a flow is open, a campaign locked). In a flow you may change only its refresh: {type: "open", refresh}.', properties: { type: { type: 'string', enum: ['locked', 'open'] }, refresh: { type: 'string', enum: ['daily', 'weekly', 'monthly'] } }, required: ['type'] },
        everyoneElse: { type: 'object', properties: { approach: { type: 'string', enum: ['journey', 'none'] }, journey: STEPS }, required: ['approach'] },
        schedule: {
          type: 'object',
          description: 'When it runs, YYYY-MM-DD, today or later. A one-time campaign: startDate and endDate, from the window the manager gave or your stated assumption. A flow: startDate only (it runs until stopped; never an endDate).',
          properties: { startDate: { type: 'string' }, endDate: { type: 'string' } },
          required: ['startDate'],
        },
        maxAttempts: { type: 'number', description: 'Flows only: the stopping rule. The most times one customer goes through this flow (usually 2). After their last time they leave for good, whatever their ending.' },
        budgetCap: { type: ['number', 'null'], description: 'The most the campaign may spend on offers, in rupees (the engine stops issuing offers once it is spent). From the manager\'s budget; null for no cap.' },
        afterJourney: {
          type: 'object',
          description: 'Flows only: per outcome, days before a customer may come back in (and be bucketed again), or "leave". Opted-out customers never come back and are not set here.',
          properties: Object.fromEntries(['no_response', 'not_reachable', 'declined', 'converted'].map((k) => [k, { anyOf: [{ type: 'number' }, { type: 'string', enum: ['leave'] }] }])),
        },
      },
      $defs: { step: STEP_DEF },
    },
  },
  {
    name: 'edit_campaign',
    title: 'Editing the campaign',
    description:
      'Change campaign settings in the CAMPAIGN OBJECT, saved straight to file. Execution fields only; send only what you are changing. name, description; goal {eventCategory, eventType} = the event that proves success (your goal checks take out anyone who reaches it); entry = how customers come in: an audience {entity, conditions[], groups[]} using real attributes (who is eligible at all: everyone who has not reached the goal yet), or an event {event, where[]} from the bank\'s library (each customer joins the moment it happens); membership: set by the app from the kind; in a flow you may change its refresh {type: "open", refresh: daily|weekly|monthly}; everyoneElse {approach: "journey" | "none", journey: steps[]} for customers who match no bucket. afterJourney {no_response, not_reachable, declined, converted: days | "leave"} and maxAttempts (the stopping rule): flows only. budgetCap = the most the campaign may spend on offers, in rupees (null for none). Reasons and notes go in the context (add_context), not here.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        goalLine: { type: 'string', description: 'The goal in one short line for the canvas, in the manager\'s words, at most 70 characters: e.g. "Get lapsed ACE cardholders spending again".' },
        scope: { type: 'object', description: 'Which card logos it is for (or use set_scope): {logos: [ids or names]} or {all: true}.', properties: { all: { type: 'boolean' }, logos: { type: 'array', items: { type: 'string' } } } },
        goal: { type: 'object', properties: { eventCategory: { type: 'string' }, eventType: { type: 'string' }, conditions: { type: 'array', items: CONDITION } }, required: ['eventCategory', 'eventType'] },
        entry: {
          type: 'object',
          description: 'How customers come in. EITHER an audience {entity, conditions[], groups[]} (who is eligible, pulled at launch or on the refresh), OR an event {event, where[]}: a customer joins the moment the bank sends that event (a name from list_event_types events, never an outcome from data), optionally only when its attributes match.',
          properties: {
            entity: { type: 'string' },
            conditions: { type: 'array', items: CONDITION },
            groups: { type: 'array', items: GROUP },
            event: { type: 'string', description: 'The trigger event, by its name in the bank\'s library, e.g. "Application Abandoned".' },
            where: {
              type: 'array',
              description: 'Filters on the event\'s own attributes, e.g. {attribute: "product", operator: "is", value: "Personal loan"}.',
              items: { type: 'object', properties: { attribute: { type: 'string' }, operator: { type: 'string', enum: [...WHERE_OPS] }, value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'array', items: { type: 'string' } }] } }, required: ['attribute', 'operator', 'value'] },
            },
          },
        },
        membership: { type: 'object', description: 'Set by the app from the kind (a flow is open, a campaign locked). In a flow you may change only its refresh: {type: "open", refresh}.', properties: { type: { type: 'string', enum: ['locked', 'open'] }, refresh: { type: 'string', enum: ['daily', 'weekly', 'monthly'] } }, required: ['type'] },
        everyoneElse: { type: 'object', properties: { approach: { type: 'string', enum: ['journey', 'none'] }, journey: STEPS }, required: ['approach'] },
        schedule: {
          type: 'object',
          description: 'When it runs, YYYY-MM-DD, today or later. A one-time campaign: startDate and endDate, from the window the manager gave or your stated assumption. A flow: startDate only (it runs until stopped; never an endDate).',
          properties: { startDate: { type: 'string' }, endDate: { type: 'string' } },
          required: ['startDate'],
        },
        maxAttempts: { type: 'number', description: 'Flows only: the stopping rule. The most times one customer goes through this flow (usually 2). After their last time they leave for good, whatever their ending.' },
        budgetCap: { type: ['number', 'null'], description: 'The most the campaign may spend on offers, in rupees (the engine stops issuing offers once it is spent). From the manager\'s budget; null for no cap.' },
        afterJourney: {
          type: 'object',
          description: 'Flows only: per outcome, days before a customer may come back in (and be bucketed again), or "leave". Opted-out customers never come back and are not set here.',
          properties: Object.fromEntries(['no_response', 'not_reachable', 'declined', 'converted'].map((k) => [k, { anyOf: [{ type: 'number' }, { type: 'string', enum: ['leave'] }] }])),
        },
      },
      $defs: { step: STEP_DEF },
    },
  },
  {
    name: 'create_bucket',
    title: 'Creating a bucket',
    description:
      'Create ONE new bucket in the CAMPAIGN OBJECT, saved straight to file: id (short slug, new), name, priority (lower is checked first; first match wins, so buckets are mutually exclusive), rule (ANDed entity blocks the engine evaluates, using real attributes from list_audience_attributes), holdoutPct (0 unless the manager explicitly asked for a holdout), journey (this bucket\'s own steps, each with its AI rationale; each experiment with its hypothesis and successMetric). Its reasoning (behaviour, rationale, evidence, metric) and sizing go in the context with add_context.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        priority: { type: 'number' },
        rule: { type: 'array', items: GROUP },
        holdoutPct: { type: 'number' },
        journey: STEPS,
      },
      required: ['id', 'name', 'priority', 'rule'],
      $defs: { step: STEP_DEF },
    },
  },
  {
    name: 'edit_bucket',
    title: 'Editing a bucket',
    description:
      'Change or remove ONE bucket in the CAMPAIGN OBJECT, saved straight to file. Execution fields only: id (short slug), name, priority (lower is checked first; first match wins, so buckets are mutually exclusive), rule (ANDed entity blocks the engine evaluates, using real attributes from list_audience_attributes), holdoutPct (0 unless the manager explicitly asked for a holdout: a share of the bucket that gets no messages, to measure lift), journey (this bucket\'s own steps, each with its AI rationale; each experiment with its hypothesis and successMetric). Match by id; when changing, send only what changes. remove: true deletes it. The bucket\'s reasoning (behaviour, rationale, evidence, metric) and its sizing go in the context with add_context. For a small change to a journey use edit_journey.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        priority: { type: 'number' },
        rule: { type: 'array', items: GROUP },
        holdoutPct: { type: 'number' },
        journey: STEPS,
        remove: { type: 'boolean', description: 'true = delete this bucket.' },
        reason: { type: 'string', description: 'Why, when removing.' },
      },
      required: ['id'],
      $defs: { step: STEP_DEF },
    },
  },
  {
    name: 'list_logos',
    title: 'Checking the bank\'s products',
    description:
      'The bank\'s products, by type: credit card logos (each with its tier, fees, rewards and key benefits, and how many cards are held and activated), savings account variants (minimum average balance, interest rate, the debit card that comes with them, benefits, how many accounts and how many operative) and debit card variants. Every flow or campaign is for one or more of these, or for all (its scope). Terms are indicative (public sources): use the benefits to choose levers and words, never quote a fee, rate or balance as exact terms.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'set_analytics',
    title: 'Writing the analytics',
    description:
      'Write this flow\'s or campaign\'s analytics: what the bank will look at to know whether it works. kpi: {title, definition (plain words), unit ("%" | "count" | "₹"), target (optional), why, sql} whose SQL returns week, value for the last 13 weeks. charts: 2-6 of {id, title, question (what it tells the manager), type: line (week, value) | bar (label, value) | funnel (step, count) | number (value), sql, unit, yLabel, bucketId (optional, when it tests one bucket\'s bet), why}. To compare groups (messaged vs control, one bucket vs another), put them in ONE chart: a line returns week plus one column per group named in plain words (e.g. messaged, control), a bar returns label plus one column per group; up to 3 value columns, drawn with a legend. Never split a comparison into separate charts. yLabel: what the value axis measures, in a few words ("First-spend conversion (%)"). Use the placeholders {{ASOF}} (the data\'s last day), {{SCOPE}} (a subquery of the scoped cardholders\' customer_id), {{TX}} and {{CARDS}} (only the scoped cards\' transactions and cards): never write a logo filter yourself. Read-only SELECTs only. The app runs every query now; any chart that fails or returns the wrong columns is refused with the reason, so fix it and call again (send the whole set each time).',
    input_schema: {
      type: 'object',
      properties: {
        kpi: { type: 'object', properties: { title: { type: 'string' }, definition: { type: 'string' }, unit: { type: 'string' }, yLabel: { type: 'string' }, target: { type: ['number', 'null'] }, why: { type: 'string' }, sql: { type: 'string' } }, required: ['title', 'sql'] },
        charts: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, question: { type: 'string' }, type: { type: 'string', enum: ['line', 'bar', 'funnel', 'number'] }, sql: { type: 'string' }, unit: { type: 'string' }, yLabel: { type: 'string' }, bucketId: { type: 'string' }, why: { type: 'string' } }, required: ['title', 'question', 'type', 'sql'] },
        },
      },
      required: ['kpi', 'charts'],
    },
  },
  {
    name: 'set_scope',
    title: 'Setting which cards it is for',
    description:
      'Set the SCOPE: which card logos this flow or campaign is for. {logos: ["<id or name>", …]} for one or more logos, or {all: true} for every card. Set it as soon as the brief or the manager\'s answer makes it clear, before designing. Every size and rule then counts only cardholders of those logos.',
    input_schema: {
      type: 'object',
      properties: { all: { type: 'boolean' }, logos: { type: 'array', items: { type: 'string' } } },
    },
  },
  {
    name: 'list_links',
    title: 'Checking the bank\'s links',
    description:
      'The destinations this bank has for messages: each with a reference, a label, what the page does, its full URL and (for SMS) its short URL and length, the channels it may be used on, and whether it can go by SMS (smsReady). The URLs are for you to understand where a link goes and to fit SMS length — never write a URL into a message: attach the link by its reference (the send\'s "link" field) and the system adds the real URL when it sends. Read this early, while designing: a lever needs somewhere real to send people.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'list_cohorts',
    title: 'Checking the cohorts',
    description:
      'Every one of the bank\'s Certified Cohorts (approved customer groups, the core platform\'s smart tags): id, name and who is in it. find_cohorts searches them; get_cohort_detail gives one\'s size, trend and query. To target a cohort, use the rule block {entity: "Cohort", cohort: <id>} in a bucket or entry rule (ANDed with any Signal or Product blocks); it is sized from the cohort\'s approved query. You can still build your own groups from data: use a cohort when one already says what you mean.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'find_cohorts',
    title: 'Searching the cohorts',
    description:
      'Search the bank\'s Certified Cohorts (approved customer groups) for the group you have in mind, in a few words ("customers who stopped using their card", "salary account holders"). Returns up to 3 that fit, best first: id, name and who is in it; none when nothing fits (then build the group from data). get_cohort_detail gives one\'s size, trend and query. Use one in a rule as {entity: "Cohort", cohort: <id>}.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'The group you are looking for, in a few words.' } }, required: ['query'] },
  },
  {
    name: 'get_cohort_detail',
    title: 'Reading a cohort',
    description:
      "One Certified Cohort in full: how many customers are in it (and as of when), its size a week for the last 90 days, any part of its description the data can't check, its query (who exactly counts) and who approved it. Give its id (from find_cohorts or list_cohorts).",
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'list_products',
    title: 'Checking the cross-sell catalogue',
    description:
      'The bank\'s cross-sell catalogue: products it sells to existing customers (card upgrades, loans, deposits, insurance…), each with what it is, who it is for and who is eligible in the bank\'s own English, how many customers are eligible (that English run as a query on the bank\'s data), any part the data can\'t check, and its product page link. To target the customers eligible for a product, use the rule block {entity: "Product", product: <id>} in a bucket or entry rule (ANDed with any Signal blocks); it is sized from the product\'s query. A product whose eligibility is not checked on the data yet can\'t be sized.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'list_signals',
    title: 'Checking customer signals',
    description:
      'The named facts this bank has about each customer (signals): key, label, type, plain definition, the values it takes, where it may be used, and status (live = the engine evaluates it today; proposed = designed, not yet supplied). Use a signal in a bucket rule as {entity: "Signal", conditions: [{attribute: <key>, operator, value}]}; never invent a signal or what it means. Banks without data access have only journey signals.',
    input_schema: { type: 'object', properties: {} },
  },
  // The bank's knowledge (2026-12-03, modelled on the propensity agent's search): general notes and the team's
  // documents are listed by title in the instructions and found with these two tools (server/knowledgeSearch.ts).
  {
    name: 'search_knowledge',
    title: "Searching the bank's knowledge",
    description:
      "Search the bank's knowledge base: its general notes (market facts, savings and debit account rules, past learnings, the team's own notes) and its uploaded documents. Keyword (BM25), meaning and title match, with the bank's glossary (dormant = inactive, AMB = average balance, FD = fixed deposit). Returns the best notes and document passages with their ids. Search for what the design depends on before you design; one focused query at a time.",
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'What you need to know, in a few words, e.g. "inoperative accounts reactivation rules" or "Diwali timing".' } }, required: ['query'] },
  },
  {
    name: 'read_knowledge',
    title: "Reading the bank's knowledge",
    description: 'Read whole notes or documents from the knowledge base by id (from its contents list or search_knowledge). A document comes back whole, up to 12,000 characters.',
    input_schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] },
  },
  {
    name: 'get_context',
    title: 'Reading the context',
    description:
      'Read the CAMPAIGN CONTEXT: everything behind the campaign that does not execute — the manager\'s answers, the brief (findings and assumptions by aspect, including any incentive), each bucket\'s reasoning and size, research, notes, later results. Returns the current entries (the latest per kind + bucket + topic). Filter by kind, bucketId or topic; history: true returns every version.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['answer', 'brief', 'bucket', 'research', 'sizing', 'note', 'metric'] },
        bucketId: { type: 'string' },
        topic: { type: 'string' },
        history: { type: 'boolean' },
      },
    },
  },
  {
    name: 'add_context',
    title: 'Adding to the context',
    description:
      'Add entries to the CAMPAIGN CONTEXT, saved straight to file. Nothing is overwritten: a newer entry on the same kind + bucket + topic becomes the current one and the old one is kept as history. Each entry: {kind, topic, bucketId?, text, source: "manager" | "data" | "assumption" | "agent", data?}. Kinds: "brief" (what you concluded or assumed, topic = aspect such as Goal, Success, Incentive, Timing, Guardrails, Membership); "bucket" (with bucketId; topic "behaviour" = plain-language definition, "rationale" = your AI rationale: why stuck and the lever, with what it rests on, "evidence" with data {level: "measured" | "manager" | "hypothesis"} and the numbers or quotes as text, "metric"); "sizing" (with bucketId, topic "size", data {sql}: warehouse only, a SELECT returning the bucket\'s customer_id values; the app counts it); "research" (what the data showed); "note" (campaign-level reasoning, topic "campaign strategy" (your working plan: buckets, levers, money and budget, rewritten after every change), "measurement", "guardrails" or "everyone_else"; and "campaign brief", the whole campaign in a few plain sentences for readers, rewritten after every build). The manager\'s answers are filed by the app as kind "answer".',
    input_schema: {
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['brief', 'bucket', 'research', 'sizing', 'note', 'metric'] },
              topic: { type: 'string' },
              bucketId: { type: 'string' },
              text: { type: 'string' },
              source: { type: 'string', enum: ['manager', 'data', 'assumption', 'agent'] },
              data: { type: 'object' },
            },
            required: ['kind', 'topic', 'text'],
          },
        },
      },
      required: ['entries'],
    },
  },
  {
    name: 'set_flags',
    title: 'Updating progress',
    description: `Set or clear your progress flags, each with a one-line reason. You own: ${AGENT_FLAGS.join(', ')}. Set a flag true when it genuinely is, and back to false if something you learn undoes it.`,
    input_schema: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: { flag: { type: 'string', enum: AGENT_FLAGS }, value: { type: 'boolean' }, reason: { type: 'string' } },
            required: ['flag', 'value', 'reason'],
          },
        },
      },
      required: ['changes'],
    },
  },
  {
    name: 'edit_journey',
    title: 'Editing a journey',
    description:
      'Change ONE bucket\'s journey precisely, saved straight to file, without rewriting it (keep each changed step\'s rationale, or an experiment\'s hypothesis and successMetric, true to the new version): a list of operations, each {op: "replace" | "replace_from" | "insert_after" | "insert_before" | "remove", path, step}. "replace_from" replaces the step at path AND everything after it in that list with the one step given: use it to split a journey from a step onward (a branch whose routes each carry the rest of the journey to its end). path is the step\'s address from get_campaign (e.g. "2", "1.arms.0.steps.3", "4.paths.1.steps.0", "4.otherwise.0"). step is a full step for replace/insert. Use bucketId "everyone_else" for the everyone-else journey. Leave every other step as it is. Rebuild afterwards.',
    input_schema: {
      type: 'object',
      properties: {
        bucketId: { type: 'string' },
        operations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['replace', 'replace_from', 'insert_after', 'insert_before', 'remove'] },
              path: { type: 'string' },
              step: { $ref: '#/$defs/step' },
            },
            required: ['op', 'path'],
          },
        },
      },
      required: ['bucketId', 'operations'],
      $defs: { step: STEP_DEF },
    },
  },
  ...AGENT_TOOLS,
  {
    name: 'build_campaign',
    title: 'Building the campaign',
    description:
      'Build the campaign on file as ONE campaign on the canvas: the entry, then a chain of bucket rules (first match wins) each leading to its holdout split and journey, then everyone else. Returns what was built and any problems; fix the plan and build again if needed.',
    input_schema: { type: 'object', properties: {} },
  },
];

const INCENTIVE_TOOLS: ToolDef[] = [
  {
    name: 'list_incentives',
    title: "Checking the bank's offers",
    description:
      "The bank's incentive menu: its card benefits and special offers (each marked Benefit or Offer), any of which a campaign may attach, cheapest first, valid for the campaign's dates. Each has its mechanic, trigger (what the customer must do), the goals it fits, its cost to the bank, what it requires (product eligibility set by the bank: a campaign never grants it), who it is meant for, rules only the engine can check, and its exact terms. Never invent an offer, amount or term; use only these, by id. Give bucketId (with data access, once the bucket is sized) to see how many of that bucket meet each offer's requirements and targeting. Each also has its budget, when one applies: its own cap and the tightest bank, portfolio or program budget above it (allowed, consumed, remaining, % used, when it runs out at the current rate). Use them when choosing: prefer offers with room, keep this campaign's estimated offer cost within what is left, and never attach one whose budget status is spent (new issuing has stopped; the build refuses it).",
    input_schema: { type: 'object', properties: { bucketId: { type: 'string', description: 'Optional: a sized bucket, to count who qualifies.' } } },
  },
];

const WAREHOUSE_TOOLS: ToolDef[] = [
  {
    name: 'ask_data',
    title: 'Asking the data',
    description:
      'For questions that need several queries or a verdict. Ask a question, or put a hypothesis to it, in plain English (e.g. "Do customers lapsed 61-90 days usually come back on their own?", "Most occasional spenders are EMI-eligible"). A data analyst writes and runs the queries. You get back its answer (the bottom line, the numbers behind it, what the data cannot tell) AND its workbook: every query it ran with its purpose, SQL and the rows that came back. Check the answer against the rows. Everything is filed in the notebook. For a quick count, use run_sql_query yourself. Give sizeBucket to have it size a bucket whose rule can\'t be written in signals (buckets with signal rules are sized by the app). Exact checks (who qualifies for an offer) use list_incentives, not this.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question or hypothesis, in plain English. Mention a bucket by name if it is about one.' },
        sizeBucket: { type: 'string', description: 'Optional: a bucket id to size (its rule as you defined it, after earlier buckets in priority order).' },
      },
      required: ['question'],
    },
  },
  {
    name: 'get_table_schema',
    title: 'Reading the data warehouse',
    description: "Lists the bank's warehouse tables, their columns, row counts, example values, and the date the data runs to (treat that date as 'today' for recency).",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'run_sql_query',
    title: 'Querying the data',
    description:
      'Run ONE read-only SQLite SELECT (or WITH … SELECT) against the warehouse. Returns up to 200 rows. Aggregate in SQL rather than pulling raw rows. Say in `purpose` what you are trying to learn. Every query is filed in the notebook with its rows under a short id (the reply says which, e.g. Q7): cite it as [Q7] after any sentence that uses its numbers. In a long turn, older results here may be shortened; re-read them with get_context rather than re-running.',
    input_schema: { type: 'object', properties: { sql: { type: 'string' }, purpose: { type: 'string' } }, required: ['sql', 'purpose'] },
  },
];

/** Questions with no options, not declared yes/no, that aren't yes/no questions (e.g. "How many…?", "…, or …?"): they need options. */
export function needsOptions(raw: unknown): string[] {
  const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  return list
    .filter((q) => q && typeof q.text === 'string' && q.text.trim())
    .filter((q) => q.answerType !== 'yesno' && !(Array.isArray(q.options) && q.options.length) && !(Array.isArray(q.suggestions) && q.suggestions.length))
    .filter((q) => {
      const t = String(q.text).replace(/\*/g, '').trim();
      const yesNo = /^(is|are|do|does|did|should|shall|can|could|will|would|has|have|may|must)\b/i.test(t) && !/,?\s+or\s+/i.test(t);
      return !yesNo;
    })
    .map((q) => String(q.text).replace(/\*/g, '').trim().slice(0, 80));
}

export function toolsFor(warehouse: boolean, incentives = false, kind: 'flow' | 'campaign' = 'campaign'): ToolDef[] {
  const extra = [...(warehouse ? WAREHOUSE_TOOLS : []), ...(incentives ? INCENTIVE_TOOLS : [])];
  const i = BASE_TOOLS.findIndex((t) => t.name === 'build_campaign');
  const all = extra.length ? [...BASE_TOOLS.slice(0, i), ...extra, ...BASE_TOOLS.slice(i)] : BASE_TOOLS;
  // Both kinds can experiment (Nimit, 2026-12-02): journeys and campaigns get the same tools.
  void kind;
  return all;
}


const LOOKUP_DONE: Record<string, string> = {
  list_event_types: 'Looked up trigger events',
  list_audience_attributes: 'Looked up customer fields',
  list_channels: 'Checked channels',
  check_template_availability: 'Checked message templates',
  list_step_types: 'Looked up journey step types',
};

export const TOOL_TITLES: Record<string, { running: string; done: string }> = {
  ...Object.fromEntries(AGENT_TOOLS.map((t) => [t.name, { running: t.title, done: LOOKUP_DONE[t.name] ?? t.title }])),
  ask_questions: { running: 'Putting questions to you', done: 'Asked you questions' },
  get_campaign: { running: 'Reading the campaign', done: 'Read the campaign' },
  create_campaign: { running: 'Creating the campaign', done: 'Created the campaign' },
  edit_campaign: { running: 'Editing the campaign', done: 'Edited the campaign' },
  create_bucket: { running: 'Creating a bucket', done: 'Created a bucket' },
  edit_bucket: { running: 'Editing a bucket', done: 'Edited a bucket' },
  get_context: { running: 'Reading the context', done: 'Read the context' },
  search_knowledge: { running: "Searching the bank's knowledge", done: 'Looked up the knowledge base' },
  find_cohorts: { running: 'Searching the cohorts', done: 'Looked up the cohorts' },
  get_cohort_detail: { running: 'Reading a cohort', done: 'Read a cohort' },
  read_knowledge: { running: "Reading the bank's knowledge", done: 'Read the knowledge base' },
  list_links: { running: "Checking the bank's links", done: "Checked the bank's links" },
  list_signals: { running: 'Checking customer signals', done: 'Checked customer signals' },
  ask_data: { running: 'Asking the data', done: 'Asked the data' },
  list_incentives: { running: "Checking the bank's offers", done: "Checked the bank's offers" },
  add_context: { running: 'Adding to the context', done: 'Added to the context' },
  set_flags: { running: 'Updating progress', done: 'Updated progress' },
  edit_journey: { running: 'Editing a journey', done: 'Edited a journey' },
  get_table_schema: { running: 'Reading the data warehouse', done: 'Read the data warehouse' },
  run_sql_query: { running: 'Querying the data', done: 'Queried the data' },
  build_campaign: { running: 'Building the campaign', done: 'Built the campaign' },
};

export interface ToolEnv {
  tenant: TenantConfig;
  availableChannels: Channel[];
  goalStatement: string;
  /** Everything the manager has written in this chat (the brief and messages): an [M] source. */
  managerSaid?: string[];
  sessionId: string;
  /** Set when the tenant has a warehouse. */
  warehouseBank?: string;
  /** Lookup results already fetched this turn, keyed by name+input. */
  lookupCache: Map<string, unknown>;
  /** The bank's link registry. */
  links?: BankLink[];
  /** Bank-wide delivery policy: undelivered WhatsApp/RCS goes again by SMS. */
  smsFallback?: boolean;
}

export interface ToolOutcome {
  state: AgentState;
  /** What goes back to the model as the tool_result. */
  forModel: string;
  /** One line for the activity row. */
  summary: string;
  doneTitle?: string;
  ok: boolean;
  result?: unknown;
  asked?: AgentQuestion[];
  /** This call means the manager acts next (questions asked, sign-off requested). */
  endsTurn?: boolean;
  build?: { graph: unknown; campaign: unknown; notes: string[] };
}

const flagLine = (s: AgentState) =>
  Object.entries(s.flags)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');


/**
 * The campaign object as get_campaign returns it. Journeys come with each
 * step's address, which is what edit_journey takes.
 */
export function campaignView(state: AgentState, part: string): unknown | null {
  // Step ids are the backend's; the agent never sees them.
  const c = { ...state.campaign, buckets: state.campaign.buckets.map((b) => ({ ...b, journey: stripJourneyIds(b.journey) })), everyoneElse: state.campaign.everyoneElse ? { ...state.campaign.everyoneElse, journey: stripJourneyIds(state.campaign.everyoneElse.journey) ?? undefined } : null };
  const withOutline = (steps: BpStep[] | null | undefined) => (steps?.length ? { journey: steps, outline: outline(steps) } : { journey: null });
  const { buckets, everyoneElse, ...shell } = c;
  if (part === 'shell') return { ...shell, everyoneElse: everyoneElse ? { approach: everyoneElse.approach, outline: outline(everyoneElse.journey ?? []) } : null };
  if (part === 'everyone_else') return everyoneElse ? { approach: everyoneElse.approach, ...withOutline(everyoneElse.journey) } : null;
  if (part === 'all')
    return {
      ...shell,
      everyoneElse: everyoneElse ? { approach: everyoneElse.approach, outline: outline(everyoneElse.journey ?? []) } : null,
      buckets: buckets.map(({ journey, ...b }) => ({ ...b, outline: journey?.length ? outline(journey) : null })),
      built: state.flags.campaignBuilt,
    };
  const b = buckets.find((x) => x.id === part);
  return b ? { ...b, ...withOutline(b.journey) } : null;
}

/** Counts a sizing entry's SQL against the warehouse and records the size (or why it failed) in its data. */
function sizeEntries(raw: unknown, env: ToolEnv, scope?: CampaignObject['scope']): { entries: unknown[]; lines: string[] } {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const lines: string[] = [];
  const entries = list.map((item) => {
    const e = (item ?? {}) as { kind?: unknown; bucketId?: unknown; data?: Record<string, unknown> };
    const raw = typeof e.data?.sql === 'string' ? e.data.sql : undefined;
    if (e.kind !== 'sizing' || !raw) return item;
    // Kept within the scope: only cardholders of the scoped logos are counted, whatever the query says.
    const sql = withinScope(raw, scope);
    if (!env.warehouseBank) {
      lines.push(`${String(e.bucketId ?? '?')}: not sized (no data warehouse for this bank).`);
      return { ...e, data: { ...e.data, error: 'No data warehouse for this bank' } };
    }
    try {
      const n = countCustomers(env.warehouseBank, sql);
      lines.push(`${String(e.bucketId ?? '?')}: ${n.toLocaleString('en-IN')} customers.`);
      return { ...e, data: { ...e.data, sql, size: n } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lines.push(`${String(e.bucketId ?? '?')}: the SQL failed (${msg}); fix it and add the sizing again.`);
      return { ...e, data: { ...e.data, error: msg } };
    }
  });
  return { entries, lines };
}

export function runToolCall(name: string, input: Record<string, unknown>, state: AgentState, env: ToolEnv): ToolOutcome {
  const out = runToolCallInner(name, input, state, env);
  if (!out.ok || !env.links || !['create_bucket', 'edit_bucket', 'edit_journey', 'create_campaign', 'edit_campaign'].includes(name) || out.state.campaign === state.campaign) return out;
  // A link that cannot be sent is refused like any other hard rule — but only
  // when this edit introduced it; problems already there are left to the build
  // checks and repair turns, so they never block an unrelated edit.
  const lanes = (c: AgentState['campaign']) => [...c.buckets.map((b) => b.journey), c.everyoneElse?.journey ?? null];
  const fb = env.smsFallback ?? true;
  const before = new Set(lanes(state.campaign).flatMap((j) => linkProblemsIn(j, env.links!, fb)));
  const fresh = lanes(out.state.campaign).flatMap((j) => linkProblemsIn(j, env.links!, fb)).filter((p) => !before.has(p));
  if (!fresh.length) return out;
  const usable = env.links.filter((l) => l.status === 'active').map((l) => `${l.ref}${l.shortUrl ? '' : ' (not for SMS)'}`).join(', ');
  return { state, ok: false, summary: 'Link not usable', forModel: `Nothing was saved: ${fresh.join('; ')}. Usable links: ${usable || 'none'}. Pick one of these, or leave the link out if the message only informs or nothing fits (then say so).` };
}

function runToolCallInner(name: string, input: Record<string, unknown>, state: AgentState, env: ToolEnv): ToolOutcome {
  switch (name) {
    case 'ask_questions': {
      // Without options a question becomes Yes / No. Only allow that for a real yes/no question.
      const missing = needsOptions(input.questions);
      if (missing.length)
        return {
          state,
          ok: false,
          summary: 'Questions need options',
          forModel: `Nothing was asked. ${missing.map((t) => `"${t}"`).join(', ')} ${missing.length === 1 ? 'is not a yes/no question but has' : 'are not yes/no questions but have'} no options, so the manager would only see Yes / No. Give each one 2-4 options (answerType "single" or "multi"), or rephrase it as a yes/no question, and ask all the questions again in one call.`,
        };
      // The scope question always offers every card the bank issues, plus "All cards", whatever the designer listed (options are otherwise capped at 4).
      const logos = logosFor(env.tenant);
      const scoped = Array.isArray(input.questions) && logos.length
        ? (input.questions as Record<string, unknown>[]).map((q) =>
            /^scope$/i.test(String(q.aspect ?? '')) ? { ...q, answerType: 'multi', options: [...logos.map((l) => shortLogoName(l.name)), 'All cards'] } : q,
          )
        : input.questions;
      const { state: next, added, dropped } = addQuestions(state, scoped);
      if (!added.length) return { state, ok: false, forModel: 'No usable questions: each needs aspect, text and answerType.', summary: 'No usable questions' };
      const aspects = [...new Set(added.map((q) => q.aspect))];
      return {
        state: next,
        ok: true,
        asked: added,
        endsTurn: true,
        doneTitle: `Asked you ${added.length} question${added.length === 1 ? '' : 's'}`,
        summary: aspects.join(' · '),
        result: added.map((q) => ({ aspect: q.aspect, question: q.text, ...(q.why ? { why: q.why } : {}), type: q.answerType, options: q.options ?? [] })),
        forModel: `${added.length} question(s) are on the manager's form${dropped ? ` (${dropped} dropped: missing text)` : ''}.${added.some((q) => !q.why) ? ` These have no why, so the manager cannot see why you ask: ${added.filter((q) => !q.why).map((q) => q.id).join(', ')}.` : ''} questionsAnswered is now false. If the manager told you anything this turn that is not filed yet, file it now. Then write one or two sentences — what you understood so far — and end your turn. Do not repeat the questions in your message.`,
      };
    }

    case 'get_campaign': {
      const part = typeof input.part === 'string' && input.part.trim() ? input.part.trim() : 'all';
      const view = campaignView(state, part);
      if (!view) return { state, ok: false, forModel: `No part "${part}". Use all, shell, everyone_else, or one of these bucket ids: ${state.campaign.buckets.map((b) => b.id).join(', ') || '(none yet)'}.`, summary: `No part "${part}"` };
      return { state, ok: true, doneTitle: part === 'all' ? 'Read the campaign' : `Read the campaign (${part})`, summary: part, result: view, forModel: JSON.stringify(view) };
    }

    case 'create_campaign':
    case 'edit_campaign': {
      const c = state.campaign;
      // Kind and membership are set by the app when the item is created, so they don't make a campaign exist.
      const exists = !!(c.name || c.goal || c.entry || c.buckets.length);
      if (name === 'create_campaign' && exists) return { state, ok: false, forModel: 'Not saved: the campaign already exists. Change it with edit_campaign.', summary: 'Campaign already exists' };
      if (name === 'edit_campaign' && !exists) return { state, ok: false, forModel: 'Not saved: there is no campaign yet. Create it with create_campaign.', summary: 'No campaign yet' };
      // A scope sent along is checked against the bank's logos (ids or names) first.
      if (input.scope !== undefined) {
        const parsed = parseScope(input.scope, logosFor(env.tenant));
        if ('error' in parsed) return { state, ok: false, forModel: `Not saved: ${parsed.error}`, summary: parsed.error };
        input = { ...input, scope: parsed.value };
      }
      // An entry on an event: checked against the bank's library, its filters against the event's attributes.
      if (input.entry && typeof input.entry === 'object' && (input.entry as { event?: unknown }).event !== undefined) {
        const r = eventEntry(env.tenant.tenantId, input.entry as Record<string, unknown>);
        if ('error' in r) return { state, ok: false, forModel: `Not saved: ${r.error}`, summary: 'Unknown trigger event' };
        input = { ...input, entry: r.entry };
      }
      const res = updateCampaign(state, input);
      if (res.error) return { state, ok: false, forModel: `Not saved: ${res.error}`, summary: res.error };
      const { buckets: _b, ...shell } = res.state.campaign;
      void _b;
      return { state: res.state, ok: true, doneTitle: name === 'create_campaign' ? 'Created the campaign' : 'Edited the campaign', summary: res.said, result: shell, forModel: `Saved. ${res.said} Flags now: ${flagLine(res.state)}.` };
    }

    case 'create_bucket':
    case 'edit_bucket': {
      const known = state.campaign.buckets.some((b) => b.id === input.id);
      if (name === 'create_bucket' && known) return { state, ok: false, forModel: `Not saved: bucket "${String(input.id)}" already exists. Change it with edit_bucket.`, summary: 'Bucket already exists' };
      if (name === 'edit_bucket' && !known) return { state, ok: false, forModel: `Not saved: there is no bucket "${String(input.id)}". Create it with create_bucket. Buckets now: ${state.campaign.buckets.map((b) => b.id).join(', ') || 'none'}.`, summary: 'No such bucket' };
      if (input.remove === true) {
        const res = removeBucket(state, String(input.id ?? ''), typeof input.reason === 'string' ? input.reason : '');
        if (res.error) return { state, ok: false, forModel: res.error, summary: res.error };
        return { state: res.state, ok: true, doneTitle: 'Removed a bucket', summary: String(input.id), forModel: `Removed and saved. Buckets now: ${res.state.campaign.buckets.map((x) => x.id).join(', ') || 'none'}. Its context is kept as history.` };
      }
      const { remove: _r, reason: _why, ...fields } = input;
      void _r;
      void _why;
      const isNew = !state.campaign.buckets.some((b) => b.id === fields.id);
      const res = upsertBucket(state, fields);
      if (res.error || !res.bucket) return { state, ok: false, forModel: `Not saved: ${res.error}`, summary: res.error ?? 'Not saved' };
      const b = res.bucket;
      return {
        state: res.state,
        ok: true,
        doneTitle: `${isNew ? 'Added' : 'Updated'} bucket "${b.name}"`,
        summary: [b.journey?.length ? `${b.journey.length}-step journey` : 'no journey yet', b.holdoutPct ? `${b.holdoutPct}% holdout` : ''].filter(Boolean).join(' · '),
        result: { id: b.id, name: b.name, priority: b.priority, rule: b.rule, holdoutPct: b.holdoutPct, journeySteps: b.journey?.length ?? 0 },
        forModel: `Saved. ${res.said} Buckets now: ${res.state.campaign.buckets.map((x) => `${x.priority}. ${x.id}${x.journey?.length ? ' [journey]' : ''}`).join('; ')}.${isNew ? ' File its reasoning (behaviour, rationale, evidence, metric) with add_context.' : ''}`,
      };
    }

    case 'list_logos': {
      const list = logosFor(env.tenant).map(logoForAgent);
      return { state, ok: true, doneTitle: "Checked the bank's products", summary: `${list.length} product${list.length === 1 ? '' : 's'}`, result: list, forModel: JSON.stringify(list) };
    }

    case 'set_analytics': {
      const parsed = parseAnalytics(input);
      if ('error' in parsed) return { state, ok: false, forModel: `Not saved: ${parsed.error}`, summary: parsed.error };
      if (!env.warehouseBank) return { state, ok: false, forModel: 'Not saved: this bank has no data warehouse, so the analytics cannot be run.', summary: 'No data warehouse' };
      // Run every query now: what works is kept; a refused chart comes back with its reason to fix.
      const kpi = runChart(env.warehouseBank, parsed.value.kpi, state.campaign.scope);
      if (kpi.error) return { state, ok: false, forModel: `Not saved: the KPI was refused: ${kpi.error} Fix it and send the whole set again.`, summary: 'KPI refused' };
      const refused: string[] = [];
      const charts = parsed.value.charts.filter((ch) => {
        const r = runChart(env.warehouseBank!, ch, state.campaign.scope);
        if (r.error) refused.push(r.error);
        return !r.error;
      });
      const spec = { kpi: parsed.value.kpi, charts };
      const next = { ...state, campaign: { ...state.campaign, analytics: spec } };
      return {
        state: next,
        ok: true,
        doneTitle: `Wrote the analytics: ${spec.kpi.title}`,
        summary: `KPI + ${charts.length} chart${charts.length === 1 ? '' : 's'}${refused.length ? `, ${refused.length} refused` : ''}`,
        result: { kpi: spec.kpi.title, charts: charts.map((c) => c.title), refused },
        forModel: `Saved: the KPI and ${charts.length} chart(s).${refused.length ? ` Refused (fix and send the whole set again): ${refused.join(' ')}` : ''}`,
      };
    }

    case 'set_scope': {
      const parsed = parseScope(input, logosFor(env.tenant));
      if ('error' in parsed) return { state, ok: false, forModel: `Not saved: ${parsed.error}`, summary: parsed.error };
      const res = updateCampaign(state, { scope: parsed.value });
      if (res.error) return { state, ok: false, forModel: `Not saved: ${res.error}`, summary: res.error };
      const text = scopeText(parsed.value, logosFor(env.tenant));
      return { state: res.state, ok: true, doneTitle: `Set the cards: ${text}`, summary: text, result: parsed.value, forModel: `Saved. Scope: ${text}. Every size and rule now counts only cardholders of ${'all' in parsed.value ? 'any of the bank\'s cards' : 'these logos'}.` };
    }

    case 'list_links': {
      const list = (env.links ?? []).filter((l) => l.status === 'active').map(forAgent);
      const retired = (env.links ?? []).filter((l) => l.status === 'retired').map((l) => l.ref);
      return {
        state,
        ok: true,
        doneTitle: "Checked the bank's links",
        summary: `${list.length} link${list.length === 1 ? '' : 's'}${list.some((l) => !l.smsReady) ? `, ${list.filter((l) => !l.smsReady).length} not ready for SMS` : ''}`,
        result: list,
        forModel: list.length ? `${JSON.stringify(list)}${retired.length ? ` Retired (do not use): ${retired.join(', ')}.` : ''}` : 'This bank has no links registered. Messages can only inform, or point customers to the app in words; say so to the manager.',
      };
    }

    case 'list_cohorts': {
      const list = liveCohorts(env.tenant.tenantId).map(cohortBrief);
      return { state, ok: true, doneTitle: 'Checked the cohorts', summary: `${list.length} cohort${list.length === 1 ? '' : 's'}`, result: list, forModel: list.length ? JSON.stringify(list) : 'No approved cohorts for this bank yet: build groups from data as usual.' };
    }
    case 'get_cohort_detail': {
      const d = cohortDetail(env.tenant.tenantId, String(input.id ?? ''));
      if (!d) return { state, ok: false, summary: 'Not found', forModel: `"${String(input.id ?? '')}" is not an approved cohort. Use find_cohorts.` };
      return { state, ok: true, doneTitle: `Read the cohort: ${d.name}`, summary: `${d.name}: ${d.customers.toLocaleString('en-IN')} customers`, result: d, forModel: JSON.stringify(d) };
    }
    case 'list_products': {
      // Live products for the item's product types (a savings item sees savings and debit products), with their checks.
      const lines = state.campaign.scope ? linesOfScope(state.campaign.scope) : undefined;
      const list = productsFor(env.tenant)
        .filter((p) => p.status === 'live' && (!lines || !p.line || lines.includes(p.line)))
        .map((p) => productForAgent(p, env.tenant));
      return { state, ok: true, doneTitle: 'Checked the cross-sell catalogue', summary: `${list.length} product${list.length === 1 ? '' : 's'}`, result: list, forModel: JSON.stringify(list) };
    }
    case 'list_signals': {
      // Only signals about the item's product types (and about the customer): a savings item gets savings signals, not card spend.
      const list = signalsForAgent(signalsFor(env.tenant, state.campaign.scope ? linesOfScope(state.campaign.scope) : undefined));
      const data = list.filter((x) => x.kind !== 'journey').length;
      return {
        state,
        ok: true,
        doneTitle: 'Checked customer signals',
        summary: `${list.length} signals${data ? '' : ' (journey only: no data access)'}`,
        result: list,
        forModel: `${JSON.stringify(list)}${data ? '' : ' This bank has no data access, so only journey signals exist: buckets are hypotheses from the manager and your judgement.'}`,
      };
    }

    case 'list_incentives': {
      const all = offersFor(env.tenant);
      if (!all.length) return { state, ok: true, summary: 'No incentive menu', forModel: 'This bank has no incentive menu: campaigns persuade with communication only. Never offer or invent an incentive.' };
      const signals = signalsFor(env.tenant);
      // Only offers that cover every card logo this campaign is for (an ACE-only offer can't go to ELITE+ holders).
      const valid = all.filter((i) => validFor(i, state.campaign.schedule, todayIST()) && coversScope(i, state.campaign.scope)).sort((a, b) => a.maxCostPerCustomer - b.maxCostPerCustomer);
      const bucketId = typeof input.bucketId === 'string' ? input.bucketId : '';
      const sizing = bucketId ? bucketContext(state.context.entries)[bucketId]?.sql : undefined;
      let note = '';
      if (bucketId && !env.warehouseBank) note = ' This bank has no data access, so who qualifies can only be judged from the rules; the engine checks each customer when it issues an offer.';
      else if (bucketId && !sizing) note = ` Bucket "${bucketId}" has no sizing query yet, so who qualifies can't be counted. Size it first (add_context kind "sizing").`;
      const list = valid.map((i) => {
        // Its budgets (2026-12-03): its own cap and the tightest bank, portfolio or program budget above it.
        const budget = budgetBrief(budgetStatusOf(env.tenant.tenantId, i.id));
        const base = { ...incentiveForAgent(i, signals), ...(budget ? { budget } : {}) };
        if (!bucketId || !sizing || !env.warehouseBank) return base;
        const q = qualifyingShare(env.warehouseBank, signals, sizing, i, state.campaign.scope);
        if ('error' in q) return { ...base, qualifying: q.error };
        const pct = (n: number) => (q.size ? Math.round((100 * n) / q.size) : 0);
        return { ...base, qualifying: { bucketSize: q.size, meetRequirements: q.meetRequires, meetRequirementsPct: pct(q.meetRequires), qualify: q.qualify, qualifyPct: pct(q.qualify) } };
      });
      const dropped = all.length - valid.length;
      return {
        state,
        ok: true,
        doneTitle: "Checked the bank's offers",
        summary: `${list.length} offer${list.length === 1 ? '' : 's'}${bucketId ? ` for ${bucketId}` : ''}`,
        result: list,
        forModel: `${JSON.stringify(list)}${dropped ? ` ${dropped} more not valid for the campaign's dates, paused, still drafts, or not for all of its cards.` : ''}${note} MOCK library: standard credit card offers with dummy figures.`,
      };
    }

    case 'get_context': {
      const filter = {
        ...(typeof input.kind === 'string' ? { kind: input.kind } : {}),
        ...(typeof input.bucketId === 'string' ? { bucketId: input.bucketId } : {}),
        ...(typeof input.topic === 'string' ? { topic: input.topic } : {}),
      };
      const list = input.history === true ? entryHistory(state.context.entries, filter) : currentEntries(state.context.entries, filter);
      const view = list.map(({ id, at, kind, topic, bucketId, text, source, data }) => ({ id, at, kind, topic, ...(bucketId ? { bucketId } : {}), text, source, ...(data ? { data } : {}) }));
      return { state, ok: true, doneTitle: 'Read the context', summary: `${view.length} entr${view.length === 1 ? 'y' : 'ies'}`, result: view, forModel: view.length ? JSON.stringify(view) : 'Nothing in the context matches.' };
    }

    case 'add_context': {
      const sized = sizeEntries(input.entries, env, state.campaign.scope);
      const res = addContext(state, sized.entries);
      if (!res.added.length) return { state, ok: false, forModel: 'Nothing added: each entry needs kind, topic and text.', summary: 'Nothing added' };
      // Say plainly when an entry took over a slot that already had a current value.
      const before = new Map(currentEntries(state.context.entries).map((e) => [contextKey(e), e]));
      const replaced = res.added
        .map((e) => before.get(contextKey(e)))
        .filter((e): e is NonNullable<typeof e> => !!e && e.kind !== 'sizing')
        .map((e) => `${e.kind}${e.bucketId ? `/${e.bucketId}` : ''} "${e.topic}" (was: "${e.text.slice(0, 120)}")`);
      const kinds = [...new Set(res.added.map((e) => e.kind))];
      return {
        state: res.state,
        ok: true,
        doneTitle: `Added to the context (${kinds.join(', ')})`,
        summary: res.added.map((e) => `${e.bucketId ? `${e.bucketId} · ` : ''}${e.topic}`).join('; ').slice(0, 160),
        result: res.added,
        forModel: `Saved ${res.added.length} entr${res.added.length === 1 ? 'y' : 'ies'}${res.dropped ? ` (${res.dropped} dropped: missing kind, topic or text)` : ''}.${sized.lines.length ? ` Sizing: ${sized.lines.join(' ')}` : ''}${replaced.length ? ` These REPLACED the current entry on the same topic (the old one is kept only as history): ${replaced.join('; ')}. If you meant to add a new fact rather than update that one, add the old text back and give the new fact its own topic.` : ''}`,
      };
    }

    case 'set_flags': {
      const changes = Array.isArray(input.changes) ? input.changes : [];
      let next = state;
      const applied: string[] = [];
      const refused: string[] = [];
      for (const c of changes) {
        const ch = (c ?? {}) as Record<string, unknown>;
        if (typeof ch.flag === 'string' && isAgentFlag(ch.flag) && typeof ch.value === 'boolean') {
          next = setFlag(next, ch.flag, ch.value, 'agent', typeof ch.reason === 'string' ? ch.reason : '');
          applied.push(`${ch.flag}=${ch.value}`);
        } else refused.push(String(ch.flag));
      }
      return {
        state: next,
        ok: applied.length > 0,
        summary: applied.join(', ') || 'No change',
        result: applied,
        forModel: `${applied.length ? `Set ${applied.join(', ')}.` : 'Nothing changed.'}${refused.length ? ` Not yours to set: ${refused.join(', ')} (the manager or the app sets those).` : ''} Flags now: ${flagLine(next)}.`,
      };
    }

    case 'edit_journey': {
      // Operations sometimes arrive as JSON text: read them rather than treating them as none.
      let rawOps: unknown = input.operations;
      if (typeof rawOps === 'string') {
        try {
          rawOps = JSON.parse(rawOps);
        } catch {
          rawOps = null;
        }
      }
      if (!Array.isArray(rawOps) || !rawOps.length) return { state, ok: false, summary: 'No operations', forModel: 'Not changed: operations must be a non-empty list (a JSON array) of {op, path, step}.' };
      const ops = rawOps;
      const res = editJourney(state, String(input.bucketId ?? ''), ops as never);
      if (res.error) return { state, ok: false, forModel: `Not changed: ${res.error}`, summary: res.error };
      return { state: res.state, ok: true, doneTitle: 'Edited a journey', summary: res.said, result: { bucketId: input.bucketId, operations: ops }, forModel: `${res.said} The canvas is out of date until you call build_campaign.` };
    }

    case 'get_table_schema': {
      if (!env.warehouseBank) return { state, ok: false, forModel: 'This tenant has no data warehouse.', summary: 'No warehouse' };
      const cached = env.lookupCache.get('schema');
      const schema = cached ?? warehouseSchema(env.warehouseBank);
      env.lookupCache.set('schema', schema);
      const s = schema as ReturnType<typeof warehouseSchema>;
      return {
        state,
        ok: true,
        summary: `${s.tables.length} tables${s.dataAsOf ? `, data to ${s.dataAsOf}` : ''}`,
        result: s,
        forModel: cached ? 'You already have the schema above in this turn. Use it.' : JSON.stringify(s),
      };
    }

    case 'run_sql_query': {
      if (!env.warehouseBank) return { state, ok: false, forModel: 'This tenant has no data warehouse.', summary: 'No warehouse' };
      const sql = String(input.sql ?? '');
      try {
        const r = runWarehouseQuery(env.warehouseBank, sql);
        // Every query is filed in the notebook with its rows: the evidence stays inspectable, and
        // compaction can shorten old results in the conversation without losing them.
        // Each query gets a short id the agent cites inline ("[Q7]"); its own topic, so re-running
        // a purpose never replaces an older query a note cites. Rows kept as the agent saw them.
        const purpose = typeof input.purpose === 'string' && input.purpose.trim() ? input.purpose.trim() : 'query';
        const qid = nextQid(state.context);
        const filed = addContext(state, [
          {
            kind: 'research',
            topic: `query: ${qid} ${purpose.replace(/\s+/g, ' ').slice(0, 80)}`,
            text: `${purpose} (${r.rows.length}${r.truncated ? '+' : ''} rows)`,
            source: 'data',
            data: { qid, purpose, sql, columns: r.columns, rows: r.rows, truncated: r.truncated },
          },
        ]).state;
        return {
          state: filed,
          ok: true,
          summary: `${typeof input.purpose === 'string' ? input.purpose : 'Query'} · ${r.rows.length}${r.truncated ? '+' : ''} rows`,
          result: { sql, purpose: input.purpose, rows: r.rows.slice(0, 50), truncated: r.truncated || r.rows.length > 50, ms: r.ms },
          forModel: JSON.stringify({ filedAs: qid, cite: `[${qid}]`, columns: r.columns, rows: r.rows, truncated: r.truncated }),
        };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { state, ok: false, summary: msg, result: { sql, error: msg }, forModel: `Query failed: ${msg}` };
      }
    }

    case 'read_knowledge': {
      const ids = Array.isArray(input.ids) ? (input.ids as unknown[]).map(String) : [];
      if (!ids.length) return { state, ok: false, summary: 'No ids', forModel: 'Give ids: the notes or documents to read, from the contents list or search_knowledge.' };
      const r = readKnowledge(env.tenant.tenantId, ids);
      return {
        state,
        ok: r.found.length > 0,
        summary: r.found.length ? `Read ${r.found.map((f) => f.title).join(', ')}` : 'Nothing found',
        result: r,
        forModel: JSON.stringify(r),
      };
    }

    case 'build_campaign':
      // Scope first: nothing is built until it is clear which cards it is for.
      if (!state.campaign.scope)
        return {
          state,
          ok: false,
          forModel: `Not built: the scope isn't decided. Which card(s) is this for? If the brief doesn't say, ask the manager (options: the bank's logos from list_logos, plus "All cards"), then set_scope. Logos: ${logosFor(env.tenant).map((l) => l.name).join(', ')}.`,
          summary: 'Scope not decided',
        };
      return buildCampaign(state, env);

    default: {
      if (!AGENT_TOOLS.some((t) => t.name === name)) return { state, ok: false, forModel: `Unknown tool ${name}.`, summary: 'Unknown tool' };
      const key = `${name}:${JSON.stringify(input ?? {})}`;
      if (env.lookupCache.has(key)) {
        return { state, ok: true, summary: 'Already fetched this turn', result: env.lookupCache.get(key), forModel: 'You already have this result above in this turn. Use it.' };
      }
      const run = runTool(name, input ?? {}, { tenant: env.tenant });
      env.lookupCache.set(key, run.result);
      return { state, ok: run.ok, summary: run.summary, result: run.result, forModel: JSON.stringify(run.result) };
    }
  }
}

/** {event, where[]} from the designer, as a stored event entry; refused with the reason when it isn't real. */
export function eventEntry(tenantId: string, e: Record<string, unknown>): { entry: Record<string, unknown> } | { error: string } {
  const ev = findEvent(tenantId, String(e.event ?? ''));
  const names = () => liveEvents(tenantId).map((x) => x.name).join(', ');
  if (!ev) return { error: `"${String(e.event)}" is not in the bank's event library. A journey or campaign can start on: ${names()}. Account-level facts (salary credited, account opened, autopay set up) can't start one: use an audience entry for those.` };
  if (ev.status === 'retired') return { error: `"${ev.name}" is retired in the bank's library: nothing new may start on it. Choose another: ${names()}.` };
  const where: { attribute: string; operator: string; value: unknown }[] = [];
  for (const w of (Array.isArray(e.where) ? e.where : []) as Record<string, unknown>[]) {
    // By its name or its payload key ("pre-approved amount" or pre_approved_amount); stored under its name.
    const attr = ev.attributes.find((a) => a.name.toLowerCase() === String(w?.attribute ?? '').toLowerCase() || attributeKey(a.name) === String(w?.attribute ?? '').toLowerCase());
    if (!attr) return { error: `"${ev.name}" has no attribute "${String(w?.attribute)}". Its attributes: ${ev.attributes.map((a) => a.name).join(', ') || 'none'}.` };
    const op = String(w.operator ?? 'is');
    if (!(WHERE_OPS as readonly string[]).includes(op)) return { error: `Unknown operator "${op}": use ${WHERE_OPS.join(', ')}.` };
    if ((op === 'at least' || op === 'at most') && attr.type !== 'number') return { error: `"${attr.name}" is not a number, so "${op}" doesn't apply.` };
    const vals = Array.isArray(w.value) ? (w.value as unknown[]).map(String) : [String(w.value ?? '')];
    if (attr.values?.length) {
      const bad = vals.filter((v) => !attr.values!.some((x) => x.toLowerCase() === v.toLowerCase()));
      if (bad.length) return { error: `"${attr.name}" takes ${attr.values.join(', ')}; not ${bad.join(', ')}.` };
    }
    // A yes/no attribute is stored as true or false, whatever words were used ("no", "No", "false").
    if (attr.type === 'yes/no') {
      const yes = /^(yes|true|y|1)$/i.test(vals[0]);
      if (!yes && !/^(no|false|n|0)$/i.test(vals[0])) return { error: `"${attr.name}" is yes or no; not "${vals[0]}".` };
      where.push({ attribute: attr.name, operator: op === 'is not' ? 'is not' : 'is', value: yes ? 'yes' : 'no' });
      continue;
    }
    where.push({ attribute: attr.name, operator: op, value: attr.type === 'number' ? Number(vals[0]) : op === 'is any of' ? vals : vals[0] });
  }
  return { entry: { kind: 'event', eventCategory: ev.category, eventType: ev.name, ...(where.length ? { where } : {}) } };
}

export function buildCampaign(state: AgentState, env: ToolEnv): ToolOutcome {
  // Buckets with signal rules are sized by code, before anything that reads sizes.
  const sizedByApp = autoSizeBuckets(state, env.tenant);
  let next = sizedByApp.state;
  const compiled = planToBlueprint(next.campaign);
  if (!compiled.blueprint) {
    next = log(next, 'app', 'build_failed', compiled.problems.join(' '));
    return { state: next, ok: false, forModel: `Nothing to build: ${compiled.problems.join(' ')}`, summary: 'Nothing to build', result: compiled.problems };
  }
  let built;
  try {
    built = buildFromBlueprint(compiled.blueprint, {
      availableChannels: env.availableChannels,
      templateLibraryAccess: env.tenant.templateLibraryAccess === 'synthetic-demo' ? 'synthetic-demo' : 'unavailable',
      signals: signalsFor(env.tenant),
      products: productsFor(env.tenant).filter((p) => p.status === 'live').map((p) => p.product_id),
      cohorts: liveCohorts(env.tenant.tenantId).map((c) => c.id),
      events: usableEventCategories(env.tenant.tenantId),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    next = log(next, 'app', 'build_failed', msg);
    return { state: next, ok: false, forModel: `The build engine failed: ${msg}. Check the buckets' rules and journeys and try again.`, summary: 'Build failed' };
  }
  const nodes = Object.values(built.graph.nodes ?? {}) as { type?: string }[];
  const sends = nodes.filter((n) => n.type === 'SEND').length;

  const proposal = buildCampaignProposal({
    scenarioId: env.sessionId,
    goalStatement: env.goalStatement,
    goal: built.goal,
    graph: built.graph,
    tenantContext: { tenantId: env.tenant.tenantId, issuer: env.tenant.issuer },
  });
  const bp = compiled.blueprint;
  const campaign = proposal.usable && bp.campaignName ? { ...proposal.campaign, name: bp.campaignName, description: bp.description ?? proposal.campaign.description } : proposal.campaign;
  const bank = bankContext() as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let validationLines: string[] = [];
  try {
    const validation = validateCampaignGraph(
      built.graph,
      { fanOut: [] },
      { quietHours: bank.hardConstraints?.quietHours, availableChannels: bank.channels?.available },
      { campaign, provenance: proposal.provenance, blockers: proposal.blockers as string[] },
    );
    // A check that fails only because sends have no bank template id yet says
    // nothing new: the template line below already covers it.
    validationLines = validation.checks
      .filter((c) => c.status === 'fail')
      .filter((c) => !/^failed: (dcn\d+ \(Send\)[^;]*;? ?)+$/.test(String(c.detail ?? '')))
      .map((c) => `Check failed: ${c.detail ?? c.id}`);
  } catch (e) {
    validationLines = [`Validation could not run: ${e instanceof Error ? e.message : String(e)}`];
  }

  const notes = [
    ...sizedByApp.notes,
    ...compiled.problems,
    ...built.issues.map((i) => `${i.path}: ${i.problem}`),
    ...built.limitations.map((l) => `Cannot express ${l.attribute}: ${l.note}`),
    ...validationLines,
  ];

  if (nodes.length <= 1) {
    next = log(next, 'app', 'build_failed', 'The build produced no journey');
    return { state: next, ok: false, forModel: `Nothing was built. Problems: ${notes.join(' | ') || 'none reported'}. Fix the plan and build again.`, summary: 'Nothing built', result: notes };
  }
  const summary = `${compiled.bucketsIncluded.length} buckets, ${sends} messages, ${nodes.length} steps`;
  const knockOns = checkJourneys(next.campaign, env.links, env.smsFallback ?? true, true);
  const openEndings = endingGaps(next.campaign);
  const offers = offerProblems(next.campaign, next.context, env.tenant);
  // New or changed messages go to the bank's approval queue (Comm approvals); decisions on unchanged ones are kept.
  try {
    syncApprovals(env.sessionId, next.campaign, env.tenant);
  } catch {
    /* the queue is rebuilt from the campaign whenever it is read */
  }
  const cites = citationProblems(next.campaign, next.context, env.tenant, !!env.warehouseBank, env.managerSaid ?? [env.goalStatement], offers.cost);
  next = setFlag(next, 'campaignBuilt', true, 'app', summary);
  next = log(next, 'app', 'campaign_built', `Built: ${summary}${notes.length ? `, ${notes.length} note(s)` : ''}`);
  return {
    state: next,
    ok: true,
    doneTitle: 'Built the campaign',
    summary: `${summary}${notes.length ? ` · ${notes.length} note(s)` : ''}`,
    result: { buckets: compiled.bucketsIncluded, messages: sends, steps: nodes.length, notes, ...(knockOns.length ? { toFix: knockOns } : {}), ...(openEndings.length ? { endingsToDecide: openEndings } : {}), ...(offers.cost.mode !== 'none' ? { potentialSpend: costLine(offers.cost) } : {}), ...(offers.problems.length ? { offersToFix: offers.problems } : {}) },
    build: { graph: built.graph, campaign, notes },
    forModel: `Built on the canvas as one campaign: ${summary} (buckets: ${compiled.bucketsIncluded.join(', ')}).${notes.length ? ` Notes: ${notes.join(' | ')}` : ' No problems reported.'}${knockOns.length ? ` FIX BEFORE YOU FINISH — a change left these problems further down the tree: ${knockOns.join(' | ')} Fix each one (edit_journey / edit_bucket), build again, and list what you fixed under "Also changed because of this".` : ''}${openEndings.length ? ` ENDINGS NOT DECIDED YET: ${openEndings.join(' | ')} Decide these for the journeys you designed or changed in this conversation turn; for journeys you did not touch, do not change them unasked — mention in one line that their endings are not decided.` : ''}${offers.cost.messages.length ? ` FUNNEL (worked out by code from the bank's delivery rates and your estimates; who arrives at each message is what your estimate for it is about): ${funnelReport(offers.cost, Object.fromEntries([...next.campaign.buckets.map((b) => [b.id, b.name]), ['everyone_else', 'Everyone else']]))}.` : ''}${offers.cost.mode !== 'none' ? ` COST OF OFFERS (worked out by code; quote these figures, never your own): ${costLine(offers.cost)}.${offers.cost.notes.length ? ` ${offers.cost.notes.join(' ')}` : ''}` : ''}${offers.problems.length ? ` OFFERS AND ROUTES TO FIX BEFORE YOU FINISH: ${offers.problems.join(' | ')}` : ''}${cites.errors.length ? ` CITATIONS TO FIX BEFORE YOU FINISH: ${cites.errors.join(' | ')}` : ''}${cites.stats.uncited ? ` (${cites.stats.uncited} figure${cites.stats.uncited === 1 ? '' : 's'} from data ha${cites.stats.uncited === 1 ? 's' : 've'} no source yet, e.g. ${cites.warnings.slice(0, 2).join(' / ')}. Add [Q…] where they came from a query.)` : ''} Tell the manager plainly what was built, anything that needs their attention, and that they can ask you to change any bucket or any step.`,
  };
}

/** search_knowledge, the second async tool (the query is embedded). Each search shows in the turn's activity. */
export async function runSearchKnowledge(input: Record<string, unknown>, state: AgentState, env: ToolEnv): Promise<ToolOutcome> {
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (!query) return { state, ok: false, summary: 'No query', forModel: 'Give query: what you need to know, in a few words.' };
  const hits = await searchKnowledge(env.tenant.tenantId, query);
  return {
    state,
    ok: true,
    summary: hits.length ? `"${query}": ${hits.map((h) => h.title).join(' · ')}` : `"${query}": nothing found`,
    doneTitle: `Looked up the knowledge base: ${query}`,
    result: { query, hits },
    forModel: hits.length
      ? JSON.stringify({ query, results: hits.map((h) => ({ id: h.id, kind: h.kind, title: h.title, from: h.from, text: h.text })) })
      : `Nothing in the knowledge base matches "${query}". Try other words, or go on without it and say so if it matters.`,
  };
}

/** find_cohorts, async like search_knowledge (the query is embedded). */
export async function runFindCohorts(input: Record<string, unknown>, state: AgentState, env: ToolEnv): Promise<ToolOutcome> {
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (!query) return { state, ok: false, summary: 'No query', forModel: 'Give query: the group you are looking for, in a few words.' };
  const found = (await findCohorts(env.tenant.tenantId, query)).map(cohortBrief);
  return {
    state,
    ok: true,
    summary: found.length ? `"${query}": ${found.map((c) => c.name).join(' · ')}` : `"${query}": none fits`,
    doneTitle: `Looked up the cohorts: ${query}`,
    result: { query, cohorts: found },
    forModel: found.length ? JSON.stringify({ query, cohorts: found }) : `No approved cohort fits "${query}". Build the group from data instead.`,
  };
}
