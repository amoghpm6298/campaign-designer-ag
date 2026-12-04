// The Flows page and the Campaigns page: every flow (always on) or one-time
// campaign for this bank as a card, and the way to start a new one. One
// component, filtered by kind. Opening a card loads its campaign and its chat from the
// server, exactly as it was left.
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, FlaskConical, LayoutList, Plus, Repeat, X } from 'lucide-react';
import { ProductPicker } from '../ProductPicker';
import { fetchLogos, scopeNames, type LogoView } from './api';
import type { KnowledgeBase, Tenant } from '../types';
import { DesignerV2, loadChat, type Stored } from './DesignerV2';
import { IntentModal, LOOK } from './IntentModal';
import { DashboardsSection } from '../analyst/Dashboards';
import '../offers.css';

import { INTENTS, intentLabel, type CampaignIntent, type IntentChoice } from './intent';
import { KIND_LABEL, KIND_PLURAL, type CampaignKind } from './kind';
import { load, peek } from '../swr';
import './v2.css';
import '../cards.css';

export interface CampaignSummary {
  sessionId: string;
  tenantId: string;
  name: string;
  ask: string;
  built: boolean;
  buckets: number;
  messages: number;
  membership: 'one-time' | 'recurring' | null;
  refresh?: string;
  version: number;
  updatedAt: string;
  submitted?: { at: string; by: string; startDate?: string; endDate?: string };
  schedule?: { startDate: string; endDate?: string } | null;
  state: CampaignState;
  /** Flow (always on) or campaign (one-time). */
  kind?: CampaignKind;
  /** Which card logos it is for; null = not decided yet. */
  scope?: { logos: string[] } | { all: true } | null;
  /** A flow converted from a campaign. */
  origin?: { fromId: string; fromName: string };
  /** A campaign that became flows. */
  convertedTo?: { toId: string; toName: string }[];
  /** What it is for; campaigns from before intents read as "other". */
  intent?: CampaignIntent;
  /** In experiment mode: a control group or an A/B test (2026-12-02). Cleared by rolling it out to everyone. */
  testing?: boolean;
}

