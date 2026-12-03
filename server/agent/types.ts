import type { CampaignKind } from '../../src/designer/v2/kind';
export type { CampaignKind };

// Campaign Designer: behavioural buckets, an isolated journey per bucket.
// Questions, then a built campaign, then changes through chat. No approvals.
//
// One agent, one prompt, every tool. Two stores on disk per chat:
//   - the CAMPAIGN OBJECT: what the core engine executes (goal, entry,
//     membership, buckets with rule + journey, everyone else);
//   - the CAMPAIGN CONTEXT: everything that supports it (answers, brief,
//     bucket reasoning, sizing, research, later metrics), append-only.
// And with the conversation:
//   - the FLAGS: progress booleans that all start false and turn true along the way;
//   - the TIMELINE: an append-only log of what changed and who changed it.
// Nothing here blocks the agent. The flags are guidance it reads, not gates.

import type { BpAudienceGroup, BpCondition, BpStep } from '../blueprint';

export type FlagName = 'goalClear' | 'successClear' | 'membershipClear' | 'questionsAnswered' | 'readyToDesign' | 'campaignBuilt';

export type Flags = Record<FlagName, boolean>;

export const FLAG_ORDER: FlagName[] = ['goalClear', 'successClear', 'membershipClear', 'questionsAnswered', 'readyToDesign', 'campaignBuilt'];

/** Flags the agent may set with `set_flags`. The rest belong to the app. */
export const AGENT_FLAGS: FlagName[] = ['goalClear', 'successClear', 'membershipClear', 'readyToDesign'];

export const FLAG_LABELS: Record<FlagName, string> = {
  goalClear: 'Goal clear',
  successClear: 'Success measure clear',
  membershipClear: 'Locked or open buckets decided',
  questionsAnswered: 'All questions answered',
  readyToDesign: 'Enough to design the campaign',
  campaignBuilt: 'Campaign built and up to date',
};

export type AnswerType = 'yesno' | 'single' | 'multi';

/** A filter on a trigger event's own attributes: "product is Personal loan", "amount at least 10000". */
export interface EventWhere {
  attribute: string;
  operator: 'is' | 'is not' | 'is any of' | 'at least' | 'at most';
  value: string | number | string[];
}

export interface AgentQuestion {
  id: string;
  aspect: string;
  text: string;
  answerType: AnswerType;
  /** What the answer changes in the campaign, in one sentence. Shown under the question. */
  why?: string;
  /** The tappable answers (yesno stores Yes/No). "Other" is never stored here: the UI always adds it. */
  options?: string[];
  askedAt: string;
  answer?: string;
  answeredAt?: string;
  /** The manager chose not to answer: the agent assumes, and says so. */
  skipped?: boolean;
}

export type Evidence = 'measured' | 'manager' | 'hypothesis';

// --- the campaign object: what the core engine executes --------------------------

export interface CampaignBucket {
  id: string;
  name: string;
  /** Priority: lower is checked first. First match wins. */
  priority: number;
  /** The rule the engine evaluates: ANDed entity blocks. */
  rule: BpAudienceGroup[];
  /** A no-message share held back to measure this bucket's journey. */
  holdoutPct?: number;
  /** This bucket's isolated journey, from the building blocks. */
  journey: BpStep[] | null;
}

export interface CampaignObject {
  name?: string;
  description?: string;
  /** The event that proves success. Exits anyone who reaches it. */
  goal: { eventCategory: string; eventType: string; conditions?: BpCondition[] } | null;
  /**
   * How customers come in. Audience: who is eligible at all (everyone who has not reached the goal yet), pulled at
   * launch (a campaign) or on the refresh (a journey). Event (2026-12-02): a customer joins the moment the bank sends
   * one of its library events (server/eventLibrary.ts), optionally only when its attributes match (`where`).
   */
  entry:
    | { kind: 'audience'; entity: string; conditions?: BpCondition[]; groups?: BpAudienceGroup[] }
    | { kind: 'event'; eventCategory: string; eventType: string; where?: EventWhere[] }
    | null;
  /** Locked: membership fixed at launch. Open: newly matching customers join on the refresh cadence. */
  membership: { type: 'locked' | 'open'; refresh?: 'daily' | 'weekly' | 'monthly' } | null;
  buckets: CampaignBucket[];
  /** In experiment mode (a control group or an A/B test). Set on every save from the item itself (campaignFiles.isTesting). */
  testing?: boolean;
  /** What customers in no bucket get: a journey, or deliberately nothing. */
  everyoneElse: { approach: 'journey' | 'none'; journey?: BpStep[] } | null;
  /**
   * What happens to a customer once their journey ends, by how they left:
   * days before they may come back in (and be bucketed again), or 'leave'.
   * Recurring campaigns only. Opted-out customers are never here: they never
   * come back, by system rule.
   */
  afterJourney?: AfterJourney | null;
  /**
   * The stopping rule: the most times one customer goes through this
   * campaign. After their last time they leave for good, whatever their
   * ending. Recurring campaigns only.
   */
  maxAttempts?: number | null;
  /** When it runs, YYYY-MM-DD (India time). A campaign has both dates; a flow has only a start and runs until stopped. */
  schedule?: { startDate: string; endDate?: string } | null;
  /** Flow (always on) or campaign (one-time), chosen when it was created and fixed (src/designer/v2/kind.ts). Older items: none, read from membership. */
  kind?: CampaignKind | null;
  /** Which card logos it is for: some logos, or all cards (server/logos.ts). Must be set before anything is designed. Older items: none, read as all cards. */
  scope?: { logos: string[] } | { all: true } | null;
  /** The goal in one short line, for the canvas (e.g. "Get lapsed regulars transacting again"). */
  goalLine?: string | null;
  /** What the bank looks at to know whether it works: the designer's KPI and charts (server/analytics.ts). */
  analytics?: import('../analytics').AnalyticsSpec | null;
  /** A flow converted from a one-time campaign that ran (server/convertToFlow.ts): where it came from and the manager's note. */
  origin?: { fromId: string; fromName: string; note?: string; by: string; at: string } | null;
  /** The most the campaign may spend on offers, in rupees. The engine stops issuing offers once it is spent. */
  budgetCap?: number | null;
  /** What the campaign is for, chosen when it was created (Smart Engage 2.0). Older campaigns: none, read as "other". */
  intent?: CampaignIntent | null;
  /** The product an "adoption" campaign sells (server/products.ts). */
  productId?: string | null;
}

