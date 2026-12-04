// Campaign object (+ its context, for the bucket cards' text) → canvas nodes
// and edges, laid out as bucket columns.
//
// The built campaign is one graph: entry → bucket 1 rule? → … (first match
// wins). Drawn as a plain top-to-bottom graph that chain becomes a deepening
// staircase, so the canvas draws it the way a manager thinks about it: the
// entry on top, then one column per bucket (checked left to right), each with
// its own flow below. It draws exactly what the builder builds: a step that
// follows a fork with several open paths appears once on each path.
// Pure: no React, unit-tested.

import dagre from '@dagrejs/dagre';
import { bucketContext, noteText, type BucketView } from './contextView';
import type { CampaignBucket, CampaignContext, CampaignObject, Focus } from './types';

export type CNodeKind =
  | 'entry'
  | 'bucket'
  | 'everyone'
  | 'holdout'
  | 'send'
  | 'goalcheck'
  | 'wait'
  | 'waitForEvent'
  | 'branch'
  | 'experiment'
  | 'condition'
  | 'exit';

/** A journey step as the canvas reads it: optional-everything, it parses a payload. */
/** A step's AI rationale; steps saved before it existed fall back to their describe (sends and waits). */
export function stepRationale(st: CStep): string | undefined {
  return st.rationale?.trim() || ((st.kind === 'send' || st.kind === 'wait') && st.describe?.trim()) || undefined;
}

export interface CStep {
  kind?: string;
  name?: string;
  describe?: string;
  /** The designer's AI rationale for this step (for the reviewer; never executed). */
  rationale?: string;
  /** Experiment: what it is trying to learn, and how the winner is judged. */
  hypothesis?: string;
  successMetric?: string;
  copy?: string;
  cta?: string;
  stage?: string;
  channelPreference?: string[];
  fallbackChannel?: string;
  delayDays?: number;
  atTime?: string;
  durationHours?: number;
  eventType?: string;
  timeoutDays?: number;
  reason?: string;
  label?: string;
  tests?: string;
  /** The backend's stable id for this step. */
  id?: string;
  /** A reference to the bank's link registry (never a URL). */
  link?: string;
  /** An offer from the bank's incentive menu, by id. The system adds its exact offer line to the message. */
  incentive?: string;
  /** A product from the bank's product list that this message pitches (an adoption campaign, or a cross-sell). */
  product?: string;
  /** Branch: routes by one of the bank's signals (a signal switch). */
  signal?: string;
  /** The designer's split idea on this step, and what the helper found. */
  splitIdea?: { hypothesis?: string; by?: string[]; status?: 'untested' | 'split' | 'not split'; result?: string };
  arms?: { label?: string; pct?: number; steps?: CStep[] }[];
  paths?: { label?: string; statuses?: string[]; steps?: CStep[] }[];
  yes?: CStep[];
  no?: CStep[];
  /** Exit: how the customer left. */
  outcome?: string;
  /** Branch: the "Anything else" route. */
  otherwise?: CStep[];
}

export const OUTCOME_LABEL: Record<string, string> = {
  no_response: "Didn't respond",
  not_reachable: "Couldn't reach",
  declined: 'Said no',
  converted: 'Converted',
  held_back: 'Held back',
};

/** Which time through the campaign a bucket is for, when its rule says (Campaign History · Times Through = N → time N+1). */
export function attemptOf(campaign: CampaignObject | null | undefined, laneId: string | undefined): number | undefined {
  const b = campaign?.buckets.find((x) => x.id === laneId);
  const t = (b?.rule ?? []).filter((g) => g.entity === 'Campaign History').flatMap((g) => (g.conditions ?? []) as { attribute?: string; operator?: string; value?: string }[]).find((c) => /times through/i.test(c.attribute ?? ''));
  return t && t.operator === 'Equals' && Number.isInteger(Number(t.value)) ? Number(t.value) + 1 : undefined;
}

