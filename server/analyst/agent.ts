// The tab agent: one per page (Benefits / CVP, Offers, Flows, Campaigns), in the page's right-hand chat. It
// analyses the page's items on the bank's data and their results, shows charts, builds dashboards, and drafts new
// items through the agents that create them (always as drafts: a person approves).
//
// A Claude tool-use loop, streamed. Each turn starts from the chat's text history (not the previous turns' tool
// blocks), so a long chat stays cheap; every query, chart and draft is kept on the chat for the screen.
import { REFRESH_EVERY, cohortTrend, cohortsFor, isWritingSql, refreshOf, type Cohort } from '../cohorts';
import { budgetBrief, budgetDetail, budgetStatusOf, budgetsPage, inForce, spendOf, spendSlice, statusFor, type Budget } from '../budgets';
import { offerSetup } from '../../src/data/offerSetup';
import { eventsWithStats } from '../eventLibrary';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { streamClaude, type ApiMessage } from '../anthropic';
import { resolveTenant, moduleOn, type TenantConfig } from '../tenants';
import { warehouseAvailable, warehouseSchema, runWithResults } from '../warehouse';
import { ensureResults, resultsSchema, resultsWindow } from '../results/simulate';
import { incentivesFor, incentiveForAgent, kindOfIncentive } from '../incentives';
import { signalsFor } from '../signals';
import { logosFor } from '../logos';
import { listCampaigns, loadStores } from '../campaignFiles';
import { campaignDetails } from '../mcp/details';
import { campaignCost } from '../costModel';
import { analystPrompt } from './prompt';
import { ITEM_KIND, TAB_FOR_KIND, isOpsTab, itemsFor, type Tab } from './lenses';
import { getItem as getOpsItem, readLog, makeChange, recentChanges, restoreVersion, undoChange, usedBy as opsUsedBy, versionsOf, type Change } from './changes';
import { checkLinks, compareToPlan, estimateChange, knowledgeByTopic, sizeEligibility, suggestConvert, suggestFor } from './extras';
import { signalsForAgent } from '../signals';
import { forAgent as linkForAgent, listLinks } from '../links';
import { productForAgent } from '../products';
import { knowledgeFor, seedEntry } from '../knowledgeOverrides';
import { loadSubmission, copyCampaign } from '../campaignFiles';
import { createDashboard, editDashboard, listDashboards, parseChart, runTabChart, withSummary, type TabChart } from '../dashboards';
import type { ChartResult } from '../analytics';

const here = dirname(fileURLToPath(import.meta.url));
const chatsDir = () => process.env.ANALYST_CHATS_DIR || resolve(here, '../../data/analyst-chats');

const MAX_ROUNDS = 14;
const MAX_QUERIES = 12;
const MAX_MS = 180_000;
const ROWS_BACK = 60;

export interface QueryRecord {
  id: string;
  purpose: string;
  sql: string;
  columns?: string[];
  rows?: Record<string, unknown>[];
  truncated?: boolean;
  error?: string;
}
export interface DraftRecord {
  kind: 'benefit' | 'offer' | 'flow' | 'campaign';
  id: string;
  name: string;
  /** saved: a draft benefit/offer exists · building: a flow/campaign is being designed · failed */
  state: 'saved' | 'building' | 'failed';
  note?: string;
  /** A draft that replaces this live benefit or offer once approved. */
  replaces?: string;
  /** A changed copy of this (locked) flow or campaign. */
  copyOf?: string;
}
/** A change made live on an Ops tab, as the chat shows it (with Undo). */
export interface ChangeCard {
  id: string;
  tab: string;
  itemId: string;
  itemName: string;
  summary: string;
  before: unknown;
  after: unknown;
  usedBy?: string[];
}
export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  at: string;
  queries?: QueryRecord[];
  charts?: { chart: TabChart; result: ChartResult }[];
  drafts?: DraftRecord[];
  dashboards?: { id: string; title: string; action: 'created' | 'updated' }[];
  changes?: ChangeCard[];
  failed?: boolean;
}
export interface AnalystChat {
  id: string;
  tenantId: string;
  tab: Tab;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}
export type AnalystEvent =
  | { type: 'chat'; id: string }
  | { type: 'text'; text: string }
  /** A tool is running. The screen drops any text streamed before it: only the last round's text is the answer. */
  | { type: 'step'; label: string }
  | { type: 'query'; query: QueryRecord }
  | { type: 'chart'; chart: TabChart; result: ChartResult }
  | { type: 'draft'; draft: DraftRecord }
  | { type: 'dashboard'; id: string; title: string; action: 'created' | 'updated' }
  | { type: 'change'; change: ChangeCard };