export type CampaignState = 'draft' | 'scheduled' | 'active' | 'ended' | 'stopped';
/** The states each kind can be in, in order. A flow never ends by itself; it is live until stopped. */
export const STATES_BY_KIND: Record<CampaignKind, { key: CampaignState; label: string; hint: string }[]> = {
  flow: [
    { key: 'draft', label: 'Draft', hint: 'Not live yet' },
    { key: 'scheduled', label: 'Scheduled', hint: 'Goes live on its start date' },
    { key: 'active', label: 'Live', hint: 'Running: new customers join as they become eligible' },
    { key: 'stopped', label: 'Stopped', hint: 'Was live and has been stopped' },
  ],
  campaign: [
    { key: 'draft', label: 'Draft', hint: 'Not submitted yet' },
    { key: 'scheduled', label: 'Scheduled', hint: 'Submitted, before its start date' },
    { key: 'active', label: 'Active', hint: 'Submitted, between its dates' },
    { key: 'ended', label: 'Ended', hint: 'Submitted, after its end date' },
  ],
};
/** Every state, for pages that show both kinds. */
export const STATES = [...STATES_BY_KIND.campaign, STATES_BY_KIND.flow[3]];
// No year for a date this year (Nimit, 2026-12-03: one-line footers, "From 28 Nov · weekly").
const day = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`);
  return t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(t.getUTCFullYear() === new Date().getUTCFullYear() ? {} : { year: 'numeric' }), timeZone: 'UTC' });
};

const ago = (iso: string) => {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};

/**
 * The Journeys or Campaigns page. Items in experiment mode stay on their own page, marked with a flask and found with
 * the Testing filter (Nimit, 2026-12-02: no separate Experiments page, "so the mental model doesn't change").
 */
export function CampaignsHome({ tenant, kind, onOpen, onCreate }: { tenant: Tenant; kind: CampaignKind; onOpen: (id: string) => void; onCreate: (choice: IntentChoice) => void }) {
  const noun = KIND_LABEL[kind].toLowerCase();
  const states = STATES_BY_KIND[kind];
  // "New flow" / "New campaign" first asks what it is for.
  const [choosing, setChoosing] = useState<false | { brief?: string }>(false);
  const [list, setList] = useState<CampaignSummary[] | null>(() => peek<{ campaigns?: CampaignSummary[] }>(`/api/campaigns?tenantId=${encodeURIComponent(tenant.tenantId)}`)?.campaigns?.filter((c) => (c.kind ?? 'campaign') === kind) ?? null);
  const [filter, setFilter] = useState<CampaignState | 'all' | 'testing'>('all');
  // Tapping a card's intent tab shows only that intent; tapping it again shows all.
  const [intentFilter, setIntentFilter] = useState<CampaignIntent | null>(null);
  // Tapping a card's scope chip shows only that card logo; tapping it again shows all.
  const [logoFilter, setLogoFilter] = useState<string | null>(null);
  const [logos, setLogos] = useState<LogoView[]>([]);
  // Group by use case (Nimit, 2026-12-02): off by default, so no use-case label on any card; on, the cards fall into
  // sections headed by their use case. Remembered in this browser.
  const groupKey = `cd.groupByUseCase.${kind}`;
  const [grouped, setGrouped] = useState<boolean>(() => {
    try {
      return localStorage.getItem(groupKey) === '1';
    } catch {
      return false;
    }
  });
  const toggleGrouped = () =>
    setGrouped((g) => {
      try {
        localStorage.setItem(groupKey, g ? '0' : '1');
      } catch {
        /* private window: still works for this visit */
      }
      return !g;
    });
  /** The page shows the latest 6; "See all" shows every one, with the filters. */
  const [all, setAll] = useState(false);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    // The page's agent started designing one: show it.
    const made = () => setReloads((n) => n + 1);
    window.addEventListener('agent:made', made);
    return () => window.removeEventListener('agent:made', made);
  }, []);
  useEffect(() => {
    fetchLogos(tenant.tenantId).then(setLogos).catch(() => setLogos([]));
  }, [tenant.tenantId]);
  const toggleLogo = (id: string) => setLogoFilter((cur) => (cur === id ? null : id));
  useEffect(() => {
    // Draws the last list at once when coming back; the fresh one replaces it if it changed (swr.ts).
    const l = load<{ campaigns?: CampaignSummary[] }>(
      `/api/campaigns?tenantId=${encodeURIComponent(tenant.tenantId)}`,
      (d) => setList((d.campaigns ?? []).filter((c) => (c.kind ?? 'campaign') === kind)),
      () => setList([]),
    );
    if (!l.cached) setList(null);
    return l.cancel;
  }, [tenant.tenantId, kind, reloads]);

  // Every item with the use-case filter applied (the Product dropdown counts within it).
  const byIntent = (list ?? []).filter((c) => !intentFilter || (c.intent ?? 'other') === intentFilter);
  const inIntent = byIntent
    // A logo filter keeps items scoped to that logo, and those for all cards.
    .filter((c) => !logoFilter || !c.scope || 'all' in c.scope || c.scope.logos.includes(logoFilter));
  // The use case being filtered on, as a chip with × (only while it is on). The product is the dropdown.
  const pills = intentFilter && (() => {
    const { Icon } = LOOK[intentFilter];
    return (
      <button className="fb-chip" onClick={() => setIntentFilter(null)} title="Show every use case" aria-label={`Showing ${intentLabel(intentFilter, kind)} only. Clear.`}>
        <Icon size={12} aria-hidden="true" /> {intentLabel(intentFilter, kind)} <X size={12} aria-hidden="true" />
      </button>
    );
  })();
  // One Product dropdown, products grouped by type (the same as Benefits and Offers).
  const LINE_NAMES: [string, string][] = [['credit_card', 'Credit cards'], ['savings', 'Savings accounts'], ['debit_card', 'Debit cards']];
  const productSelect = (
    <ProductPicker
      value={logoFilter ?? 'all'}
      onChange={(v) => setLogoFilter(v === 'all' ? null : v)}
      allCount={byIntent.length}
      groups={LINE_NAMES.filter(([l]) => logos.some((x) => (x.line ?? 'credit_card') === l)).map(([l, title]) => ({
        title,
        // Counted the way the filter works: items for that product, plus those for all products.
        items: logos
          .filter((x) => (x.line ?? 'credit_card') === l && x.status !== 'retired')
          .map((x) => ({ id: x.logo_id, label: scopeNames({ logos: [x.logo_id] }, logos)?.[0] ?? x.name, count: byIntent.filter((c) => !c.scope || 'all' in c.scope || c.scope.logos.includes(x.logo_id)).length })),
      }))}
    />
  );
  const filtering = !!(intentFilter || logoFilter);
  return (
    <div className="cv-home">
      {choosing && (
        <IntentModal
          tenantId={tenant.tenantId}
          kind={kind}
          initialBrief={choosing.brief}
          onClose={() => setChoosing(false)}
          onPick={(c) => {
            setChoosing(false);
            onCreate({ ...c, kind });
          }}
        />
      )}
      <header className="cv-home-head">
        <div>
          <h1 className="cv-home-title">
            {/* Plain, like Benefits / CVP (Nimit, 2026-12-03: no star). */}
            {KIND_PLURAL[kind]}
          </h1>
          {/* What this page is for, in one line: flows are what's proven; campaigns are where ideas are tried. */}
          <p className="cv-home-why">
            {kind === 'flow'
              ? 'Always-on engagement journeys, running every day. A new one can test itself first, then roll out to everyone.'
              : 'One-time pushes, to make the most of a season or event, or to test a new idea that can become a journey later.'}
          </p>
          <p>
            {tenant.displayName}
            {list ? ` · ${list.length} ${noun}${list.length === 1 ? '' : 's'}` : ''}
          </p>
        </div>
        <button className="cv-btn cv-home-new hf-cta" onClick={() => setChoosing({})}>
          <Plus size={15} /> New {noun}
        </button>
      </header>

      {list === null ? (
        <div className="cv-home-empty">Loading {noun}s…</div>
      ) : list.length === 0 ? (
        <div className="cv-home-empty">
          <b>No {noun}s yet</b>
          <p>
            {kind === 'flow'
              ? 'A journey runs all the time: say who should join and what they should do, and the designer builds it.'
              : 'A campaign is a one-time push between two dates: say what you want customers to do, and the designer builds it.'}
          </p>
          <button className="cv-btn cv-home-new hf-cta" onClick={() => setChoosing({})}>
            <Plus size={15} /> Create your first {noun}
          </button>
        </div>
      ) : (
        // One view (Nimit, 2026-12-02): the status tabs always show, with any use-case or product filter as a chip
        // with × beside them. "All" with no filter shows the latest 6 and "See all" opens the rest in place.
        (() => {
          const shown = inIntent.filter((c) => filter === 'all' || (filter === 'testing' ? !!c.testing : c.state === filter)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          const capped = !all && filter === 'all' && !filtering && shown.length > 6;
          return (
            <>
              {/* One filter bar, the same on Benefits, Offers, Journeys and Campaigns (Nimit, 2026-12-02): status on the
                  left (a status with nothing in it is left out unless selected; tapping a selected one resets to All),
                  the use-case chip and the Product dropdown on the right. */}
              <div className="fb-bar">
                <div className="cv-states fb-states" role="tablist">
                  <button role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
                    All <span>{inIntent.length}</span>
                  </button>
                  {states.map((st) => {
                    const n = inIntent.filter((c) => c.state === st.key).length;
                    if (!n && filter !== st.key) return null;
                    return (
                      <button key={st.key} role="tab" title={st.hint} aria-selected={filter === st.key} className={`st-${st.key}${filter === st.key ? ' on' : ''}`} onClick={() => setFilter((f) => (f === st.key ? 'all' : st.key))}>
                        {st.label} <span>{n}</span>
                      </button>
                    );
                  })}
                  {(inIntent.some((c) => c.testing) || filter === 'testing') && (
                    <button role="tab" title="In experiment mode: a control group or an A/B test" aria-selected={filter === 'testing'} className={`st-testing${filter === 'testing' ? ' on' : ''}`} onClick={() => setFilter((f) => (f === 'testing' ? 'all' : 'testing'))}>
                      <FlaskConical size={13} aria-hidden="true" /> Testing <span>{inIntent.filter((c) => c.testing).length}</span>
                    </button>
                  )}
                </div>
                <div className="fb-right">
                  {pills}
                  <button className={`fb-toggle${grouped ? ' on' : ''}`} aria-pressed={grouped} onClick={toggleGrouped} title={grouped ? 'Show one list' : 'Split the list into sections by use case'}>
                    <LayoutList size={13} aria-hidden="true" /> Group by use case
                  </button>
                  {productSelect}
                </div>
              </div>
              {grouped ? (
                // One section per use case, in the order the new-item popup lists them, Custom last; all items, no "See all".
                // "Custom" (other) last: it is the catch-all.
                [...INTENTS.map((x) => x.key).filter((k) => k !== 'other'), 'other' as CampaignIntent]
                  .map((k) => {
                    const items = shown.filter((c) => ((c.intent ?? 'other') as CampaignIntent) === k);
                    if (!items.length) return null;
                    const { Icon } = LOOK[k] ?? LOOK.other;
                    return (
                      <section key={k} className="cc-sec">
                        <h2 className="cc-sec-h">
                          <Icon size={15} aria-hidden="true" /> {intentLabel(k, kind)} <span>{items.length}</span>
                        </h2>
                        <div className="cv-grid cc-grid se-grid">
                          {items.map((c) => (
                            <CampaignCard key={c.sessionId} c={c} kind={kind} onOpen={onOpen} logos={logos} onLogo={toggleLogo} logoOn={logoFilter} />
                          ))}
                        </div>
                      </section>
                    );
                  })
              ) : (
                <div className="cv-grid cc-grid se-grid">
                  {(capped ? shown.slice(0, 6) : shown).map((c) => (
                    <CampaignCard key={c.sessionId} c={c} kind={kind} onOpen={onOpen} logos={logos} onLogo={toggleLogo} logoOn={logoFilter} />
                  ))}
                </div>
              )}
              {!shown.length && <div className="cv-home-empty small">No {noun}s here.</div>}
              {/* Expands in place, and collapses back (Nimit, 2026-12-04); the dashboards stay below either way. */}
              {!grouped && filter === 'all' && !filtering && shown.length > 6 && (
                <div className="pg-see-all">
                  <button aria-expanded={all} onClick={() => setAll(!all)}>
                    {all ? (
                      <>
                        See less <ChevronUp size={15} aria-hidden="true" />
                      </>
                    ) : (
                      <>
                        See all {shown.length} {noun}s <ChevronDown size={15} aria-hidden="true" />
                      </>
                    )}
                  </button>
                </div>
              )}
            </>
          );
        })()
      )}
      {list && tenant.warehouseAccess && <DashboardsSection tenantId={tenant.tenantId} tab={kind === 'flow' ? 'flows' : 'campaigns'} />}
    </div>
  );
}

/** Loads a campaign's chat from the server, then opens it. */
export function CampaignView({ knowledge, tenant, sessionId, onBack }: { knowledge: KnowledgeBase; tenant: Tenant; sessionId: string; onBack: () => void }) {
  // Opens at once on the chat kept from the last visit (swr.ts); if the saved chat turns out different, it reopens on that.
  const path = `/api/campaign/chat?sessionId=${encodeURIComponent(sessionId)}`;
  const [initial, setInitial] = useState<{ chat: Stored | null; n: number } | undefined>(() => {
    const kept = peek<{ chat?: Stored | null }>(path);
    return kept?.chat ? { chat: kept.chat, n: 0 } : undefined;
  });
  useEffect(() => {
    let live = true;
    const kept = peek<{ chat?: Stored | null }>(path)?.chat ?? null;
    const keptJson = kept ? JSON.stringify(kept) : null;
    setInitial(kept ? { chat: kept, n: 0 } : undefined);
    loadChat(sessionId).then((c) => {
      if (!live) return;
      if (keptJson && c && JSON.stringify(c) === keptJson) return;
      setInitial((cur) => ({ chat: c, n: (cur?.n ?? 0) + 1 }));
    });
    return () => {
      live = false;
    };
  }, [sessionId, path]);
  if (initial === undefined) return <div className="cv-home-empty">Opening…</div>;
  return <DesignerV2 key={`${sessionId}:${initial.n}`} knowledge={knowledge} tenant={tenant} sessionId={sessionId} initial={initial.chat} onBack={onBack} />;
}

/**
 * One flow or campaign, in the same compact card as a Benefits / CVP item (Nimit, 2026-12-02): name and status on one
 * line, the brief in two lines, the products as small chips (each taps to filter), then dates and the last edit in a
 * footer. The use case is a tab on the card's top edge, at the left.
 */
function CampaignCard({ c, kind, onOpen, logos, onLogo, logoOn }: { c: CampaignSummary; kind: CampaignKind; onOpen: (id: string) => void; logos: LogoView[]; onLogo: (id: string) => void; logoOn: string | null }) {
  // A chip inside the card's button: a filter of its own, so it stops the card opening.
  const tap = (fn: () => void) => ({
    role: 'button' as const,
    tabIndex: 0,
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      fn();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      fn();
    },
  });
  const when =
    kind === 'flow'
      ? c.schedule
        ? `${c.state === 'active' ? 'Live since' : c.state === 'scheduled' ? 'Starts' : 'From'} ${day(c.schedule.startDate)}`
        : 'Start date not set'
      : c.schedule?.endDate
        ? `${day(c.schedule.startDate)} → ${day(c.schedule.endDate)}`
        : 'Dates not set';
  return (
    <button className={`cc-card se-card st-${c.state}`} onClick={() => onOpen(c.sessionId)}>
      {/* No use-case label on the card (Nimit, 2026-12-02): "Group by use case" makes it a section header instead. */}
      <span className="cc-head se-head">
        {/* One line, "…" when long, the full name on hover (Nimit, 2026-12-02: cards of even height). */}
        <b className="cc-name se-name" title={c.name}>
          {c.name}
        </b>
        {/* The testing flask beside the status, out of the name (Nimit, 2026-12-03): one pill style on every page. */}
        <span className="se-tags">
          {c.testing && (
            <span className="cc-flask" title="Testing: a control group or an A/B test. Roll it out to everyone from its menu once it has proved itself." aria-label="Testing" role="img">
              <FlaskConical size={14} aria-hidden="true" />
            </span>
          )}
          <span className={`se-pill ${c.state === 'active' ? 'live' : c.state}`}>{STATES_BY_KIND[kind].find((x) => x.key === c.state)?.label ?? c.state}</span>
        </span>
      </span>
      {/* Always there (two lines), so every card in a row is the same height. */}
      <span className="cc-line">{c.ask}</span>
      {/* No lineage on cards (Nimit, 2026-12-02): journeys and campaigns are independent items. */}
      <span className="cc-chips">
        {c.scope &&
          ('all' in c.scope ? (
            <span className="cc-product">All products</span>
          ) : (
            // The first product and "+N more" (Nimit, 2026-12-02: every name on the card was too noisy). The one being
            // filtered on, if any, comes first; the rest are named on hover.
            (() => {
              const ids = logoOn && c.scope.logos.includes(logoOn) ? [logoOn, ...c.scope.logos.filter((x) => x !== logoOn)] : c.scope.logos;
              const [first, ...rest] = ids;
              const name = (id: string) => scopeNames({ logos: [id] }, logos)?.[0] ?? id;
              return (
                <>
                  {first && (
                    <span className={`cc-product tap${logoOn === first ? ' on' : ''}`} title={logoOn === first ? 'Show every product' : 'Show only this product'} {...tap(() => onLogo(first))}>
                      {name(first)}
                    </span>
                  )}
                  {rest.length > 0 && (
                    <span className="cc-product cc-more" title={rest.map(name).join(', ')}>
                      +{rest.length} more
                    </span>
                  )}
                </>
              );
            })()
          ))}
      </span>
      {/* One line (Nimit, 2026-12-03): when it runs on the left, truncating; its age on the right. */}
      <span className="cc-foot se-foot">
        <span className={`se-foot-main${c.schedule ? '' : ' unset'}`}>
          {when}
          {kind === 'flow' && (
            <span title={`New customers join ${c.refresh ?? 'weekly'}`}>
              {' · '}
              <Repeat size={11} aria-hidden="true" /> {c.refresh ?? 'weekly'}
            </span>
          )}
        </span>
        <span className="se-foot-side">Edited {ago(c.updatedAt)}</span>
      </span>
    </button>
  );
}