/** What happens to a customer who left with this outcome, in plain words. */
export function afterText(campaign: CampaignObject | null | undefined, outcome: string | undefined, laneId?: string): string {
  if (!outcome || !campaign) return '';
  if (outcome === 'held_back') return campaign.membership?.type === 'open' ? 'stays out while the journey runs' : 'stays out while the campaign runs';
  if (campaign.membership?.type !== 'open') return 'leaves the campaign';
  const attempt = attemptOf(campaign, laneId);
  if (campaign.maxAttempts && attempt && attempt >= campaign.maxAttempts) return 'leaves for good (last time through)';
  const v = campaign.afterJourney?.[outcome as keyof NonNullable<CampaignObject['afterJourney']>];
  if (v === undefined) return 'what happens next: not decided';
  return v === 'leave' ? 'leaves the journey' : v === 0 ? 'can rejoin at the next refresh' : `can rejoin in ${v} day${v === 1 ? '' : 's'}`;
}

export interface CNodeData extends Record<string, unknown> {
  kind: CNodeKind;
  /** Bucket id the node belongs to ('' for entry, 'everyone_else' for everyone else). */
  lane: string;
  /** The step's address inside its bucket journey, e.g. "2.paths.1.steps.0". */
  path?: string;
  step?: CStep;
  bucket?: CampaignBucket;
  /** The bucket's reasoning and size, from the context. */
  info?: BucketView;
  bucketIndex?: number;
  campaign?: CampaignObject;
  /** Everyone else: why, from the context. */
  why?: string;
  /** What editing this box points at (backend ids). */
  focus?: Focus;
  /** Set when a change touched this box: the thing asked for, or a knock-on of it. */
  changeKind?: 'target' | 'knock';
  holdoutPct?: number;
  changed?: boolean;
  /** Short text for exits and the everyone-else card. */
  text?: string;
  /** Exits: how the customer left ('undecided' when the agent has not said), and what happens next. */
  outcome?: string;
  after?: string;
}

export interface CNode {
  id: string;
  data: CNodeData;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  /** Bucket-to-bucket "not matched" edges run sideways. */
  sideways?: boolean;
}

export const NODE_W: Record<CNodeKind, number> = {
  entry: 420,
  bucket: 340,
  everyone: 280,
  holdout: 240,
  send: 300,
  goalcheck: 240,
  wait: 220,
  waitForEvent: 250,
  branch: 220,
  experiment: 250,
  condition: 220,
  exit: 270,
};

/** Heights: fallbacks for cards until measured; the drawn shapes are fixed. */
export const NODE_H: Record<CNodeKind, number> = {
  entry: 84,
  bucket: 230,
  everyone: 120,
  holdout: 60,
  send: 190,
  goalcheck: 124,
  wait: 38,
  waitForEvent: 42,
  branch: 112,
  experiment: 62,
  condition: 106,
  exit: 38,
};

/**
 * A drawn shape's height. An A/B test grows with its name: its hexagon's text area is the width less
 * the slanted ends, so each line of wrapped name (~6.4px a character at 11.5px) adds 15px.
 */
export function shapeHeight(kind: CNodeKind, step?: { label?: string } | null): number {
  if (kind !== 'experiment') return NODE_H[kind];
  const base = NODE_H.experiment;
  const textW = NODE_W.experiment - 2 * (base / 2.4) - 8;
  const lines = Math.max(1, Math.ceil(((step?.label ?? '').length * 6.4) / textW));
  return base + 8 + (lines - 1) * 15;
}

/** Kinds drawn as fixed shapes (their height never comes from measuring). */
// Waits are boxes that grow when their AI rationale is opened, so they are measured.
export const FIXED_SHAPES: CNodeKind[] = ['holdout', 'goalcheck', 'branch', 'experiment', 'condition', 'exit'];

const LANE_GAP = 90;
const ENTRY_GAP = 110;

interface LaneBuild {
  nodes: { id: string; data: CNodeData }[];
  edges: CEdge[];
  campaign?: CampaignObject | null;
}

type Tail = { id: string; label?: string };