// ---------- chat store ----------
const chatFile = (tenantId: string, tab: Tab, id: string) => join(chatsDir(), tenantId.replace(/[^\w-]/g, ''), tab, `${id.replace(/[^\w-]/g, '')}.json`);
export function loadAnalystChat(tenantId: string, tab: Tab, id: string): AnalystChat | null {
  const f = chatFile(tenantId, tab, id);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8')) as AnalystChat;
  } catch {
    return null;
  }
}
function saveAnalystChat(c: AnalystChat): void {
  const f = chatFile(c.tenantId, c.tab, c.id);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(c));
  renameSync(`${f}.tmp`, f);
}
/** Deletes one chat (the person asked, from the chat list). Refused while it is still answering. */
export function deleteAnalystChat(tenantId: string, tab: Tab, id: string): boolean {
  if (running.has(id)) throw new Error('The agent is still answering in this chat. Try again when it has finished.');
  const f = chatFile(tenantId, tab, id);
  if (!existsSync(f)) return false;
  rmSync(f);
  return true;
}
export function listAnalystChats(tenantId: string, tab: Tab): { id: string; title: string; updatedAt: string }[] {
  const dir = join(chatsDir(), tenantId.replace(/[^\w-]/g, ''), tab);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .map((n) => {
      try {
        const c = JSON.parse(readFileSync(join(dir, n), 'utf8')) as AnalystChat;
        return { id: c.id, title: c.title, updatedAt: c.updatedAt };
      } catch {
        return null;
      }
    })
    .filter((c): c is { id: string; title: string; updatedAt: string } => !!c)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// ---------- tools ----------
export const ANALYST_TOOLS = [
  { name: 'list_items', description: "This page's items (benefits, offers, flows or campaigns): id, name, status, cards, dates, a one-line summary. Newest first.", input_schema: { type: 'object', properties: {} } },
  {
    name: 'get_item',
    description: 'One item in full: its setup (for a benefit or offer: what the customer gets, trigger, cost, caps, dates, cards, who uses it; for a flow or campaign: goal, buckets with who they are and their journeys, dates, and the estimated funnel and cost). Any item id from any page.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  { name: 'get_table_schema', description: "Every table you can query: the bank's data and the results tables, with columns, example values and row counts.", input_schema: { type: 'object', properties: {} } },
  {
    name: 'run_sql_query',
    description: 'Run ONE read-only SQLite SELECT (or WITH … SELECT) on the bank data and results. Returns up to 200 rows (you see the first 60).',
    input_schema: { type: 'object', properties: { purpose: { type: 'string', description: 'What you want to learn, in a few words.' }, sql: { type: 'string' } }, required: ['purpose', 'sql'] },
  },
  {
    name: 'show_chart',
    description: 'Show a chart in the chat. type line needs columns week, value (≤26 rows); bar: label, value (≤20); funnel: step, count (≤10, in order); number: value (1 row). To compare groups (messaged vs control, one bucket vs another), put them in ONE chart: a line returns week plus one column per group named in plain words (e.g. messaged, control), a bar returns label plus one column per group; up to 3 value columns, drawn with a legend. Never split a comparison into separate charts. yLabel: what the value axis measures, in a few words ("First-spend conversion (%)"). question: what it shows, in a line.',
    input_schema: {
      type: 'object',
      properties: { title: { type: 'string' }, question: { type: 'string', description: 'The question it answers, in a line.' }, type: { type: 'string', enum: ['line', 'bar', 'funnel', 'number'] }, unit: { type: 'string', enum: ['%', 'count', '₹'] }, yLabel: { type: 'string', description: 'What the value axis measures, in a few words.' }, sql: { type: 'string' } },
      required: ['title', 'type', 'sql'],
    },
  },
  { name: 'list_dashboards', description: "This page's dashboards: id, title, and their charts' titles.", input_schema: { type: 'object', properties: {} } },
  {
    name: 'create_dashboard',
    description: 'Save a dashboard on this page: a title, a one-line description, and 1-8 charts (each like show_chart, with an id). Every chart is run first; if one fails, nothing is saved and you get the reason.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        charts: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, question: { type: 'string' }, type: { type: 'string', enum: ['line', 'bar', 'funnel', 'number'] }, unit: { type: 'string', enum: ['%', 'count', '₹'] }, yLabel: { type: 'string' }, sql: { type: 'string' } }, required: ['title', 'type', 'sql'] } },
      },
      required: ['title', 'charts'],
    },
  },
  {
    name: 'add_to_dashboard',
    description: 'Add one chart to a dashboard on this page (run first; a failing chart is refused), or remove one by its id.',
    input_schema: {
      type: 'object',
      properties: {
        dashboardId: { type: 'string' },
        chart: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, question: { type: 'string' }, type: { type: 'string', enum: ['line', 'bar', 'funnel', 'number'] }, unit: { type: 'string', enum: ['%', 'count', '₹'] }, yLabel: { type: 'string' }, sql: { type: 'string' } } },
        removeChartId: { type: 'string' },
      },
      required: ['dashboardId'],
    },
  },
  {
    name: 'draft_item',
    description:
      'Create a new benefit, offer, flow or campaign as a DRAFT, through the agent that creates them. Benefits and offers come back saved as drafts; flows and campaigns start designing in the background and come back with a link. Nothing goes live: a person reviews and approves it on its page.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['benefit', 'offer', 'flow', 'campaign'] },
        name: { type: 'string', description: 'A short name for it, as the card team would call it (e.g. "ACE Welcome & First Spend").' },
        brief: { type: 'string', description: 'Everything it needs: which cards and customers, what they get or what happens, when, limits, and the numbers from your analysis that motivate it.' },
      },
      required: ['kind', 'name', 'brief'],
    },
  },
  {
    name: 'draft_change',
    description: "Change a live benefit or offer on this tab (id from list_items), as a DRAFT that replaces it once a person approves it; the live one keeps running until then. Say the change plainly (\"raise dining to 10X\", \"cap it at ₹2,000 a month\").",
    input_schema: { type: 'object', properties: { id: { type: 'string' }, change: { type: 'string' } }, required: ['id', 'change'] },
  },
  {
    name: 'request_change',
    description: "Ask the designer to change a flow or campaign on this tab (id from list_items). A draft is changed in its own chat. A live one is locked, so a changed copy is designed as a new draft: the person submits it and stops the old one. Takes a few minutes, in the background.",
    input_schema: { type: 'object', properties: { id: { type: 'string' }, change: { type: 'string' } }, required: ['id', 'change'] },
  },
  {
    name: 'estimate_change',
    description: 'What a benefit costs a month, by card, on the last 12 weeks of real spend: now, and with a change (rate %, monthly cap per customer in ₹, spend category, card logo ids). Only for share-of-spend benefits.',
    input_schema: { type: 'object', properties: { benefitId: { type: 'string' }, ratePct: { type: 'number' }, cap: { type: 'number' }, category: { type: 'string', description: 'grocery, online_shopping, fuel, dining, electronics, travel, utilities, others; empty for all spend' }, cards: { type: 'array', items: { type: 'string' } } }, required: ['benefitId'] },
  },
  {
    name: 'suggest_for',
    description: "Which live offer suits a group of customers: for a SELECT returning customer_id (the group), each offer with how many of the group qualify, its most cost per customer, and its past take-up.",
    input_schema: { type: 'object', properties: { segmentSql: { type: 'string' } }, required: ['segmentSql'] },
  },
  {
    name: 'compare_to_plan',
    description: "A live flow or campaign's plan (the designer's estimates) against what happened: delivery and open rate per message, conversion per bucket.",
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  { name: 'suggest_convert', description: 'Campaigns that have run, with uplift against their control group and whether it is clearly ahead (worth turning into a flow).', input_schema: { type: 'object', properties: {} } },
  { name: 'get_signals', description: "The bank's signals: the facts about a customer an offering's eligibility is written in (key, label, operators, example values).", input_schema: { type: 'object', properties: {} } },
  { name: 'list_links', description: "The bank's live links (ref, label, purpose), to choose an offering's page.", input_schema: { type: 'object', properties: {} } },
  { name: 'size_cohort', description: "A cohort's size now, its query (with '{{ASOF}}' for the data's last day), and any part of its description the data can't check. Give its id.", input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'cohort_trend', description: "A cohort's size on each of the last 91 days (its query run as of each day). Give its id.", input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  {
    name: 'get_budget',
    description: "One budget in full: its terms (and the approved version in force, if a newer one waits), how it stands (spent, disbursed, left, % used, projected by its end, the day it runs out at the current rate, alerts crossed), its spend day by day (cumulative, against the straight line to its amount), the offers and benefits that used it, the journeys and campaigns that gave those offers, and the other budgets in force. Give its id.",
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'budget_spend',
    description: "What rewards cost for any slice: within the bank, a portfolio (credit_card or casa) or a program (a product id), optionally one offer, benefit, journey or campaign (item: its id), over dates, grouped by day, week, month, product, portfolio or item. Spent is net of clawbacks; disbursed is what was posted.",
    input_schema: {
      type: 'object',
      properties: {
        level: { type: 'string', enum: ['bank', 'portfolio', 'program'] },
        ref: { type: 'string', description: 'portfolio: credit_card or casa · program: the product id' },
        item: { type: 'string', description: 'An offer or benefit id, or a journey or campaign id (what it gave)' },
        from: { type: 'string', description: 'YYYY-MM-DD' },
        to: { type: 'string', description: 'YYYY-MM-DD (default: the data\'s last day)' },
        by: { type: 'string', enum: ['day', 'week', 'month', 'product', 'portfolio', 'item', 'none'] },
      },
    },
  },
  {
    name: 'budget_headroom',
    description: "What is left under every budget in force that an offer, benefit, journey or campaign (item: its id) or a product (product: its id) falls under, its own cap included, and which is tightest. Status spent means new issuing has stopped under it.",
    input_schema: { type: 'object', properties: { item: { type: 'string' }, product: { type: 'string' } } },
  },
  {
    name: 'size_eligibility',
    description: 'How many of the bank\'s customers an offering\'s eligibility picks: its English turned into SQL on the bank\'s data when it was saved (with the query, and any part the data can\'t check). Give the offering id.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'make_change',
    description:
      "Change an item on this tab, LIVE at once (kept in its history, so it can be undone). The tab's own checks run first; a failing change saves nothing and says why.\n- Accounts & cards: action create needs id (the reference, lower_case_with_underscores, e.g. yes_sa_family) and fields {name, line (credit_card|savings|debit_card), tier, network, key_benefits: [words], launch_date; a credit card also joining_fee, annual_fee (₹), fee_waiver, rewards_rule; a savings account min_balance (₹ a month, average), interest_rate (% a year), debit_card (a debit card's reference); a debit card account (a savings account's reference)}. edit: id and only the fields that change (the type can't change). Only create and edit here: retiring and removing a product are for an admin, by hand on the page.\n- Offerings: action create needs id (lower_case_with_underscores) and fields {product_name, product_type (card|loan|fd|rd|sweep|account|insurance|other), description, target_audience_description, eligibility_text (who is eligible, in plain English: who it includes and who it leaves out; the app turns it into a check on the bank's data after the save), link (a ref from list_links)}. edit: id + only the fields that change. retire, delete: id only (delete is refused while anything uses it).\n- Cohorts: create needs fields {name, description} (who is in it, in a sentence; optional sql to give the query yourself; optional refreshEvery: 5m, 1d (default), 1w or 1m). edit: id + only what changes (back to a draft; the approved version stays in use), except refreshEvery alone, which changes at once with no new approval. submit: id (sends it for approval). retire / unretire: id. Never approve: a person does that on the page.\n- Links: create needs id (the ref) and fields {label, purpose, url (https://…), shortUrl (optional, https://…), channels: [SMS|WHATSAPP|EMAIL|PUSH|IN_APP]}. edit / retire / delete as above.\n- Knowledge Base: add-entry with fields {kind, label, value, category}: kind is note (free knowledge; category = its topic), definition (a term and its exact meaning), playbook (how the bank wants something done: when it applies, then the steps) or about (the bank itself); edit-entry with id and fields {value}; remove-entry or revert-entry (back to as shipped) with id; switch-off (kept on the page, not sent to the designer) or switch-on with id. Channel, timing and approach settings are on Communication settings, not here.",
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['create', 'edit', 'submit', 'retire', 'unretire', 'delete', 'add-entry', 'edit-entry', 'remove-entry', 'revert-entry', 'switch-off', 'switch-on'] }, id: { type: 'string' }, fields: { type: 'object' } }, required: ['action'] },
  },
  { name: 'undo_change', description: 'Undo a change on this tab (its id from list_changes, or "last"). Refused if the item changed again since.', input_schema: { type: 'object', properties: { changeId: { type: 'string' } }, required: ['changeId'] } },
  { name: 'list_changes', description: "Recent changes on this tab, or one item's history (its versions), newest first: who, when, what changed.", input_schema: { type: 'object', properties: { id: { type: 'string', description: "An item's id, for its version history." } } } },
  { name: 'restore_version', description: "Put version n of an item back (from list_changes with its id), as a new version.", input_schema: { type: 'object', properties: { id: { type: 'string' }, n: { type: 'number' } }, required: ['id', 'n'] } },
  { name: 'check_links', description: 'Links that would block a send (used on SMS without a short link, retired but used, wrong channel), and links with no short link.', input_schema: { type: 'object', properties: {} } },
  { name: 'find_conflicts', description: 'Every Knowledge Base entry grouped by topic, to find entries that contradict each other.', input_schema: { type: 'object', properties: {} } },
  { name: 'read_document', description: "One of the team's documents in the Knowledge Base (id from get_item or list_items), its text.", input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
];

