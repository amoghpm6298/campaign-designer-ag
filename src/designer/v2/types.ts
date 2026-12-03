// Client-side mirror of server/agent/types.ts. Kept separate so the browser
// bundle never imports server modules.

export type FlagName = 'goalClear' | 'successClear' | 'membershipClear' | 'questionsAnswered' | 'readyToDesign' | 'campaignBuilt';

export const FLAG_ORDER: FlagName[] = ['goalClear', 'successClear', 'membershipClear', 'questionsAnswered', 'readyToDesign', 'campaignBuilt'];

export const FLAG_LABELS: Record<FlagName, string> = {
  goalClear: 'Goal',
  successClear: 'Success measure',
  membershipClear: 'Locked / open',
  questionsAnswered: 'Questions answered',
  readyToDesign: 'Ready to design',
  campaignBuilt: 'Built & up to date',
};

/** 'open' and suggestions only appear in chats saved before every question had options. */
export type AnswerType = 'yesno' | 'single' | 'multi' | 'open';

export interface AgentQuestion {
  id: string;
  aspect: string;
  text: string;
  answerType: AnswerType;
  /** What the answer changes in the campaign, in one sentence. Shown under the question. */
  why?: string;
  options?: string[];
  suggestions?: string[];
  answer?: string;
}

export interface AudienceGroup {
  entity: string;
  conditions?: { attribute: string; operator: string; value?: string }[];
  lookbackDays?: number;
  existence?: 'exists' | 'none';
}

/** One bucket in the campaign object: execution fields only. */
export interface CampaignBucket {
  id: string;
  name: string;
  priority: number;
  rule: AudienceGroup[];
  holdoutPct?: number;
  journey: unknown[] | null;
}

/** What the core engine executes. Saved on the server, per chat. */
export interface CampaignObject {
  name?: string;
  description?: string;
  goal: { eventCategory: string; eventType: string } | null;
  /** In experiment mode: a control group or an A/B test. Saved with the item; cleared by rolling it out to everyone. */
  testing?: boolean;
  /** An audience pulled at launch or on the refresh, or (2026-12-02) an event from the bank's library: each customer joins as it happens. */
  entry:
    | { kind: 'audience'; entity: string; conditions?: unknown[]; groups?: AudienceGroup[] }
    | { kind: 'event'; eventCategory: string; eventType: string; where?: { attribute: string; operator: string; value: string | number | string[] }[] }
    | null;
  membership: { type: 'locked' | 'open'; refresh?: 'daily' | 'weekly' | 'monthly' } | null;
  buckets: CampaignBucket[];
  everyoneElse: { approach: 'journey' | 'none'; journey?: unknown[] } | null;
  /** Recurring campaigns: per outcome, days before a customer may come back, or 'leave'. */
  afterJourney?: Partial<Record<AfterOutcome, number | 'leave'>> | null;
  /** The stopping rule: the most times one customer goes through this campaign. */
  maxAttempts?: number | null;
  /** A flow has only a start date: it runs until stopped. */
  schedule?: { startDate: string; endDate?: string } | null;
  /** Flow (always on) or campaign (one-time); see kind.ts. */
  kind?: 'flow' | 'campaign' | null;
  /** Which card logos it is for: some logos, or all cards. */
  scope?: { logos: string[] } | { all: true } | null;
  /** The goal in one short line, for the canvas. */
  goalLine?: string | null;
  /** The designer's KPI and charts (the Analytics tab). */
  analytics?: unknown;
  /** A flow converted from a campaign that ran: where it came from and the manager's note. */
  origin?: { fromId: string; fromName: string; note?: string; by: string; at: string } | null;
  /** The most the campaign may spend on offers, in rupees. */
  budgetCap?: number | null;
}

export type AfterOutcome = 'no_response' | 'not_reachable' | 'declined' | 'converted';

export interface ContextEntry {
  id: string;
  at: string;
  kind: 'answer' | 'brief' | 'bucket' | 'research' | 'sizing' | 'note' | 'metric';
  topic: string;
  bucketId?: string;
  text: string;
  source: 'manager' | 'data' | 'assumption' | 'agent';
  data?: Record<string, unknown>;
}

/** Everything that supports the campaign. Append-only, saved on the server, per chat. */
export interface CampaignContext {
  entries: ContextEntry[];
}

export interface TimelineEntry {
  at: string;
  actor: 'agent' | 'user' | 'app';
  type: string;
  note: string;
}

export interface AgentState {
  campaign: CampaignObject;
  context: CampaignContext;
  flags: Record<FlagName, boolean>;
  timeline: TimelineEntry[];
  questions: AgentQuestion[];
  questionSeq: number;
}

export interface V2Event {
  runId: string;
  seq: number;
  at: string;
  type: string;
  status: 'running' | 'ok' | 'failed';
  title: string;
  detail?: string;
  durationMs?: number;
  data?: { tool?: string; input?: unknown; result?: unknown; text?: string; round?: number } & Record<string, unknown>;
  correlationId?: string;
}

export interface AgentResponse {
  sessionId: string;
  runId: string;
  reply: string;
  /** The agent's commentary from earlier rounds, shown folded. */
  progress?: string[];
  error?: string;
  errorDetail?: string;
  state: AgentState;
  questionItems: AgentQuestion[];
  graph: unknown | null;
  campaign: unknown | null;
  buildNotes: string[];
  events: V2Event[];
  warehouseAccess: boolean;
  version?: VersionEntry;
}

export interface V2Turn {
  role: 'user' | 'assistant';
  content: string;
  /** Assistant turns: the questions asked on that turn, for the form. */
  questions?: AgentQuestion[];
  /** Assistant turns: the ordered trace of what the agent did. */
  events?: V2Event[];
  /** Assistant turns: the agent's commentary from earlier rounds ("Now let's…"), shown folded under How we got this. */
  progress?: string[];
  error?: string;
  /** User turns sent from the question form: each question and what was picked (or skipped). */
  answerSet?: AnswerItem[];
  /** User turns sent from a block on the canvas: which block, and its label for the chat tag. */
  focus?: Focus;
  focusLabel?: string;
  /** Written by the app (an automatic-fix request), not the manager. */
  auto?: boolean;
}

/** A block on the canvas the manager pointed at. Ids are the backend's. */
export interface Focus {
  kind: 'step' | 'bucket' | 'entry' | 'goal' | 'everyone_else';
  bucketId?: string;
  stepId?: string;
}

export interface VersionEntry {
  n: number;
  at: string;
  source: 'chat' | 'direct' | 'rollback' | 'migration' | 'repair';
  request: string;
  summary: string;
  counts: { added: number; changed: number; removed: number };
  /** What this version did to the potential spend on offers. */
  costChange?: string | null;
}

export interface AnswerItem {
  aspect: string;
  question: string;
  why?: string;
  answer?: string;
  skipped?: boolean;
}