/**
 * Adds a sequence of steps; returns the ids the next step should connect from.
 * `copy` marks a duplicate made because the sequence follows a fork: the
 * builder cannot join paths back together, so it puts the rest of the
 * sequence on each open path, and so does the canvas.
 */
/** The campaign a lane is being drawn for (set on the build, so exits can say what happens next). */
const campaignOf = (out: LaneBuild) => out.campaign;

function exitData(campaign: CampaignObject | null | undefined, outcome: string | undefined, reason: string | undefined, laneId?: string): Partial<CNodeData> {
  if (!outcome) return { outcome: 'undecided', text: reason || 'Ending not decided', after: '' };
  return { outcome, text: reason || OUTCOME_LABEL[outcome] || outcome, after: afterText(campaign, outcome, laneId) };
}

function addSeq(lane: string, steps: CStep[] | undefined, from: Tail[], prefix: string, out: LaneBuild, changed: ChangeMap, copy = '', start = 0): Tail[] {
  let tails = from;
  const list = steps ?? [];
  for (let i = start; i < list.length; i++) {
    if (tails.length > 1) return tails.flatMap((t, k) => addSeq(lane, list, [t], prefix, out, changed, `${copy}#${k + 1}`, i));
    const st = list[i];
    const path = `${prefix}${i}`;
    const base = `${lane}:${st.id ?? path}`;
    const id = `${base}${copy}`;
    // A goal check is a step the agent placed, drawn where it put it.
    const kind = (st.kind === 'goalCheck' ? 'goalcheck' : ['send', 'wait', 'waitForEvent', 'branch', 'experiment', 'condition', 'exit'].includes(String(st.kind)) ? st.kind : 'exit') as CNodeKind;
    const focus: Focus = st.id ? { kind: 'step', bucketId: lane, stepId: st.id } : { kind: 'bucket', bucketId: lane };
    const ck = changed.get(base);
    out.nodes.push({ id, data: { kind, lane, path, step: st, focus, changed: !!ck, ...(ck ? { changeKind: ck } : {}), ...(kind === 'exit' ? exitData(campaignOf(out), st.outcome, st.reason, lane) : {}) } });
    for (const t of tails) out.edges.push({ id: `e:${t.id}->${id}`, source: t.id, target: id, ...(t.label ? { label: t.label } : {}) });

    if (kind === 'exit') {
      tails = [];
    } else if (kind === 'experiment') {
      tails = (st.arms ?? []).flatMap((a, ai) => {
        const label = `${a.label ?? `Arm ${ai + 1}`}${typeof a.pct === 'number' ? ` · ${a.pct}%` : ''}`;
        if (!a.steps?.length) return [{ id, label }];
        return addSeq(lane, a.steps, [{ id, label }], `${path}.arms.${ai}.steps.`, out, changed, copy);
      });
    } else if (kind === 'branch') {
      const armTails = (st.paths ?? []).flatMap((p, pi) => {
        const label = p.label ?? `Path ${pi + 1}`;
        if (!p.steps?.length) return [{ id, label }];
        return addSeq(lane, p.steps, [{ id, label }], `${path}.paths.${pi}.steps.`, out, changed, copy);
      });
      // The builder's catch-all arm: anyone no path matched (on a delivery
      // branch, the people the message never reached). Drawn as the agent
      // designed it; nothing after the branch is carried onto it.
      const elseLabel = st.signal ? 'Everyone else' : 'Anything else';
      const elseTails = st.otherwise?.length ? addSeq(lane, st.otherwise, [{ id, label: elseLabel }], `${path}.otherwise.`, out, changed, copy) : [{ id, label: elseLabel }];
      if (elseTails.length) {
        const ex = `${id}:else`;
        out.nodes.push({ id: ex, data: { kind: 'exit', lane, ...exitData(campaignOf(out), undefined, ''), focus } });
        for (const t of elseTails) out.edges.push({ id: `e:${t.id}->${ex}`, source: t.id, target: ex, ...(t.label ? { label: t.label } : {}) });
      }
      tails = armTails;
    } else if (kind === 'condition') {
      const y = st.yes?.length ? addSeq(lane, st.yes, [{ id, label: 'Yes' }], `${path}.yes.`, out, changed, copy) : [{ id, label: 'Yes' }];
      const n = st.no?.length ? addSeq(lane, st.no, [{ id, label: 'No' }], `${path}.no.`, out, changed, copy) : [{ id, label: 'No' }];
      tails = [...y, ...n];
    } else {
      tails = [{ id }];
    }
  }
  return tails;
}