/**
 * Each tab's tools (Nimit, 2026-12-02: scope each agent; each creates only its own tab's items; no dashboards on the
 * Ops tabs). The loop offers only these, and runTool refuses any other.
 */
const DATA = ['get_table_schema', 'run_sql_query', 'show_chart'];
const DASH = ['list_dashboards', 'create_dashboard', 'add_to_dashboard'];
const OPS = ['make_change', 'undo_change', 'list_changes', 'restore_version'];
export const TOOLSETS: Record<Tab, string[]> = {
  benefits: ['list_items', 'get_item', ...DATA, ...DASH, 'draft_item', 'draft_change', 'estimate_change'],
  offers: ['list_items', 'get_item', ...DATA, ...DASH, 'draft_item', 'draft_change', 'suggest_for'],
  flows: ['list_items', 'get_item', ...DATA, ...DASH, 'draft_item', 'request_change', 'compare_to_plan'],
  campaigns: ['list_items', 'get_item', ...DATA, ...DASH, 'draft_item', 'request_change', 'compare_to_plan', 'suggest_convert'],
  offerings: ['list_items', 'get_item', ...DATA, 'get_signals', 'list_links', 'size_eligibility', ...OPS],
  catalogue: ['list_items', 'get_item', ...DATA, ...OPS],
  events: ['list_items', 'get_item', ...DATA, ...OPS],
  cohorts: ['list_items', 'get_item', ...DATA, 'size_cohort', 'cohort_trend', ...OPS],
  budgets: ['list_items', 'get_item', ...DATA, 'get_budget', 'budget_spend', 'budget_headroom', ...OPS],
  links: ['list_items', 'get_item', 'check_links', 'run_sql_query', 'get_table_schema', ...OPS],
  knowledge: ['list_items', 'get_item', 'read_document', 'find_conflicts', ...OPS],
};
/**
 * The draft tool, written for each page (Nimit, 2026-12-02): it names only that page's kind of item, so an agent
 * never sets out to draft something another page makes. runTool still refuses any other kind, as a backstop.
 */
const DRAFT_FOR: Record<'benefit' | 'offer' | 'flow' | 'campaign', string> = {
  benefit: 'Create a new benefit (a standing feature of a card, savings account or debit card, for every holder) as a DRAFT, through the offer agent. It comes back saved as a draft; a person reviews and approves it on the Benefits / CVP page.',
  offer: 'Create a new offer (a targeted or time-bound reward) as a DRAFT, through the offer agent. It comes back saved as a draft; a person reviews and approves it on the Offers page.',
  flow: 'Create a new always-on journey as a DRAFT, through the designer. It starts designing in the background and comes back with a link; a person reviews it and submits it for approval on the Journeys page.',
  campaign: 'Create a new one-time campaign as a DRAFT, through the designer. It starts designing in the background and comes back with a link; a person reviews it and submits it for approval on the Campaigns page.',
};
function draftToolFor(tab: Tab, t: (typeof ANALYST_TOOLS)[number]) {
  const kind = ITEM_KIND[tab]!;
  // In the person's words: an always-on item (kind 'flow') is a journey.
  const word = (k: string) => (k === 'flow' ? 'journey' : k);
  const others = (Object.keys(TAB_FOR_KIND) as (keyof typeof TAB_FOR_KIND)[]).filter((k) => k !== kind).map((k) => `a ${word(k)}, ask on the ${TAB_FOR_KIND[k]} page`);
  const { kind: _drop, ...properties } = (t.input_schema as { properties: Record<string, unknown> }).properties;
  return {
    ...t,
    description: `${DRAFT_FOR[kind]} Nothing goes live without that. This page makes ${word(kind)}s only: if the person wants something else, don't call this; tell them where to ask (${others.join('; ')}).`,
    input_schema: { type: 'object', properties, required: ['name', 'brief'] },
  };
}
export const toolsFor = (tab: Tab) => ANALYST_TOOLS.filter((t) => TOOLSETS[tab].includes(t.name)).map((t) => (t.name === 'draft_item' ? draftToolFor(tab, t) : t));

/**
 * The tools of one benefit's or one offer's agent (Nimit, 2026-12-04: "the benefit agent is focused on the open
 * benefit, in content and tools"). No list of everything and no new items: it reads, analyses and changes this one.
 * Benefits and offers keep separate sets, so each can grow its own.
 */
export const ITEM_TOOLSETS: Record<'benefits' | 'offers', string[]> = {
  benefits: ['get_item', ...DATA, ...DASH, 'draft_change', 'estimate_change'],
  offers: ['get_item', ...DATA, ...DASH, 'draft_change', 'suggest_for'],
};
const ITEM_TOOL_TEXT: Record<string, string> = {
  get_item: 'This item in full, as it is now (its id is filled in for you). Another benefit or offer by id only when the person asks to compare.',
  draft_change: 'Change this item, as a DRAFT that replaces it once a person approves it; the live one keeps running until then. Say the change plainly ("cap it at ₹2,000 a month"). The id is filled in for you.',
  estimate_change: 'What this benefit costs a month, by card, on the last 12 weeks of real spend: now, and with a change (rate %, monthly cap per customer in ₹, spend category, card logo ids). Only for share-of-spend benefits. The id is filled in for you.',
};
export const itemToolsFor = (tab: 'benefits' | 'offers') =>
  ANALYST_TOOLS.filter((t) => ITEM_TOOLSETS[tab].includes(t.name)).map((t) => {
    const description = ITEM_TOOL_TEXT[t.name];
    if (!description) return t;
    // The id is this item's, so it is not asked for.
    const props = { ...(t.input_schema.properties as Record<string, unknown>) };
    delete props.id;
    delete props.benefitId;
    const required = ((t.input_schema as { required?: string[] }).required ?? []).filter((r) => r !== 'id' && r !== 'benefitId');
    return { ...t, description, input_schema: { ...t.input_schema, properties: props, required } };
  });

const STEP_LABEL: Record<string, string> = {
  list_items: 'Looking at the items',
  get_item: 'Reading the details',
  get_table_schema: 'Checking what data there is',
  run_sql_query: 'Looking at the data',
  show_chart: 'Drawing a chart',
  list_dashboards: 'Looking at dashboards',
  create_dashboard: 'Building the dashboard',
  add_to_dashboard: 'Updating the dashboard',
  draft_item: 'Drafting it',
  draft_change: 'Drafting the change',
  request_change: 'Asking the designer',
  estimate_change: 'Working out the cost',
  suggest_for: 'Matching offers to the group',
  compare_to_plan: 'Comparing plan and results',
  suggest_convert: 'Checking which campaigns worked',
  get_signals: 'Reading the signals',
  list_links: 'Reading the links',
  size_eligibility: 'Sizing who qualifies',
  make_change: 'Making the change',
  undo_change: 'Undoing it',
  list_changes: 'Reading the history',
  restore_version: 'Restoring that version',
  check_links: 'Checking the links',
  find_conflicts: 'Reading the knowledge',
  read_document: 'Reading the document',
};

