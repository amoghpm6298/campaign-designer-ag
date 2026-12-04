// Edit one Setup section of an offer or benefit, straight onto the item (Nimit, 2026-12-04: "for now, this is ok").
// There is no real approval flow yet (no logins or roles), so a section's Edit window changes the item in place, live
// or draft, the way a cap already did. The same checks as any save run first; the derived fields (what it costs, the
// mechanic line, the trigger) are worked out again from the edited setup, exactly as the offer agent's save does.
// Each edit keeps the version before it in data/incentives/history/<tenant>/<id>.jsonl.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveTenant } from '../tenants';
import { checkIncentive, incentivesDir, incentivesFor, writeMenu, type Incentive } from '../incentives';
import { signalsFor } from '../signals';
import { specToIncentive } from './index';
// @ts-expect-error plain JS module, no types
import { validateSpec } from './offerSpec.js';

export interface FieldChange {
  path: string;
  value: unknown;
}

// What a section's window may change. Spec paths for an item made by the offer agent; flat fields for a starting-menu one.
const SPEC_PATHS = [
  /^spec\.(name|description|startAt|endAt|windowDays|allowReversal)$/,
  /^spec\.milestone\.(threshold|measure|comparator|period|cycles|windowDays)$/,
  /^spec\.balance\.(threshold|cycles|holdDays)$/,
  /^spec\.event\.minAmount$/,
  /^spec\.transactionEligibility\.(processingDate|groups)$/,
  /^spec\.(calculation|usageLimits|posting)$/,
  /^spec\.customerEligibility\.cohorts$/,
];
const FLAT_PATHS = [/^(label|validFrom|validTo|joinBy|mechanic)$/, /^trigger\.(minAmount|category|withinDays)$/, /^cost\.(ratePct|capPerCustomer|perRedemption)$/];
const BOTH = /^(offerLine|terms)$/;

const isAgent = (i: Incentive) => {
  const s = (i.spec ?? {}) as Record<string, unknown>;
  return !!(s.offerType || s.calculation || s.transactionEligibility || s.milestone || s.balance || s.event);
};

function setPath(obj: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (!o[k] || typeof o[k] !== 'object') o[k] = {};
    o = o[k] as Record<string, unknown>;
  }
  const last = keys[keys.length - 1];
  if (value === null || value === '' || value === undefined) delete o[last];
  else o[last] = value;
}

// The checks speak in field paths ("calculation.percent must be…"); the window says it in words.
const WORDS: Record<string, string> = {
  percent: 'The percent', points: 'The reward', perAmount: 'The amount per reward', minPoints: 'The smallest reward', maxPoints: 'The largest reward', multiplier: 'The multiplier',
  threshold: 'The target', cycles: 'The number of cycles', period: 'The period', measure: 'What it counts', windowDays: 'The days for each customer', holdDays: 'The days held',
  minAmount: 'The smallest amount', usageLimits: 'A usage limit', maxCount: 'The number of times', maxAmount: 'The amount', posting: 'Posting', daysAfter: 'The days after',
  expiryDays: 'The expiry', narration: 'The statement line', reversalNarration: 'The reversal line', startAt: 'The start date', endAt: 'The end date', name: 'The name', slabs: 'The spend bands', from: 'A band start', to: 'A band end',
};
const say = (msg: string) =>
  msg.replace(/^([a-zA-Z]+(?:\[\d+\])?(?:\.[a-zA-Z]+(?:\[\d+\])?)+)\s/, (_, path: string) => {
    const last = path.split('.').pop()!.replace(/\[\d+\]/, '');
    return `${WORDS[last] ?? 'This value'} `;
  });

export function editIncentiveSection(tenantId: string, id: string, changes: FieldChange[], by = 'Campaign manager', dir = incentivesDir()): { ok: boolean; error?: string; incentive?: Incentive } {
  const tenant = resolveTenant(tenantId);
  if (!tenant?.incentives) return { ok: false, error: 'This bank has no offer menu.' };
  const menu = incentivesFor(tenant, dir);
  const cur = menu.find((i) => i.id === id);
  if (!cur) return { ok: false, error: 'That offer no longer exists.' };
  if (!Array.isArray(changes) || !changes.length) return { ok: false, error: 'Nothing changed.' };
  const agent = isAgent(cur);
  const allowed = [...(agent ? SPEC_PATHS : FLAT_PATHS), BOTH];
  const bad = changes.find((c) => typeof c?.path !== 'string' || !allowed.some((r) => r.test(c.path)));
  if (bad) return { ok: false, error: `That field can't be changed here (${String(bad?.path)}).` };

  const draft = JSON.parse(JSON.stringify(cur)) as Incentive & Record<string, unknown>;
  for (const c of changes) setPath(draft as unknown as Record<string, unknown>, c.path, c.value);

  let next: Incentive;
  if (agent) {
    const spec = draft.spec as Record<string, any>;
    const v = validateSpec(spec) as { errors: string[] };
    if (v.errors.length) return { ok: false, error: say(v.errors[0]) };
    const capKey = spec.outcomeType === 'CASHBACK' ? 'maxAmount' : 'maxPoints';
    const hasCaps = (spec.usageLimits ?? []).some((u: Record<string, unknown>) => Number(u?.[capKey]) > 0);
    let derived: Partial<Incentive>;
    try {
      derived = specToIncentive(
        {
          spec,
          details: { customerLine: draft.offerLine, terms: draft.terms, earnsOn: cur.trigger?.category, ...(cur.budgetCap ? { budgetCap: cur.budgetCap } : {}), ...(hasCaps ? {} : { maxCostPerCustomer: cur.maxCostPerCustomer }) },
          incentiveId: id,
        } as never,
        tenant,
        cur.chatId ?? '',
        cur.kind === 'cvp' ? 'cvp' : 'offer',
      );
    } catch (e) {
      return { ok: false, error: say((e as Error).message.replace(/^Not saved: /, '')) };
    }
    const keepFromDerived = ['label', 'size', 'mechanic', 'trigger', 'costType', 'cost', 'maxCostPerCustomer', 'unmatchedCriteria', 'validFrom', 'validTo', 'startsOn', 'joinBy', 'offerLine', 'terms'] as const;
    next = { ...cur, spec } as Incentive;
    for (const k of keepFromDerived) (next as unknown as Record<string, unknown>)[k] = (derived as Record<string, unknown>)[k];
    if (!derived.joinBy) delete (next as Partial<Incentive>).joinBy;
  } else {
    next = draft;
  }
  const { incentive, problems } = checkIncentive(next, signalsFor(tenant));
  if (!incentive) return { ok: false, error: problems[0] ?? 'It did not pass the checks.' };
  const now = new Date().toISOString();
  const saved: Incentive = JSON.parse(JSON.stringify({ ...next, ...incentive, spec: next.spec, status: cur.status, kind: cur.kind, chatId: cur.chatId, madeBy: cur.madeBy, approvedAt: cur.approvedAt, approvedBy: cur.approvedBy, replaces: cur.replaces, updatedAt: now, updatedBy: by }));
  // The version before, kept (no undo screen yet).
  const hist = join(dir, 'history', tenantId.replace(/[^\w-]/g, ''));
  mkdirSync(hist, { recursive: true });
  appendFileSync(join(hist, `${id.replace(/[^\w-]/g, '')}.jsonl`), JSON.stringify({ at: now, by, changes: changes.map((c) => c.path), before: cur }) + '\n');
  writeMenu(tenantId, menu.map((i) => (i.id === id ? saved : i)), dir);
  return { ok: true, incentive: saved };
}