function layoutLane(lane: LaneBuild, measured: Record<string, number>): { pos: Record<string, { x: number; y: number }>; width: number; height: number } {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 64, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of lane.nodes) g.setNode(n.id, { width: NODE_W[n.data.kind], height: (measured[n.id] ?? shapeHeight(n.data.kind, n.data.step)) + 6 });
  for (const e of lane.edges) if (!e.sideways) g.setEdge(e.source, e.target);
  dagre.layout(g);
  const pos: Record<string, { x: number; y: number }> = {};
  let minX = Infinity;
  let maxX = -Infinity;
  let maxY = 0;
  for (const n of lane.nodes) {
    const p = g.node(n.id);
    const w = NODE_W[n.data.kind];
    const h = measured[n.id] ?? shapeHeight(n.data.kind, n.data.step);
    pos[n.id] = { x: p.x - w / 2, y: p.y - h / 2 };
    minX = Math.min(minX, p.x - w / 2);
    maxX = Math.max(maxX, p.x + w / 2);
    maxY = Math.max(maxY, p.y + h / 2);
  }
  for (const id of Object.keys(pos)) pos[id].x -= minX;
  return { pos, width: maxX - minX, height: maxY };
}

/** Builds the whole canvas. `measured` are real card heights once the browser has drawn them. */
export function buildCanvasModel(
  campaign: CampaignObject | null | undefined,
  context: CampaignContext | null | undefined = null,
  changed: Set<string> | ChangeMap = new Set(),
  measured: Record<string, number> = {},
): { nodes: CNode[]; edges: CEdge[] } {
  const changedMap: ChangeMap = changed instanceof Map ? changed : new Map([...changed].map((k) => [k, 'target' as const]));
  // Kind and membership are set when the item is created, so on their own they draw nothing.
  if (!campaign || (!campaign.buckets.length && !campaign.goal && !campaign.entry && !campaign.everyoneElse)) return { nodes: [], edges: [] };
  const info = bucketContext(context?.entries ?? []);
  const buckets = [...campaign.buckets].sort((a, b) => a.priority - b.priority);
  const lanes: LaneBuild[] = [];

  buckets.forEach((b, i) => {
    const lane: LaneBuild = { nodes: [], edges: [], campaign };
    const head = `${b.id}:head`;
    lane.nodes.push({ id: head, data: { kind: 'bucket', lane: b.id, bucket: b, info: info[b.id] ?? {}, bucketIndex: i, focus: { kind: 'bucket', bucketId: b.id } } });
    let from: { id: string; label?: string }[] = [{ id: head }];
    if (b.holdoutPct && b.holdoutPct > 0 && b.journey?.length) {
      const h = `${b.id}:holdout`;
      lane.nodes.push({ id: h, data: { kind: 'holdout', lane: b.id, holdoutPct: b.holdoutPct, focus: { kind: 'bucket', bucketId: b.id } } });
      lane.edges.push({ id: `e:${head}->${h}`, source: head, target: h });
      from = [{ id: h, label: `${100 - b.holdoutPct}% get the path` }];
    }
    if (b.journey?.length) {
      const tails = addSeq(b.id, b.journey as CStep[], from, '', lane, changedMap);
      if (tails.length) {
        const end = `${b.id}:end`;
        lane.nodes.push({ id: end, data: { kind: 'exit', lane: b.id, ...exitData(campaign, undefined, ''), focus: { kind: 'bucket', bucketId: b.id } } });
        for (const t of tails) lane.edges.push({ id: `e:${t.id}->${end}`, source: t.id, target: end, ...(t.label ? { label: t.label } : {}) });
      }
    }
    lanes.push(lane);
  });

  const ee = campaign.everyoneElse;
  {
    const lane: LaneBuild = { nodes: [], edges: [], campaign };
    lane.nodes.push({ id: 'everyone_else:head', data: { kind: 'everyone', lane: 'everyone_else', campaign, why: noteText(context?.entries ?? [], 'everyone_else'), focus: { kind: 'everyone_else' } } });
    if (ee?.approach === 'journey' && ee.journey?.length) {
      const tails = addSeq('everyone_else', ee.journey as CStep[], [{ id: 'everyone_else:head' }], '', lane, changedMap);
      if (tails.length) {
        lane.nodes.push({ id: 'everyone_else:end', data: { kind: 'exit', lane: 'everyone_else', ...exitData(campaign, undefined, ''), focus: { kind: 'everyone_else' } } });
        for (const t of tails) lane.edges.push({ id: `e:${t.id}->everyone_else:end`, source: t.id, target: 'everyone_else:end', ...(t.label ? { label: t.label } : {}) });
      }
    }
    lanes.push(lane);
  }

  // Place lanes side by side under the entry.
  const entryH = measured.entry ?? NODE_H.entry;
  const laneTop = entryH + ENTRY_GAP;
  const nodes: CNode[] = [];
  const edges: CEdge[] = [];
  let x = 0;
  for (const lane of lanes) {
    const l = layoutLane(lane, measured);
    for (const n of lane.nodes) {
      const p = l.pos[n.id];
      nodes.push({ id: n.id, data: n.data, x: x + p.x, y: laneTop + p.y, width: NODE_W[n.data.kind], height: measured[n.id] ?? shapeHeight(n.data.kind, n.data.step) });
    }
    edges.push(...lane.edges);
    x += l.width + LANE_GAP;
  }
  const totalW = Math.max(0, x - LANE_GAP);
  nodes.unshift({ id: 'entry', data: { kind: 'entry', lane: '', campaign, focus: { kind: 'entry' } }, x: totalW / 2 - NODE_W.entry / 2, y: 0, width: NODE_W.entry, height: entryH });
  // The entry branches straight into every column. The order (first match
  // wins, left to right) is said on the cards, not drawn as a chain of
  // "not matched" hops.
  for (const b of buckets) edges.push({ id: `e:entry->${b.id}:head`, source: 'entry', target: `${b.id}:head` });
  edges.push({ id: 'e:entry->everyone_else:head', source: 'entry', target: 'everyone_else:head' });
  return { nodes, edges };
}