interface TurnEnv {
  tenant: TenantConfig;
  tab: Tab;
  bank: string;
  resultsFile: string | null;
  queries: QueryRecord[];
  qn: () => string;
  by: string;
  /** Failed changes this turn: after three, the agent stops retrying and says what failed. */
  fails?: number;
  /** The one benefit or offer this agent is for, when asked from its own page (2026-12-04). */
  focus?: { id: string; label: string };
}

/** Who-uses-it for an offer or benefit: the flows and campaigns whose messages attach it. */
function usedBy(tenantId: string, offerId: string): { id: string; name: string; kind: string; state: string }[] {
  const out: { id: string; name: string; kind: string; state: string }[] = [];
  for (const c of listCampaigns(tenantId)) {
    const json = JSON.stringify(loadStores(c.sessionId).campaign ?? {});
    if (json.includes(`"incentive":"${offerId}"`)) out.push({ id: c.sessionId, name: c.name, kind: c.kind, state: c.state });
  }
  return out;
}

function getItem(env: TurnEnv, id: string): unknown {
  const inc = incentivesFor(env.tenant).find((i) => i.id === id);
  if (inc) {
    return { page: kindOfIncentive(inc) === 'cvp' ? 'Benefits / CVP' : 'Offers', status: inc.status, cards: inc.scope ?? 'all cards', ...incentiveForAgent(inc, signalsFor(env.tenant)), usedBy: usedBy(env.tenant.tenantId, id) };
  }
  const f = listCampaigns(env.tenant.tenantId).find((c) => c.sessionId === id);
  if (f) {
    const { campaign, context } = loadStores(id);
    if (!campaign) return { error: 'That item has no design yet.' };
    let cost = null;
    try {
      cost = campaignCost(campaign, context, env.tenant);
    } catch {
      /* estimates are optional */
    }
    const d = campaignDetails(id, campaign, context, { cost }) as Record<string, unknown>;
    return { page: f.kind === 'flow' ? 'Flows' : 'Campaigns', status: f.state, cards: f.scope ?? 'not set', ...d };
  }
  return { error: `No item "${id}". Use list_items for this page's ids.` };
}

/**
 * One benefit's or one offer's agent (Nimit, 2026-12-04): what it is for, and the item itself, loaded before the first
 * question so every answer starts from it. A benefit and an offer are different jobs, so each has its own brief.
 */
const BENEFIT_ROLE = `You are the agent for ONE standing benefit on the bank's cards or accounts, named below. You are not the agent for the Benefits page.
A benefit is part of the product's value proposition (CVP): every holder of the cards or accounts it is on gets it, for as long as they hold them. No journey or campaign gives it out, and nobody opts in.
What matters for a benefit: what it costs the bank in total, per holder and per card; how many holders actually use it and how many never do; whether users spend more or stay longer than non-users; whether it is within its budget; and how its terms (rate, cap, categories, cards) could change to cost less or be used more.
Answer about this benefit. Compare with other benefits only when asked. Changes go through draft_change, and a person approves them. You don't create new benefits; for a new one the person goes back to the Benefits / CVP page.`;
const OFFER_ROLE = `You are the agent for ONE offer, named below. You are not the agent for the Offers page.
An offer is time-bound and targeted: a customer is given it (by a journey or a campaign, by opting in, or on its dates if eligible), then earns the reward by doing something within its window.
What matters for an offer: how many were given it and how many earned it (the conversion), the cost per earner and in total, which journeys and campaigns give it and which work best, the spend it drove compared with before, whether it is within its own cap and the budgets above it, and how its terms could change.
Answer about this offer. Compare with other offers only when asked. Changes go through draft_change, and a person approves them. You don't create new offers; for a new one the person goes back to the Offers page.`;

