// One CVP or offer, in full: modelled on the Hyperface dashboard's offer page (basic details, eligibility criteria,
// offer calculation), plus what this app adds: the line the customer reads, the cost to the bank, and the flows and
// campaigns that use it. A draft is approved here, and only here: Approve and go live is the one way to live.
import '../cards.css';
import { setUrl, urlParam } from '../route';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, Megaphone, MessageSquare, MoreHorizontal, Pencil, Route, X } from 'lucide-react';
import { SectionEditor, sectionFields } from './SectionEditor';
import { SHOWN_LABEL, statusOf } from './status';
import { apiUrl } from '../api';
import { AppPreview } from './AppPreview';
import { DisplayEditor } from './DisplayEditor';
import { LANE, offerSetup, type SetupValue } from '../../data/offerSetup';
import { ItemBudget } from '../ItemBudget';
import { fmtDate } from '../time';
import { IncentiveOverview } from './IncentiveOverview';
import type { Offer, UsedIn } from '../OffersView';

/** One value in the Setup: text, chips, an Allowed / Denied rule, a slab table, a colour, a link or the image. */
function Value({ v }: { v: SetupValue }) {
  switch (v.kind) {
    case 'text':
      return <span>{v.text}</span>;
    case 'list':
      return (
        <ul className="od-points">
          {v.items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      );
    case 'chips':
      return (
        <span className="od-chips">
          {v.chips.map((c) => (
            <span key={c} className="od-chip">
              {c}
            </span>
          ))}
        </span>
      );
    case 'rule':
      return (
        <span className="od-rule">
          <span>{v.subject}</span>
          {v.verb && <span className="od-verb">{v.verb}</span>}
          {v.chips.map((c) => (
            <span key={c} className="od-chip">
              {c}
            </span>
          ))}
          {v.tag && <span className={`od-tag ${v.tag}`}>{v.tag === 'allowed' ? 'Allowed' : 'Denied'}</span>}
        </span>
      );
    case 'slabs':
      return (
        <table className="od-slabs">
          <tbody>
            {v.rows.map((r) => (
              <tr key={r.range}>
                <td>{r.range}</td>
                <td>{r.reward}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case 'color':
      return (
        <span className="od-color">
          <span style={{ background: v.hex }} aria-hidden="true" /> {v.hex}
        </span>
      );
    case 'link':
      return (
        <a href={v.href} target="_blank" rel="noreferrer">
          {v.text}
        </a>
      );
    case 'image':
      return v.url ? <img className="od-img" src={apiUrl(v.url)} alt="The offer's banner" /> : <span className="od-muted">Not made yet</span>;
  }
}

/** A value that needs the full width of its card: long text, rules, lists, tables, images. */
const wide = (v: SetupValue) => (v.kind === 'text' ? v.text.length > 48 : v.kind !== 'color' && v.kind !== 'link');

export const laneOf = (o: Offer) => (o.spec?.offerType ? LANE[o.spec.offerType as string] ?? null : null);

/** "1 live journey, 1 draft campaign": by state and kind, so a draft isn't read as running (Nimit, 2026-12-03). */
function usedInWords(items: { kind: string; state: string }[]): string {
  if (!items.length) return 'Not used yet';
  const word: Record<string, string> = { active: 'live', scheduled: 'scheduled', draft: 'draft', ended: 'ended', stopped: 'stopped' };
  const counts = new Map<string, number>();
  for (const i of items) {
    const k = `${word[i.state] ?? i.state} ${i.kind === 'flow' ? 'journey' : 'campaign'}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ');
}

const STATE_WORD: Record<string, string> = { active: 'Live', scheduled: 'Scheduled', draft: 'Draft', ended: 'Ended', stopped: 'Stopped', paused: 'Paused' };

/** Journeys and campaigns that give this item, as a table in two sections (Nimit, 2026-12-04). */
function UsedInTable({ rows, onOpen }: { rows: UsedIn[]; onOpen: (u: UsedIn) => void }) {
  const sections: [string, UsedIn[]][] = [
    ['Journeys', rows.filter((u) => u.kind === 'flow')],
    ['Campaigns', rows.filter((u) => u.kind !== 'flow')],
  ];
  return (
    <div className="od-ut-wrap">
      {sections
        .filter(([, list]) => list.length)
        .map(([title, list]) => (
          <section key={title} className="od-ut-sec">
            <h3>
              {title} <span>{list.length}</span>
            </h3>
            <table className="od-ut">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Who gets it</th>
                  <th>{title === 'Journeys' ? 'Live from' : 'Dates'}</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {list.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <button className="od-link" onClick={() => onOpen(u)}>
                        {u.name}
                      </button>
                    </td>
                    <td className="od-ut-who">{u.groups?.length ? u.groups.join(', ') : '—'}</td>
                    <td className="od-ut-date">{u.startDate ? (u.endDate && u.kind !== 'flow' ? `${fmtDate(u.startDate)} to ${fmtDate(u.endDate)}` : fmtDate(u.startDate)) : 'Not set'}</td>
                    <td>
                      <span className={`od-ut-state ${u.state}`}>{STATE_WORD[u.state] ?? u.state}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
    </div>
  );
}

export function OfferDetail(props: {
  offer: Offer;
  /** The bank, for the Overview's results. */
  tenantId: string;
  bankName: string;
  cards: string[];
  costText: string;
  usedIn: UsedIn[];
  replaces: Offer | null;
  ruleText: (c: { attribute?: string; operator?: string; value?: string }) => string;
  onBack: () => void;
  onApprove: () => Promise<string | null>;
  onEdit: () => void;
  onPause: () => void;
  onResume: () => void;
  onContinueChat: () => void;
  onOpenItem: (id: string, kind: string) => void;
  /** Reload the offer after its display was written. */
  onChanged?: () => void;
  /** Opens the Journeys or Campaigns agent, full page, with this ask written in its box. */
  onCompose?: (kind: 'flow' | 'campaign', text: string) => void;
}) {
  const o = props.offer;
  const [approving, setApproving] = useState(false);
  // Overview (how it is doing) or Setup (its terms). A draft has only its setup: no stats (Nimit, 2026-12-02).
  const hasOverview = o.status !== 'draft';
  // Overview or Setup, in the address (?panel=setup) so a refresh or a link keeps it; a tab switch replaces the entry.
  const [tab, setTabState] = useState<'overview' | 'setup'>(() => (urlParam('panel') === 'setup' ? 'setup' : 'overview'));
  const setTab = (t: 'overview' | 'setup') => {
    setTabState(t);
    setUrl({ panel: t === 'overview' ? null : t });
  };
  const showSetup = !hasOverview || tab === 'setup';
  const [err, setErr] = useState<string | null>(null);
  const lane = laneOf(o);
  // Everything the Setup shows comes from the translation layer (src/data/offerSetup.ts).
  const setup = offerSetup(o, { bankName: props.bankName, cards: props.cards, costText: props.costText, ruleText: props.ruleText, fmtDate: (iso) => fmtDate(iso) });
  const [menu, setMenu] = useState(false);
  // What it is, before any number (the About on a journey's Overview): read from the same translation layer as Setup.
  const basicText = (label: string) => {
    for (const st of setup.steps) for (const g of st.groups) for (const r of g.rows) if (r.label === label && r.value.kind === 'text') return r.value.text;
    return null;
  };
  const [usedOpen, setUsedOpen] = useState(false);
  // What the Journeys or Campaigns agent is asked, written for the person to finish or send as it is.
  const composeText = (kind: 'flow' | 'campaign') => {
    const what = kind === 'flow' ? 'an always-on journey' : 'a campaign';
    const cards = props.cards.join(', ') || 'all cards';
    return o.kind === 'cvp'
      ? `Draft ${what} that gets more ${cards} holders using the benefit "${o.label}" (id ${o.id}): ${o.offerLine} Who it should reach: `
      : `Draft ${what} that gives the offer "${o.label}" (id ${o.id}) to the customers it suits best: ${o.offerLine} Who it should reach: `;
  };
  const [editing, setEditing] = useState(false);
  /** Which Setup section is open in its Edit window (basics, terms, or a Set-up group title). */
  const [section, setSection] = useState<string | null>(null);
  // The bank's own words for these (Nimit, 2026-12-04): Construct, Capping, Duration, Trigger.
  const aboutFacts: [string, ReactNode][] = [
    // Smart Engage's own estimate for budgets, not an engine field (the engine's caps are in Setup › Capping).
    ['Construct', props.costText || 'Not set'],
    ['Capping', o.maxCostPerCustomer > 0 ? `₹${Math.round(o.maxCostPerCustomer).toLocaleString('en-IN')} a customer` : 'Not set'],
    ['Cards', props.cards.join(', ') || 'All cards'],
    ['Duration', `${fmtDate(o.validFrom)} to ${fmtDate(o.validTo)}`],
    ...(basicText('Trigger') ? [['Trigger', basicText('Trigger')!] as [string, string]] : []),
    // The first journey or campaign by name, as a link; the rest in a window (Nimit, 2026-12-04).
    [
      'Used in',
      props.usedIn.length ? (
        <span className="od-usedin">
          <button className="od-link" onClick={() => props.onOpenItem(props.usedIn[0].id, props.usedIn[0].kind)} title={`Open this ${props.usedIn[0].kind === 'flow' ? 'journey' : 'campaign'}`}>
            {props.usedIn[0].name}
          </button>
          {props.usedIn.length > 1 && (
            <button className="od-link more" onClick={() => setUsedOpen(true)}>
              +{props.usedIn.length - 1} more
            </button>
          )}
        </span>
      ) : (
        usedInWords(props.usedIn)
      ),
    ],
  ];
  const [writing, setWriting] = useState<'content' | 'image' | 'logo' | null>(null);
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const writeDisplay = async (what: { content?: boolean; image?: boolean; logo?: boolean }) => {
    setWriting(what.content ? 'content' : what.image ? 'image' : 'logo');
    setWriteErr(null);
    const r = await fetch(apiUrl('/api/incentives/display'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: props.tenantId, id: o.id, ...what }) })
      .then((x) => x.json())
      .catch(() => ({ ok: false, error: 'Could not reach the server.' }));
    setWriting(null);
    if (!r.ok) setWriteErr(String(r.error ?? 'Not written.'));
    else if (r.imageError) setWriteErr(`Not drawn: ${r.imageError}`);
    props.onChanged?.();
  };

  const approve = async () => {
    setApproving(true);
    setErr(await props.onApprove());
    setApproving(false);
  };

  // On Setup the floating bar sits under the form's column only, never over the app preview (Nimit, 2026-12-04), so the
  // phone can run to the bottom of the window. Measured from the steps column; Overview keeps the full width.
  const stepsRef = useRef<HTMLDivElement | null>(null);
  const [dockBox, setDockBox] = useState<{ left: number; width: number; maxWidth: string } | null>(null);
  useEffect(() => {
    const el = stepsRef.current;
    if (!el || !showSetup) return setDockBox(null);
    const page = el.closest('.od-shell') as HTMLElement | null;
    const measure = () => {
      if (!page) return;
      const a = el.getBoundingClientRect();
      const b = page.getBoundingClientRect();
      setDockBox({ left: Math.round(a.left - b.left), width: Math.round(a.width), maxWidth: 'none' });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (page) ro.observe(page);
    return () => ro.disconnect();
  }, [showSetup]);

  // The pinned header's height, so the app preview pins just below it instead of sliding under it (Nimit, 2026-12-03).
  const [topH, setTopH] = useState(0);
  const topRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = topRef.current;
    if (!el || !hasOverview) return setTopH(0);
    const ro = new ResizeObserver(() => setTopH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasOverview]);

  return (
    <div className="od-shell">
    <div className="cd-page od" style={{ ['--od-top-h' as string]: `${topH}px` }}>
      {/* Breadcrumb, title and tabs stay on screen while the page scrolls (Nimit, 2026-12-03). A draft's header is
          tall (its line, Approve, the note), so it scrolls as before. */}
      <div ref={topRef} className={hasOverview ? 'od-top' : undefined}>
      <nav className="od-crumbs" aria-label="Breadcrumb">
        <button onClick={props.onBack}>
          <ChevronLeft aria-hidden="true" /> {o.kind === 'cvp' ? 'Benefits / CVP' : 'Offers'}
        </button>
        <span>/</span>
        <span>{o.label}</span>
      </nav>

      <div className="od-head">
        <div className="od-title-row">
          <h1>{o.label}</h1>
          {/* The same status pill as the cards (src/designer/cards.css). */}
          <span className={`se-pill ${statusOf(o)}`}>{SHOWN_LABEL[statusOf(o)]}</span>
          {lane && <span className="of-type">{lane}</span>}
          {/* Edit and pause live in ⋯, as on a journey or campaign (Nimit, 2026-12-03). */}
          {hasOverview && (
            <div className="od-more">
              <button className="od-more-btn" aria-label="More actions" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
                <MoreHorizontal size={16} aria-hidden="true" />
              </button>
              {menu && (
                <div className="od-menu" role="menu" onMouseLeave={() => setMenu(false)}>
                  {o.chatId && (
                    <button role="menuitem" onClick={() => (setMenu(false), props.onContinueChat())}>
                      Continue in chat
                    </button>
                  )}
                  <button role="menuitem" onClick={() => (setMenu(false), props.onEdit())}>
                    Edit fields
                  </button>
                  {o.status === 'live' && (
                    <button role="menuitem" className="warn" onClick={() => (setMenu(false), props.onPause())}>
                      Pause
                    </button>
                  )}
                  {o.status === 'paused' && (
                    <button role="menuitem" onClick={() => (setMenu(false), props.onResume())}>
                      Resume
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {!hasOverview && <p className="od-line">“{o.offerLine}”</p>}
        {!hasOverview && (
        <div className="od-actions">
          {o.status === 'draft' && (
            <button className="od-approve" disabled={approving} onClick={approve}>
              {approving ? 'Approving…' : props.replaces ? `Approve and replace the live offer` : 'Approve and go live'}
            </button>
          )}
          {o.chatId && (
            <button className="od-btn" onClick={props.onContinueChat}>
              <MessageSquare aria-hidden="true" /> Continue in chat
            </button>
          )}
          <button className="od-btn" onClick={props.onEdit}>
            Edit fields
          </button>
          {o.status === 'live' && (
            <button className="od-btn warn" onClick={props.onPause}>
              Pause
            </button>
          )}
          {o.status === 'paused' && (
            <button className="od-btn" onClick={props.onResume}>
              Resume
            </button>
          )}
        </div>
        )}
        {o.status === 'draft' && (
          <div className="od-draft-note">
            {props.replaces ? (
              <>
                A change to the live offer <b>{props.replaces.label}</b>. That offer keeps running as it is until you approve this; then this replaces it, and journeys and campaigns that use it get the new version.
              </>
            ) : (
              <>This is a draft{o.madeBy === 'agent' ? ' from the offer agent' : ''}. Journeys and campaigns can't use it until you approve it.</>
            )}
          </div>
        )}
        {err && <div className="oa-error">{err}</div>}
      </div>

      {hasOverview && (
        <nav className="od-pgtabs" role="tablist" aria-label="View">
          <button role="tab" aria-selected={!showSetup} className={!showSetup ? 'on' : ''} onClick={() => setTab('overview')}>
            Overview
          </button>
          <button role="tab" aria-selected={showSetup} className={showSetup ? 'on' : ''} onClick={() => setTab('setup')}>
            Setup
          </button>
        </nav>
      )}
      </div>

      {!showSetup && (
        <IncentiveOverview
          id={o.id}
          tenantId={props.tenantId}
          name={o.label}
          debit={o.line === 'debit_card' || String(o.trigger?.action ?? '').startsWith('debit')}
          about={
            <section className="od-about-sec">
              <h2>About this {o.kind === 'cvp' ? 'benefit' : 'offer'}</h2>
              <div className="od-about">
                <p className="od-about-line">“{o.offerLine}”</p>
                <dl className="od-facts">
                  {aboutFacts.map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </section>
          }
        />
      )}

      {showSetup && (
        <>
        <div className="od-setup">
          <div className="od-steps" ref={stepsRef}>
            {setup.steps.map((step, n) => (
              <section key={step.key} className="od-step">
                <span className="od-step-mark" aria-hidden="true">
                  {n + 1}
                </span>
                <header className="od-step-head">
                  <h2>{step.title}</h2>
                  {/* One Edit: the whole section in a window, with the AI buttons beside each field (Nimit, 2026-12-04). */}
                  {step.key === 'display' && (
                    <button className="od-btn sm" onClick={() => setEditing(true)}>
                      <Pencil size={13} aria-hidden="true" /> Edit
                    </button>
                  )}
                  {/* Every other section: its own Edit window, saved straight onto the item (Nimit, 2026-12-04). */}
                  {(step.key === 'basics' || step.key === 'terms') && sectionFields(step.key, o as never) && (
                    <button className="od-btn sm" onClick={() => setSection(step.key)}>
                      <Pencil size={13} aria-hidden="true" /> Edit
                    </button>
                  )}
                </header>
                {step.key === 'display' && writeErr && <p className="od-warn">{writeErr}</p>}
                {step.groups.map((g, gi) => (
                  <div key={gi} className="od-group">
                    {g.title && (
                      <div className="od-group-head">
                        <h3>{g.title}</h3>
                        {step.key === 'setup' && sectionFields(g.title, o as never) && (
                          <button className="od-group-edit" onClick={() => setSection(g.title)} aria-label={`Edit ${g.title.toLowerCase()}`}>
                            <Pencil size={12} aria-hidden="true" /> Edit
                          </button>
                        )}
                      </div>
                    )}
                    {g.rows.length ? (
                      <dl className="od-rows">
                        {g.rows.map((r, ri) => (
                          <div key={ri} className={`od-row${wide(r.value) ? ' wide' : ''}`}>
                            <dt>{g.joiner === 'or' && ri > 0 && r.label.startsWith('Group') ? `or ${r.label}` : r.label}</dt>
                            <dd>
                              <Value v={r.value} />
                              {r.note && <span className="od-note">{r.note}</span>}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p className="od-muted">{g.empty ?? 'Nothing set.'}</p>
                    )}
                  </div>
                ))}
              </section>
            ))}
            <section className="od-step">
              <span className="od-step-mark" aria-hidden="true">
                {setup.steps.length + 1}
              </span>
              <header className="od-step-head">
                <h2>Budget</h2>
              </header>
              <ItemBudget tenantId={props.tenantId} id={o.id} editable noun={o.kind === 'cvp' ? 'benefit' : 'offer'} />
            </section>
            {/* In the left column with the other steps (Nimit, 2026-12-04), so the app preview stays pinned beside it. */}
            <section className="od-step od-used-step">
              <span className="od-step-mark" aria-hidden="true">
                {setup.steps.length + 2}
              </span>
                <header className="od-step-head">
                  <h2>Used in</h2>
                </header>
                {props.usedIn.length ? (
                  <UsedInTable rows={props.usedIn} onOpen={(u) => props.onOpenItem(u.id, u.kind)} />
                ) : (
                  // Empty, said plainly with the next step (Nimit, 2026-12-04), not a grey line under the heading.
                  <div className="od-used-empty">
                    <span className="od-used-empty-icon" aria-hidden="true">
                      <Route size={18} />
                    </span>
                    <div>
                      <b>{o.status === 'live' ? 'Not in any journey or campaign yet' : 'Not live yet'}</b>
                      <p>
                        {o.status === 'live'
                          ? `Nobody is being told about this ${o.kind === 'cvp' ? 'benefit' : 'offer'} yet. Use it in a journey, or create a campaign, to reach the customers it suits.`
                          : `Journeys and campaigns can use this ${o.kind === 'cvp' ? 'benefit' : 'offer'} once it is approved and live.`}
                      </p>
                    </div>
                    {o.status === 'live' && props.onCompose && (
                      <div className="od-used-empty-acts">
                        <button className="od-btn sm" onClick={() => props.onCompose!('flow', composeText('flow'))}>
                          <Route size={13} aria-hidden="true" /> Use in a journey
                        </button>
                        <button className="od-btn sm" onClick={() => props.onCompose!('campaign', composeText('campaign'))}>
                          <Megaphone size={13} aria-hidden="true" /> Create a campaign
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {o.updatedAt && (
                  <p className="od-muted">
                    Changed {fmtDate(o.updatedAt)}
                    {o.approvedAt ? ` · approved ${fmtDate(o.approvedAt)}${o.approvedBy ? ` by ${o.approvedBy}` : ''}` : ''}
                  </p>
                )}
              </section>

          </div>
          {/* No buttons under the preview (Nimit, 2026-12-04): what is missing is offered inside the preview itself; the
              rest is in the Display step's Edit window. */}
          <AppPreview
            d={setup.display}
            fill={{ busy: writing, writeCopy: () => void writeDisplay({ content: true }), makeBanner: () => void writeDisplay({ image: true }) }}
            actions={writeErr ? <p className="od-warn">{writeErr}</p> : undefined}
          />
        </div>
        </>
      )}
      {section && (
        <SectionEditor tenantId={props.tenantId} offer={o as never} section={section} onClose={() => setSection(null)} onSaved={() => props.onChanged?.()} />
      )}
      {editing && (
        <DisplayEditor
          tenantId={props.tenantId}
          id={o.id}
          noun={o.kind === 'cvp' ? 'benefit' : 'offer'}
          display={((o.spec as { display?: Record<string, unknown> } | undefined)?.display ?? {}) as Record<string, unknown>}
          onClose={() => setEditing(false)}
          onSaved={() => props.onChanged?.()}
        />
      )}
      {usedOpen &&
        createPortal(
        <div className="im-back de-back" onMouseDown={(e) => e.target === e.currentTarget && setUsedOpen(false)}>
          <div className="im od-used-modal" role="dialog" aria-modal="true" aria-labelledby="od-used-title">
            <header className="im-head">
              <h2 id="od-used-title">Used in {props.usedIn.length} journeys and campaigns</h2>
              <button className="fpm-x" onClick={() => setUsedOpen(false)} aria-label="Close">
                <X size={18} />
              </button>
            </header>
            <div className="im-body">
              <UsedInTable rows={props.usedIn} onOpen={(u) => (setUsedOpen(false), props.onOpenItem(u.id, u.kind))} />
            </div>
          </div>
        </div>,
          document.body,
        )}
    </div>
    {/* The next step once a benefit or offer is live: put it to work (Nimit, 2026-12-04). Pinned to the bottom of the
        page, whatever its length; opens that agent full page with the ask written, ready to send or add to. */}
    {o.status === 'live' && props.onCompose && (
      <div className="od-float-dock" style={dockBox ?? undefined}>
        <div className="od-float" role="region" aria-label="Boost engagement">
          <span className="od-float-txt">Boost engagement</span>
          <button className="od-float-btn" onClick={() => props.onCompose!('flow', composeText('flow'))}>
            <Route size={15} aria-hidden="true" /> Use in a journey
          </button>
          <button className="od-float-btn" onClick={() => props.onCompose!('campaign', composeText('campaign'))}>
            <Megaphone size={15} aria-hidden="true" /> Create a campaign
          </button>
        </div>
      </div>
    )}
    </div>
  );
}