/** "target" = the thing the manager asked to change; "knock" = changed because of it. */
export type ChangeMap = Map<string, 'target' | 'knock'>;

/** A step's own content (without its id or nested steps, with its arms'/paths' own settings). */
function ownSig(st: CStep): string {
  // A change to the reasoning alone doesn't light up the canvas.
  const { arms, paths, yes: _y, no: _n, otherwise: _o, id: _id, rationale: _r, hypothesis: _h, successMetric: _m, costAssumptions: _ca, funnel: _fu, splitIdea: _si, ...own } = st as CStep & { costAssumptions?: unknown; funnel?: unknown; splitIdea?: unknown };
  void _si;
  void _ca;
  void _fu;
  void _r;
  void _h;
  void _m;
  void _o;
  void _y;
  void _n;
  void _id;
  const shape = (l?: { steps?: CStep[] }[]) => l?.map(({ steps: _s, ...r }) => (void _s, r));
  return JSON.stringify({ ...own, ...(arms ? { arms: shape(arms) } : {}), ...(paths ? { paths: shape(paths) } : {}) });
}

/**
 * Which steps changed between two versions of the campaign object, as
 * "<lane>:<stepId>" (or "<lane>:<path>" for steps without ids). Matched by id,
 * so inserting a step marks only that step. A first build is not a "change".
 */