/** usage: more card use · activation: first use · adoption: sign up for a product · churn: keep at-risk customers · other: anything else. */
export const CAMPAIGN_INTENTS = [
  'usage', 'activation', 'adoption', 'churn', 'other', 'deposits', 'salary', 'reactivate', 'autopay', 'term_deposit', 'debit_activation', 'debit_usage',
  // 2026-12-03: the full lifecycle per product, cross-bank goals, and campaign occasions.
  'reactivate_card', 'emi', 'rewards', 'first_funding', 'savings_churn', 'debit_reactivate', 'upgrade', 'digital', 'service',
  'festive', 'limited_offer', 'event', 'launch', 'test_idea',
  // A custom use case under every product (2026-12-03); 'other' is credit cards'.
  'custom_savings', 'custom_debit', 'custom_bank',
] as const;
export type CampaignIntent = (typeof CAMPAIGN_INTENTS)[number];

export type AfterOutcome = 'converted' | 'no_response' | 'not_reachable' | 'declined';
export const AFTER_OUTCOMES: AfterOutcome[] = ['no_response', 'not_reachable', 'declined', 'converted'];
export type AfterJourney = Partial<Record<AfterOutcome, number | 'leave'>>;

// --- the campaign context: everything that supports it ---------------------------

/**
 * answer: the manager's answer to a question (filed by the app). brief: what the
 * agent concluded or assumed, by aspect. bucket: a bucket's reasoning (topic
 * behaviour / rationale / evidence / metric). sizing: a bucket's size from the
 * warehouse. research: what the data showed. note: campaign-level reasoning
 * (segmentation, measurement, guardrails, everyone else). metric: results later.
 */
export type ContextKind = 'answer' | 'brief' | 'bucket' | 'research' | 'sizing' | 'note' | 'metric';
export type ContextSource = 'manager' | 'data' | 'assumption' | 'agent';

export interface ContextEntry {
  id: string;
  at: string;
  kind: ContextKind;
  /** What it is about, e.g. "Incentive", "thesis", "segmentation". */
  topic: string;
  bucketId?: string;
  text: string;
  source: ContextSource;
  /** Structured detail, e.g. { level } for evidence, { sql, size } for sizing. */
  data?: Record<string, unknown>;
}

/** Append-only. The current value of a (kind, bucket, topic) is its latest entry; history is kept. */
export interface CampaignContext {
  entries: ContextEntry[];
}

export type TimelineActor = 'agent' | 'user' | 'app';

export type TimelineType =
  | 'flag_changed'
  | 'questions_asked'
  | 'answers_received'
  | 'plan_section_updated'
  | 'bucket_updated'
  | 'bucket_removed'
  | 'bucket_sized'
  | 'journey_edited'
  | 'campaign_built'
  | 'build_failed'
  | 'context_added';

export interface TimelineEntry {
  at: string;
  actor: TimelineActor;
  type: TimelineType;
  note: string;
  flag?: FlagName;
  value?: boolean;
}

export interface AgentState {
  /** What the engine executes. Loaded from and saved to disk by the server. */
  campaign: CampaignObject;
  /** Everything that supports it. Loaded from and saved to disk by the server. */
  context: CampaignContext;
  flags: Flags;
  timeline: TimelineEntry[];
  questions: AgentQuestion[];
  questionSeq: number;
}

export interface AgentChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentRequest {
  sessionId: string;
  messages: AgentChatTurn[];
  tenantId?: string;
  knowledge?: unknown;
  state?: AgentState | null;
  /** Per-question answers from the form, keyed by question id. */
  answers?: Record<string, string>;
  /** Question ids the manager skipped (the Skip button, or left blank on Send). */
  skipped?: string[];
  /** The block the manager pointed at on the canvas (backend ids; turned into plain words for the agent). */
  focus?: { kind: 'step' | 'bucket' | 'entry' | 'goal' | 'everyone_else'; bucketId?: string; stepId?: string } | null;
  /** An app-started repair turn: the last user message was written by the app, not the manager. */
  repair?: boolean;
  /** A new campaign's intent (and product, for adoption), chosen in the app or via the MCP. Stored on the first turn only. */
  intent?: { intent: CampaignIntent; productId?: string; kind?: CampaignKind; scope?: unknown } | null;
}

export interface AgentResponse {
  sessionId: string;
  runId: string;
  reply: string;
  /** The agent's commentary from earlier rounds of the turn ("Now let's…"), shown folded, not as the reply. */
  progress?: string[];
  error?: string;
  errorDetail?: string;
  state: AgentState;
  /** Questions asked on THIS turn, for the form. */
  questionItems: AgentQuestion[];
  graph: unknown | null;
  campaign: unknown | null;
  buildNotes: string[];
  events: unknown[];
  warehouseAccess: boolean;
  /** The version this turn created, if it changed the campaign. */
  version?: { n: number; at: string; source: string; request: string; summary: string; counts: { added: number; changed: number; removed: number } };
}