function itemBrief(env: TurnEnv): string {
  const f = env.focus!;
  const inc = incentivesFor(env.tenant).find((i) => i.id === f.id);
  if (!inc) return `The item: "${f.label}" (id ${f.id}). It could not be found; say so if asked about it.`;
  const benefit = kindOfIncentive(inc) === 'cvp';
  const logos = logosFor(env.tenant);
  const sc = inc.scope as { logos?: string[] } | undefined;
  const cards = sc?.logos?.length ? sc.logos.map((l) => logos.find((x) => x.logo_id === l)?.name ?? l) : ['All'];
  const lines: string[] = [];
  try {
    const setup = offerSetup(inc, { bankName: env.tenant.displayName, cards, costText: '' });
    for (const st of setup.steps.filter((x) => x.key === 'basics' || x.key === 'setup'))
      for (const g of st.groups)
        for (const r of g.rows) {
          const v = r.value;
          const text = v.kind === 'text' ? v.text : v.kind === 'chips' ? v.chips.join(', ') : v.kind === 'rule' ? `${v.subject} ${v.verb} ${v.chips.join(', ')}${v.tag ? ` (${v.tag})` : ''}` : v.kind === 'slabs' ? v.rows.map((x) => `${x.range}: ${x.reward}`).join('; ') : '';
          if (text) lines.push(`- ${g.title ? `${g.title} · ` : ''}${r.label}: ${text}`);
        }
  } catch {
    /* the summary below still holds */
  }
  const rows = (spendOf(env.tenant.tenantId)?.rows ?? []).filter((r) => r.item === inc.id);
  const net = Math.round(rows.reduce((n, r) => n + r.net, 0));
  const byCard = new Map<string, number>();
  for (const r of rows) byCard.set(r.product, (byCard.get(r.product) ?? 0) + r.net);
  const used = usedBy(env.tenant.tenantId, inc.id);
  const budget = budgetBrief(budgetStatusOf(env.tenant.tenantId, inc.id));
  const table = benefit ? 'benefit_payouts and benefit_earnings (column benefit_id)' : 'offer_events and offer_payouts (column offer_id; via_item_id is the journey or campaign that gave it)';
  return [
    benefit ? BENEFIT_ROLE : OFFER_ROLE,
    `# This ${benefit ? 'benefit' : 'offer'}: ${inc.label} (id ${inc.id})`,
    `Status: ${inc.status}. Cards or accounts: ${cards.join(', ')}. Dates: ${inc.validFrom} to ${inc.validTo}.`,
    `What the customer reads: ${inc.offerLine}`,
    `What they get: ${inc.mechanic}`,
    `Most it can cost one customer: ₹${Math.round(inc.maxCostPerCustomer).toLocaleString('en-IN')}. Its own budget cap: ${Number(inc.budgetCap) > 0 ? `₹${Number(inc.budgetCap).toLocaleString('en-IN')}` : 'none'}.`,
    lines.length ? `Its setup, as the Setup page shows it:\n${lines.join('\n')}` : '',
    `Earned so far, net of clawbacks: ₹${net.toLocaleString('en-IN')}${byCard.size ? ` (${[...byCard].map(([k, v]) => `${k} ₹${Math.round(v).toLocaleString('en-IN')}`).join(', ')})` : ''}.`,
    budget ? `Budgets over it: ${JSON.stringify(budget)}` : 'No budget covers it.',
    benefit ? '' : `Given by: ${used.length ? used.map((u) => `${u.name} (${u.kind === 'flow' ? 'journey' : 'campaign'}, ${u.state}, id ${u.id})`).join('; ') : 'no journey or campaign yet'}.`,
    `In the results tables its rows are in ${table} = '${inc.id}'.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Who made a change, as its history shows it. */
/**
 * The Accounts & cards agent only adds and edits products (Nimit, 2026-12-02). Retiring, putting back in use and
 * removing are for an admin, by hand on the page; the agent refuses them however they would happen (a change, an
 * undo of its own add, or restoring a version).
 */
const CATALOGUE_ADMIN = 'Retiring or removing a product is done by an admin, by hand on the Accounts & cards page (each product\'s ⋯ menu), not by the agent. Tell the person to do it there.';
const agentName = (tab: Tab) => `${{ offerings: 'Cross-sell catalogue', links: 'Links', knowledge: 'Knowledge Base', catalogue: 'Accounts & cards', events: 'Events', cohorts: 'Cohorts', budgets: 'Budgets' }[tab as 'offerings'] ?? tab} agent`;
const card = (c: Change, used?: string[]): ChangeCard => ({ id: c.id, tab: c.tab, itemId: c.itemId, itemName: c.itemName, summary: c.summary, before: c.before, after: c.after, ...(used?.length ? { usedBy: used } : {}) });

async function* runTool(env: TurnEnv, name: string, input: Record<string, unknown>): AsyncGenerator<AnalystEvent, string> {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  if (env.focus && (env.tab === 'benefits' || env.tab === 'offers')) {
    if (!ITEM_TOOLSETS[env.tab].includes(name)) return `The tool ${name} isn't available to this ${env.tab === 'benefits' ? 'benefit' : 'offer'}'s agent.`;
    // This item's agent changes and estimates this item only; it reads another only when given its id.
    if (name === 'draft_change') input = { ...input, id: env.focus.id };
    if (name === 'estimate_change') input = { ...input, benefitId: env.focus.id };
    if (name === 'get_item' && !s(input.id)) input = { ...input, id: env.focus.id };
  } else if (!TOOLSETS[env.tab].includes(name)) return `The tool ${name} isn't available on this tab.`;
  const ops = isOpsTab(env.tab) ? env.tab : null;
  switch (name) {
    case 'list_items':
      return JSON.stringify(itemsFor(env.tab, env.tenant));
    case 'get_item':
      return JSON.stringify(ops ? getOpsDetail(env, ops, s(input.id)) : getItem(env, s(input.id))).slice(0, 30_000);
    case 'get_table_schema': {
      const w = warehouseSchema(env.bank);
      const bank = w.tables.map((t) => `- ${t.table} (${t.rows} rows): ${t.columns.map((c) => `${c.name}${c.examples ? ` [${c.examples.join('|')}]` : ''}`).join(', ')}`);
      const res = env.resultsFile ? resultsSchema(env.resultsFile).map((t) => `- ${t.table} (${t.rows} rows): ${t.columns.join(', ')}. ${t.about}`) : ['(no results yet)'];
      return `# The bank's data (runs to ${w.dataAsOf})\n${bank.join('\n')}\n\n# Results\n${res.join('\n')}`;
    }
    case 'run_sql_query': {
      if (env.queries.length >= MAX_QUERIES) return 'Query limit reached for this answer. Answer with what you have.';
      const q: QueryRecord = { id: env.qn(), purpose: s(input.purpose), sql: s(input.sql) };
      try {
        const r = runWithResults(env.bank, q.sql, env.resultsFile);
        q.columns = r.columns;
        q.rows = r.rows;
        q.truncated = r.truncated;
      } catch (e) {
        q.error = (e as Error).message.split('\n')[0];
      }
      env.queries.push(q);
      yield { type: 'query', query: { ...q, rows: q.rows?.slice(0, 20) } };
      return q.error ? `Query failed: ${q.error}` : JSON.stringify({ columns: q.columns, rows: q.rows!.slice(0, ROWS_BACK), totalRows: q.rows!.length, truncated: q.truncated });
    }
    case 'show_chart': {
      const c = parseChart(input, `ch-${randomBytes(3).toString('hex')}`);
      if (typeof c === 'string') return `Not shown: ${c}.`;
      const result = runTabChart(env.tenant.tenantId, c);
      if (result.error) return `Not shown: ${result.error} Fix the query and try again.`;
      yield { type: 'chart', chart: c, result };
      return `Shown: "${c.title}" (${result.rows.length} rows): ${JSON.stringify(result.rows.slice(0, 20))}`;
    }
    case 'list_dashboards':
      return JSON.stringify(listDashboards(env.tenant.tenantId, env.tab).map((d) => ({ id: d.id, title: d.title, charts: d.charts.map((c) => ({ id: c.id, title: c.title })) })));
    case 'create_dashboard': {
      const r = createDashboard(env.tenant.tenantId, env.tab, input, env.by);
      if (!r.ok) return `Not saved: ${r.error}`;
      await withSummary(env.tenant.tenantId, r.dashboard);
      yield { type: 'dashboard', id: r.dashboard.id, title: r.dashboard.title, action: 'created' };
      return `Saved dashboard "${r.dashboard.title}" (${r.dashboard.id}) with ${r.dashboard.charts.length} charts. It now shows under Dashboards on this page.`;
    }
    case 'add_to_dashboard': {
      const r = editDashboard(env.tenant.tenantId, env.tab, s(input.dashboardId), { add: input.chart, removeChartId: s(input.removeChartId) || undefined });
      if (!r.ok) return `Not changed: ${r.error}`;
      await withSummary(env.tenant.tenantId, r.dashboard);
      yield { type: 'dashboard', id: r.dashboard.id, title: r.dashboard.title, action: 'updated' };
      return `Updated "${r.dashboard.title}": ${r.dashboard.charts.length} charts.`;
    }
    case 'draft_item': {
      const own = ITEM_KIND[env.tab]!;
      const asked = s(input.kind) as DraftRecord['kind'];
      if (asked && asked !== own) return `Not drafted: this tab's agent only creates ${own}s. Tell the person to ask the ${TAB_FOR_KIND[asked] ?? 'right'} tab's agent for a ${asked}.`;
      const kind = own;
      const d = await draftItem(env, kind, s(input.brief), s(input.name));
      yield { type: 'draft', draft: d };
      if (d.state === 'failed') return `Not drafted: ${d.note}`;
      return d.state === 'saved'
        ? `Saved as a draft: "${d.name}" (${d.id}). It is not live: the person reviews and approves it on the ${kind === 'benefit' ? 'Benefits / CVP' : 'Offers'} page.`
        : `Started designing "${d.name}" as a draft ${kind} (${d.id}). The designer decides its buckets and messages, and it takes a few minutes: don't describe its design, only what you asked for. The person opens it from the card in this chat. It is not live until they submit it and it is approved.`;
    }
    case 'draft_change': {
      const own = ITEM_KIND[env.tab] as 'benefit' | 'offer';
      const inc = incentivesFor(env.tenant).find((i) => i.id === s(input.id));
      if (!inc || (kindOfIncentive(inc) === 'cvp' ? 'benefit' : 'offer') !== own) return `No ${own} "${s(input.id)}" on this tab. Use list_items.`;
      if (inc.status === 'draft') return `"${inc.label}" is still a draft: change it by opening it on this tab and continuing its chat.`;
      const d = await draftItem(env, own, `Change the live ${own} "${inc.label}" (id ${inc.id}): ${s(input.change)}`, inc.label, inc.id);
      yield { type: 'draft', draft: d };
      if (d.state === 'failed') return `Not drafted: ${d.note}`;
      return `Saved a draft "${d.name}" (${d.id}) that replaces the live "${inc.label}" once a person approves it on this tab. The live one keeps running until then.`;
    }
    case 'request_change': {
      const kind = ITEM_KIND[env.tab] as 'flow' | 'campaign';
      const c = listCampaigns(env.tenant.tenantId).find((x) => x.sessionId === s(input.id));
      if (!c || c.kind !== kind) return `No ${kind} "${s(input.id)}" on this tab. Use list_items.`;
      const r = await (requestImpl ?? defaultRequest)({ tenant: env.tenant, by: env.by }, c.sessionId, c.name, kind, s(input.change));
      yield { type: 'draft', draft: r };
      if (r.state === 'failed') return `Not changed: ${r.note}`;
      return r.copyOf
        ? `"${c.name}" is live, so it is locked. A changed copy, "${r.name}" (${r.id}), is being designed as a new draft. When it's ready the person submits it, and stops the old one if they want to replace it. Don't describe the design.`
        : `The designer is making the change to "${c.name}" in its own chat (a few minutes). The person opens it from the card. Don't describe the design.`;
    }
    case 'estimate_change':
      return JSON.stringify(estimateChange(env.tenant.tenantId, s(input.benefitId), { ratePct: typeof input.ratePct === 'number' ? input.ratePct : undefined, cap: typeof input.cap === 'number' ? input.cap : undefined, category: input.category === undefined ? undefined : s(input.category) || null, cards: Array.isArray(input.cards) ? (input.cards as string[]) : undefined }));
    case 'suggest_for':
      return JSON.stringify(suggestFor(env.tenant.tenantId, s(input.segmentSql)));
    case 'compare_to_plan':
      return JSON.stringify(compareToPlan(env.tenant.tenantId, s(input.id)));
    case 'suggest_convert':
      return JSON.stringify(suggestConvert(env.tenant.tenantId));
    case 'get_signals':
      return JSON.stringify(signalsForAgent(signalsFor(env.tenant))).slice(0, 30_000);
    case 'list_links':
      return JSON.stringify(listLinks(env.tenant.tenantId).filter((l) => l.status === 'active').map((l) => ({ ref: l.ref, label: l.label, purpose: l.purpose })));
    case 'size_cohort': {
      const c = cohortsFor(env.tenant.tenantId).find((x) => x.id === s(input.id));
      if (!c) return `No cohort "${s(input.id)}". Use list_items.`;
      return JSON.stringify({ name: c.name, status: c.status, refreshes: REFRESH_EVERY[refreshOf(c)].label, lastRefreshedAt: c.lastRefreshedAt ?? null, customers: c.count ?? null, asOf: c.countAsOf ?? null, query: c.template ?? c.sql ?? null, notCheckedOnData: c.notChecked ?? [], ...(c.error ? { error: c.error } : {}), ...(isWritingSql(env.tenant.tenantId, c.id) ? { note: 'Its query is being written now; ask again in a minute.' } : {}) });
    }
    case 'cohort_trend': {
      const c = cohortsFor(env.tenant.tenantId).find((x) => x.id === s(input.id));
      if (!c) return `No cohort "${s(input.id)}". Use list_items.`;
      const daily = cohortTrend(env.tenant.tenantId, c);
      return JSON.stringify(daily ? { name: c.name, daily } : { name: c.name, note: 'Its day-by-day size is being worked out now (about a minute or two). Ask again shortly.' });
    }
    case 'get_budget': {
      const b = budgetsPage(env.tenant).budgets.find((x) => x.id === s(input.id));
      if (!b) return `No budget "${s(input.id)}". Use list_items.`;
      const t = inForce(b as Budget);
      const detail = t ? budgetDetail(env.tenant, t) : null;
      const daily = detail?.daily ?? [];
      // Weekly points keep it short; the last day is always there.
      const sampled = daily.filter((_, i) => i % 7 === 0 || i === daily.length - 1);
      return JSON.stringify({ ...b, spendByDay: sampled, usedBy: detail?.top ?? [], givenBy: detail?.givers ?? [], others: t ? statusFor(env.tenant, b.level === 'program' ? [b.ref] : [], null).all.filter((x) => x.id !== b.id) : [] }).slice(0, 30_000);
    }
    case 'budget_spend':
      return JSON.stringify(spendSlice(env.tenant, { level: (s(input.level) || undefined) as 'bank' | undefined, ref: s(input.ref), item: s(input.item) || undefined, from: s(input.from) || undefined, to: s(input.to) || undefined, by: (s(input.by) || 'none') as 'none' }));
    case 'budget_headroom': {
      if (s(input.item)) return JSON.stringify(budgetStatusOf(env.tenant.tenantId, s(input.item)));
      if (s(input.product)) return JSON.stringify(statusFor(env.tenant, [s(input.product)], null));
      return 'Give an item id or a product id.';
    }
    case 'size_eligibility':
      return JSON.stringify(sizeEligibility(env.tenant.tenantId, String(input.id ?? '')));
    case 'make_change': {
      if (env.tab === 'catalogue' && !['create', 'edit'].includes(s(input.action))) return `Not changed: ${CATALOGUE_ADMIN}`;
      const r = makeChange(env.tenant.tenantId, ops!, s(input.action), s(input.id), (input.fields && typeof input.fields === 'object' ? input.fields : {}) as Record<string, unknown>, agentName(env.tab));
      if (!r.ok) {
        env.fails = (env.fails ?? 0) + 1;
        return env.fails >= 3 ? `Not changed: ${r.error} That is three failed attempts: stop trying, and tell the person exactly what failed and what you need from them.` : `Not changed: ${r.error}`;
      }
      yield { type: 'change', change: card(r.change!, r.usedBy) };
      return `Done, live now: ${r.change!.summary} on "${r.change!.itemName}" (change ${r.change!.id}; it can be undone).${r.usedBy?.length ? ` Still used by: ${r.usedBy.join(', ')}.` : ''}`;
    }
    case 'undo_change': {
      if (env.tab === 'catalogue') {
        const log = readLog(env.tenant.tenantId).filter((c) => c.tab === 'catalogue');
        const c = s(input.changeId) && s(input.changeId) !== 'last' ? log.find((x) => x.id === s(input.changeId)) : log[log.length - 1];
        const now = c ? (getOpsItem(env.tenant, 'catalogue', c.itemId) as { status?: string } | null) : null;
        if (c && (!c.before || (c.before as { status?: string }).status !== now?.status)) return `Not undone: that would ${!c.before ? 'remove' : 'retire or un-retire'} "${c.itemName}". ${CATALOGUE_ADMIN}`;
      }
      const r = undoChange(env.tenant.tenantId, ops!, s(input.changeId) || 'last', agentName(env.tab));
      if (!r.ok) return `Not undone: ${r.error}`;
      yield { type: 'change', change: card(r.change!) };
      return `Undone: "${r.change!.itemName}" is back as it was (change ${r.change!.id}).`;
    }
    case 'list_changes': {
      const id = s(input.id);
      if (id) return JSON.stringify({ versions: versionsOf(env.tenant.tenantId, ops!, id).map((v) => ({ version: v.n, when: v.at, by: v.by, what: v.summary, changeId: v.changeId, item: v.item })) }).slice(0, 30_000);
      return JSON.stringify(recentChanges(env.tenant.tenantId, ops!).map((c) => ({ changeId: c.id, when: c.at, by: c.by, item: c.itemName, itemId: c.itemId, what: c.summary }))).slice(0, 20_000);
    }
    case 'restore_version': {
      if (env.tab === 'catalogue') {
        const v = versionsOf(env.tenant.tenantId, 'catalogue', s(input.id)).find((x) => x.n === Number(input.n));
        const now = getOpsItem(env.tenant, 'catalogue', s(input.id)) as { status?: string } | null;
        if (v && (!v.item || (v.item as { status?: string }).status !== now?.status)) return `Not restored: that version would ${!v.item ? 'remove' : 'retire or un-retire'} the product. ${CATALOGUE_ADMIN}`;
      }
      const r = restoreVersion(env.tenant.tenantId, ops!, s(input.id), Number(input.n), agentName(env.tab));
      if (!r.ok) return `Not restored: ${r.error}`;
      yield { type: 'change', change: card(r.change!) };
      return `Restored version ${Number(input.n)} of "${r.change!.itemName}" as a new version (change ${r.change!.id}).`;
    }
    case 'check_links':
      return JSON.stringify(checkLinks(env.tenant));
    case 'find_conflicts':
      return JSON.stringify(knowledgeByTopic(env.tenant.tenantId)).slice(0, 40_000);
    case 'read_document': {
      const doc = (knowledgeFor(env.tenant.tenantId).documents ?? []).find((d) => d.id === s(input.id));
      if (!doc) return `No document "${s(input.id)}".`;
      return doc.text ? `${doc.filename}:\n${doc.text.slice(0, 20_000)}` : `${doc.filename} could not be read (${doc.error ?? 'no text'}).`;
    }
  }
  return `Unknown tool ${name}.`;
}

/** An Ops tab's item in full: what it is, what uses it, and (knowledge) how it shipped. */
function getOpsDetail(env: TurnEnv, tab: 'offerings' | 'links' | 'knowledge' | 'catalogue' | 'events' | 'cohorts' | 'budgets', id: string): unknown {
  const item = getOpsItem(env.tenant, tab, id);
  if (!item) return { error: `No item "${id}". Use list_items for this tab's ids.` };
  const versions = versionsOf(env.tenant.tenantId, tab, id).length;
  if (tab === 'budgets') return { ...(budgetsPage(env.tenant).budgets.find((b) => b.id === id) ?? item), versions };
  if (tab === 'cohorts') {
    const c = item as Cohort;
    return { ...c, writingQuery: isWritingSql(env.tenant.tenantId, id), usedBy: opsUsedBy(env.tenant, tab, id), versions };
  }
  if (tab === 'events') return { ...(item as object), received: eventsWithStats(env.tenant.tenantId).events.find((e) => e.key === id)?.stats ?? null, usedBy: opsUsedBy(env.tenant, tab, id), versions };
  if (tab === 'catalogue') {
    const held = logosFor(env.tenant).find((l) => l.logo_id === id);
    return { ...(item as object), held: held?.cards ?? 0, active: held?.activated ?? 0, usedBy: opsUsedBy(env.tenant, tab, id), versions };
  }
  if (tab === 'offerings') {
    const p = item as Parameters<typeof productForAgent>[0];
    return { ...productForAgent(p, env.tenant), status: p.status, usedBy: opsUsedBy(env.tenant, tab, id), versions };
  }
  if (tab === 'links') return { ...linkForAgent(item as Parameters<typeof linkForAgent>[0]), usedBy: opsUsedBy(env.tenant, tab, id), versions };
  const seed = seedEntry(id);
  return { ...(item as object), asShipped: seed && seed.value !== (item as { value: string }).value ? seed.value : undefined, versions, documents: (knowledgeFor(env.tenant.tenantId).documents ?? []).map((d) => ({ id: d.id, filename: d.filename })) };
}

// ---------- the sub-agents that create ----------
export type DraftFn = (env: { tenant: TenantConfig; by: string }, kind: DraftRecord['kind'], brief: string, name?: string, replaces?: string) => Promise<DraftRecord>;
export type RequestFn = (env: { tenant: TenantConfig; by: string }, id: string, name: string, kind: 'flow' | 'campaign', change: string) => Promise<DraftRecord>;
let requestImpl: RequestFn | null = null;
/** Tests replace the designer. */
export const setRequestImpl = (fn: RequestFn | null) => {
  requestImpl = fn;
};
let draftImpl: DraftFn | null = null;
/** Tests replace the creating agents. */
export const setDraftImpl = (fn: DraftFn | null) => {
  draftImpl = fn;
};

async function draftItem(env: TurnEnv, kind: DraftRecord['kind'], brief: string, name = '', replaces?: string): Promise<DraftRecord> {
  if (!brief.trim()) return { kind, id: '', name: '', state: 'failed', note: 'The brief is empty.' };
  try {
    return await (draftImpl ?? defaultDraft)({ tenant: env.tenant, by: env.by }, kind, brief, name, replaces);
  } catch (e) {
    return { kind, id: '', name: '', state: 'failed', note: (e as Error).message };
  }
}

const defaultDraft: DraftFn = async ({ tenant, by }, kind, brief, name, replaces) => {
  if (kind === 'benefit' || kind === 'offer') {
    if (!moduleOn(tenant, kind === 'benefit' ? 'benefits' : 'offers')) return { kind, id: '', name: '', state: 'failed', note: kind === 'benefit' ? 'This bank does not use Benefits / CVP.' : 'This bank does not use Offers.' };
    const { offerTurn } = await import('../offerAgent/index');
    const how = replaces
      ? `Call base_on_existing with incentiveId ${replaces} first, then apply only this change and keep everything else as it is.`
      : 'Use your suggested defaults for anything not given.';
    const first = `${brief.trim()}\n\n(The bank's analyst is asking on the card team's behalf, from the ${kind === 'benefit' ? 'Benefits / CVP' : 'Offers'} page. Nobody is here to answer questions. ${how} Check it, and save it as a draft now. Then list what you assumed.)`;
    let chatId: string | null = null;
    type View = { saved?: { incentiveId: string }[] };
    let view: View | null = null;
    const replies = [first, 'Yes. Use your suggested defaults for everything still open and save it as a draft now.', 'Save it as a draft now with sensible defaults.'];
    for (const text of replies) {
      const gen = offerTurn(tenant.tenantId, chatId, text, by, kind === 'benefit' ? 'cvp' : 'offer');
      let r = await gen.next();
      while (!r.done) {
        if (r.value.type === 'chat' && r.value.id) chatId = r.value.id;
        r = await gen.next();
      }
      view = r.value as unknown as View;
      if (view?.saved?.length) break;
    }
    const saved = view?.saved?.[view.saved.length - 1];
    if (!saved) return { kind, id: chatId ?? '', name: '', state: 'failed', note: 'The offer agent did not save a draft; open the Offers page to continue that conversation.' };
    const inc = incentivesFor(tenant).find((i) => i.id === saved.incentiveId);
    if (replaces && inc?.replaces !== replaces) return { kind, id: saved.incentiveId, name: inc?.label ?? '', state: 'failed', note: 'The draft was saved as a new item, not as a change to the live one. Open it on this tab to fix that.' };
    return { kind, id: saved.incentiveId, name: inc?.label ?? 'New draft', state: 'saved', ...(chatId ? { note: chatId } : {}), ...(replaces ? { replaces } : {}) };
  }
  const { startTurn } = await import('../mcp/runner');
  const id = `cv-${Date.now().toString(36)}`;
  const named = name?.trim() ? `${brief.trim()}\n\nCall it "${name.trim()}".` : brief.trim();
  const r = startTurn(id, tenant.tenantId, { content: named }, { questionMode: 'assume', intent: { intent: 'other', kind } as never });
  if (!r.ok) return { kind, id: '', name: '', state: 'failed', note: r.error };
  return { kind, id, name: name?.trim() || brief.trim().split(/[.\n]/)[0].slice(0, 70), state: 'building' };
};

/** A change to a flow or campaign: in its own chat if it is a draft; on a changed copy if it is locked (live). */
const defaultRequest: RequestFn = async ({ tenant }, id, name, kind, change) => {
  const { startTurn } = await import('../mcp/runner');
  let target = id;
  let copyName = name;
  if (loadSubmission(id)) {
    const copy = copyCampaign(id, tenant.tenantId, `${name} (changed)`);
    target = copy.sessionId;
    copyName = copy.name;
  }
  const r = startTurn(target, tenant.tenantId, { content: change.trim() }, { questionMode: 'assume' });
  if (!r.ok) return { kind, id: target, name: copyName, state: 'failed', note: r.error };
  return { kind, id: target, name: copyName, state: 'building', ...(target !== id ? { copyOf: id } : {}) };
};

/**
 * A reply that says it made a change: "I've updated…", "Done.", "…has been removed", "…is now live". Not a mention of a
 * past change in what it reports ("a value your team has changed from the default"): that misfire (2026-12-02) threw
 * away a correct read-only answer and made the agent open with "Nothing was changed".
 */
export const CLAIMS_CHANGE = /(\bI(?:'ve| have)?(?: now| just)? (?:changed|updated|added|created|removed|retired|deleted|renamed|restored|undone|undid|reverted|edited|set)\b|^\s*(?:done|undone)\b|\b(?:is|are) now (?:live|retired|back in use|removed)\b|\b(?:has|have) been (?:changed|updated|added|created|removed|retired|deleted|renamed|restored|undone|reverted|edited)\b)/im;
/** A reply that says plainly nothing was done (a refusal, "I can't retire it"): it claims no change, whatever words it uses. */
export const SAYS_NOTHING_DONE = /\b(can't|cannot|can not|couldn't|could not|isn't something|not something I|won't|didn't|did not|haven't|hasn't|have not|has not|wasn't|was not|not (been )?added|isn't an event|not an event|unable to|nothing (was|has been|is) (changed|done)|not (changed|removed|retired|deleted|done))\b/i;
/** The person asked for a change (an instruction), not a question: only then can a reply wrongly claim one. */
export const ASKS_FOR_CHANGE = (text: string) =>
  !/^\s*(what|which|how|why|who|when|where|is|are|was|were|do|does|did|can i see|show|list|tell me|explain|any)\b/i.test(text) &&
  /\b(add|change|edit|update|remove|delete|retire|unretire|undo|restore|rename|set|make|fix|replace|put back|revert|correct|create)\b/i.test(text);

// ---------- the turn ----------
let streamImpl: typeof streamClaude = streamClaude;
/** Tests replace the model. */
export const setAnalystStream = (fn: typeof streamClaude | null) => {
  streamImpl = fn ?? streamClaude;
};
const running = new Set<string>();
/** A turn in progress, by chat id, so the person can stop it (the Stop button). */
const stops = new Map<string, AbortController>();
/** Stops the turn running in this chat: its question is taken back off the chat, as if never sent. */
export async function stopAnalystTurn(chatId: string): Promise<boolean> {
  const c = stops.get(chatId);
  if (!c) return false;
  c.abort();
  // Answer once the turn has wound down (up to 5 s), so a message sent straight after isn't refused as "still answering".
  for (let i = 0; i < 100 && stops.has(chatId); i++) await new Promise((r) => setTimeout(r, 50));
  return true;
}

function historyFor(c: AnalystChat): ApiMessage[] {
  // Earlier turns as text: what was asked, what was answered, and what each query found (purpose and first rows).
  return c.messages
    .filter((m) => !m.failed && m.text.trim())
    .map((m) => {
      if (m.role === 'user') return { role: 'user' as const, content: m.text };
      const extra = [
        ...(m.queries ?? []).filter((q) => !q.error).map((q) => `[${q.id}] ${q.purpose}: ${JSON.stringify(q.rows?.slice(0, 8) ?? [])}`),
        ...(m.charts ?? []).map((ch) => `[chart] ${ch.chart.title}`),
        ...(m.drafts ?? []).map((d) => `[draft ${d.kind}] ${d.name} (${d.id}, ${d.state})`),
        ...(m.dashboards ?? []).map((d) => `[dashboard ${d.action}] ${d.title} (${d.id})`),
        ...(m.changes ?? []).map((c) => `[change ${c.id}] ${c.summary} on ${c.itemName}`),
      ];
      return { role: 'assistant' as const, content: `${m.text}${extra.length ? `\n\n(Notes from this answer:\n${extra.join('\n')})` : ''}` };
    });
}

/** One turn: streams progress and the answer; returns the chat. A failed turn is kept, marked, so nothing is lost. */
export async function* analystTurn(tenantId: string, tab: Tab, chatId: string | null, text: string, by = 'Campaign manager', focus?: { id: string; label: string }): AsyncGenerator<AnalystEvent, AnalystChat> {
  const tenant = resolveTenant(tenantId);
  if (!tenant) throw new Error('Unknown bank.');
  const bank = tenant.warehouse?.bank;
  if (!bank || !warehouseAvailable(bank)) throw new Error("This bank's data isn't connected, so there is nothing to analyse yet.");
  if (!text.trim()) throw new Error('Ask something first.');
  const now = new Date().toISOString();
  let chat = chatId ? loadAnalystChat(tenantId, tab, chatId) : null;
  if (chatId && !chat) throw new Error('That conversation no longer exists.');
  if (!chat) chat = { id: `ac-${randomBytes(5).toString('hex')}`, tenantId, tab, title: text.trim().slice(0, 80), createdAt: now, updatedAt: now, messages: [] };
  if (running.has(chat.id)) throw new Error('The agent is still answering in this conversation.');
  running.add(chat.id);
  const stop = new AbortController();
  stops.set(chat.id, stop);
  // Stopped (the Stop button) or the screen went away mid-turn: the question comes back off the chat, as if never sent.
  let settled = false;
  const takeBack = () => {
    settled = true;
    const last = chat!.messages[chat!.messages.length - 1];
    if (last?.role === 'user' && last.at === now) chat!.messages.pop();
    if (!chat!.messages.length) rmSync(chatFile(tenantId, tab, chat!.id), { force: true });
    else saveAnalystChat(chat!);
  };
  try {
    const history = historyFor(chat);
    chat.messages.push({ role: 'user', text: text.trim(), at: now });
    saveAnalystChat(chat);
    yield { type: 'chat', id: chat.id };

    const resultsFile = ensureResults(tenantId);
    let n = chat.messages.reduce((acc, m) => acc + (m.queries?.length ?? 0), 0);
    const item = focus && (tab === 'benefits' || tab === 'offers') ? focus : undefined;
    const env: TurnEnv = { tenant, tab, bank, resultsFile, queries: [], qn: () => `Q${++n}`, by, ...(item ? { focus: item } : {}) };
    const answer: ChatMessage = { role: 'assistant', text: '', at: now, queries: env.queries, charts: [], drafts: [], dashboards: [], changes: [] };
    // On an open benefit or offer: that item's agent, with the item loaded (its own brief and tools).
    const system = item ? `${analystPrompt(tab, resultsWindow(bank), tenant.displayName)}\n\n${itemBrief(env)}` : analystPrompt(tab, resultsWindow(bank), tenant.displayName);
    const messages: ApiMessage[] = [...history, { role: 'user', content: text.trim() }];
    const started = Date.now();
    let claimChecked = false;
    // Whether the agent tried a change this turn (even one its checks refused): then its words about the change are
    // backed by a real attempt, and the "said done with no tool call" check must not wipe its explanation.
    let triedChange = false;
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        if (stop.signal.aborted) break;
        const out = round >= MAX_ROUNDS - 1 || Date.now() - started > MAX_MS;
        if (out) messages.push({ role: 'user', content: 'Time is up: no more tools. Answer now with what you have, and say in one line what you could not check.' });
        let content: unknown[] = [];
        let roundText = '';
        const uses: { id: string; name: string; input: Record<string, unknown> }[] = [];
        for await (const ch of streamImpl({ system, messages, tools: item ? itemToolsFor(tab as 'benefits' | 'offers') : toolsFor(tab), ...(out ? { toolChoice: { type: 'none' }, disableThinking: true } : {}), maxTokens: 8000, signal: stop.signal })) {
          if (ch.text) {
            roundText += ch.text;
            yield { type: 'text', text: ch.text };
          }
          if (ch.toolUse) uses.push(ch.toolUse);
          if (ch.done) content = ch.done.content;
        }
        // Text before a tool call is the agent thinking aloud; only the final round's text is the answer.
        answer.text = uses.length ? answer.text : roundText.trim() || answer.text;
        messages.push({ role: 'assistant', content });
        if (!uses.length) {
          // On the Ops tabs a change is live, so saying "done" without making it is the worst failure: it happened
          // (a rename and an undo were reported done with no tool call). Send the agent back once to make it, or say it didn't.
          if (isOpsTab(tab) && ASKS_FOR_CHANGE(text) && !claimChecked && !triedChange && !answer.changes!.length && CLAIMS_CHANGE.test(answer.text) && !SAYS_NOTHING_DONE.test(answer.text)) {
            claimChecked = true;
            messages.push({ role: 'user', content: 'You said something was changed, undone or restored, but no change was made in this turn: nothing is saved yet. Call the tool now (make_change, undo_change or restore_version), then answer. If you did not mean to change anything, give the same answer again, word for word as you would have, and do not comment on whether anything was changed. Never mention tools, tool names or this check: the person never sees them.' });
            answer.text = '';
            // A step clears the words already streamed, so the screen doesn't keep the unbacked "done".
            yield { type: 'step', label: 'Making sure the change is saved' };
            continue;
          }
          break;
        }
        const results: unknown[] = [];
        if (uses.some((u) => u.name === 'make_change' || u.name === 'undo_change' || u.name === 'restore_version')) triedChange = true;
        for (const u of uses) {
          yield { type: 'step', label: STEP_LABEL[u.name] ?? 'Working' };
          const gen = runTool(env, u.name, u.input);
          let r = await gen.next();
          while (!r.done) {
            const ev = r.value;
            if (ev.type === 'chart') answer.charts!.push({ chart: ev.chart, result: ev.result });
            if (ev.type === 'draft') answer.drafts!.push(ev.draft);
            if (ev.type === 'dashboard') answer.dashboards!.push({ id: ev.id, title: ev.title, action: ev.action });
            if (ev.type === 'change') answer.changes!.push(ev.change);
            yield ev;
            r = await gen.next();
          }
          results.push({ type: 'tool_result', tool_use_id: u.id, content: r.value });
        }
        messages.push({ role: 'user', content: results });
      }
      if (!answer.text) answer.text = 'I could not finish this answer. Try asking it more narrowly.';
    } catch (e) {
      answer.failed = true;
      answer.text = answer.text || `Something went wrong: ${(e as Error).message.split('\n')[0]}`;
    }
    if (stop.signal.aborted) {
      takeBack();
      return chat;
    }
    answer.queries = env.queries.map((q) => ({ ...q, rows: q.rows?.slice(0, 50) }));
    chat.messages.push(answer);
    chat.updatedAt = new Date().toISOString();
    saveAnalystChat(chat);
    settled = true;
    return chat;
  } finally {
    if (!settled) takeBack();
    stops.delete(chat.id);
    running.delete(chat.id);
  }
}