export function diffChangedSteps(prev: CampaignObject | null | undefined, next: CampaignObject | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!prev || !next) return out;
  const index = (lane: string, steps: CStep[] | undefined, prefix: string, m: Map<string, string>) => {
    (steps ?? []).forEach((st, i) => {
      const path = `${prefix}${i}`;
      m.set(`${lane}:${st.id ?? path}`, ownSig(st));
      (st.arms ?? []).forEach((a, ai) => index(lane, a.steps, `${path}.arms.${ai}.steps.`, m));
      (st.paths ?? []).forEach((p, pi) => index(lane, p.steps, `${path}.paths.${pi}.steps.`, m));
      index(lane, st.yes, `${path}.yes.`, m);
      index(lane, st.no, `${path}.no.`, m);
      index(lane, st.otherwise, `${path}.otherwise.`, m);
    });
  };
  const lanesOf = (c: CampaignObject) => [
    ...c.buckets.map((b) => ({ lane: b.id, journey: b.journey as CStep[] | null })),
    { lane: 'everyone_else', journey: (c.everyoneElse?.journey as CStep[] | undefined) ?? null },
  ];
  const before = new Map(lanesOf(prev).map((l) => [l.lane, l.journey]));
  for (const l of lanesOf(next)) {
    const old = before.get(l.lane);
    if (!old?.length || !l.journey?.length) continue;
    const a = new Map<string, string>();
    const b = new Map<string, string>();
    index(l.lane, old, '', a);
    index(l.lane, l.journey, '', b);
    for (const [id, v] of b) if (a.get(id) !== v) out.add(id);
  }
  return out;
}

/** Splits a turn's changes into what was asked for (the focused block) and knock-on changes. */
export function classifyChanges(changed: Iterable<string>, focus: Focus | null | undefined): ChangeMap {
  const m: ChangeMap = new Map();
  for (const id of changed) {
    const target = !focus || (focus.kind === 'step' && id === `${focus.bucketId}:${focus.stepId}`) || (focus.kind === 'bucket' && id.startsWith(`${focus.bucketId}:`));
    m.set(id, target ? 'target' : 'knock');
  }
  return m;
}

/** Plain-language helpers shared by the node components and the drawer. */
export const CHANNEL_LABEL: Record<string, string> = { WHATSAPP: 'WhatsApp', SMS: 'SMS', EMAIL: 'Email', RCS: 'RCS', PUSH: 'Push' };

export function waitHours(st: CStep): number | null {
  const h = Number(st.durationHours);
  if (Number.isFinite(h)) return h;
  const d = Number((st as { delayDays?: unknown }).delayDays);
  return Number.isFinite(d) ? d * 24 : null;
}

export function fmtWait(h: number | null): string {
  if (h === null) return 'Wait';
  if (h >= 24) {
    const d = Math.round((h / 24) * 10) / 10;
    return `Wait ${d} day${d === 1 ? '' : 's'}`;
  }
  return `Wait ${h} hour${h === 1 ? '' : 's'}`;
}

export function fmtTime(t: string | undefined): string {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  if (Number.isNaN(h)) return t;
  return `${h % 12 || 12}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function sendTitle(st: CStep): string {
  if (st.name) return st.name;
  const base = st.stage === 'reminder' ? 'Reminder' : st.stage === 'outcome' ? 'Final message' : 'First message';
  return st.cta ? `${base} · “${st.cta}”` : base;
}

/**
 * When a message goes, in words. Its timing is relative to the step before
 * it (waits are their own boxes), so: the first message of a bucket goes when
 * the customer joins the bucket; any later one goes right after the previous
 * step, or N days after it if the message has its own delay.
 */
export function sendWhen(st: CStep, path?: string): string {
  const first = !!path && path.split('.').every((p) => !/^\d+$/.test(p) || p === '0');
  const when = st.delayDays
    ? `${st.delayDays} day${st.delayDays === 1 ? '' : 's'} after ${first ? 'they join this bucket' : 'the previous step'}`
    : first
      ? 'When they join this bucket'
      : 'Right after the previous step';
  return `${when}${st.atTime ? `, at ${fmtTime(st.atTime)}` : ''}`;
}
