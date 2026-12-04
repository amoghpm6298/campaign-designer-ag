// Events: the bank's event library (Nimit, 2026-12-02). What customers do that the bank tells us about, beyond
// account-level data: app activity, applications, support, replies, offers viewed, and card and debit card
// transactions. Journeys and campaigns start on them, use them as goals and wait for them. One tab per group, each
// event with what it means, its attributes, and how many arrived in the last 30 days. Changes go through the page's
// agent (live, with undo), like the other Operations pages.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppWindow, ArrowLeftRight, CreditCard, FileText, HeartHandshake, Headset, Lock, Sparkles, Wallet, Layers, Map as MapIcon, MessageSquareReply, Tag, Zap, Braces, Check, Copy, X, type LucideIcon } from 'lucide-react';
import { getFresh, peek } from './swr';
import type { Tenant } from './types';

interface EventAttribute {
  name: string;
  type: 'text' | 'number' | 'yes/no';
  values?: string[];
  unit?: string;
}
interface EventView {
  key: string;
  name: string;
  category: string;
  description: string;
  fires?: string;
  useFor?: string;
  attributes: EventAttribute[];
  status?: 'retired';
  stats: { last30: number; customers30: number; lastAt: string | null } | null;
}

const GROUP_ICON: Record<string, LucideIcon> = {
  'App Events': AppWindow,
  'Application Events': FileText,
  'Service Events': Headset,
  'Message Events': MessageSquareReply,
  'Offer Events': Tag,
  'Journey Events': MapIcon,
  'Transaction Events': ArrowLeftRight,
  'Debit Card Events': ArrowLeftRight,
  'Card Events': CreditCard,
  'Payment Events': Wallet,
  'Security Events': Lock,
  'Engagement Events': Sparkles,
  'Life Events': HeartHandshake,
};
const groupLabel = (c: string) => c.replace(/ Events$/, '');
const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function EventsView({ tenant }: { tenant: Tenant | null }) {
  const [data, setData] = useState<{ asOf: string | null; events: EventView[] } | null>(() => (tenant ? (peek(`/api/events?tenantId=${encodeURIComponent(tenant.tenantId)}`) ?? null) : null));
  const [tab, setTab] = useState<string>('all');
  // The four biggest groups show; the rest behind "+N more" (Nimit, 2026-12-02: 14 chips were too many).
  const [jsonOf, setJsonOf] = useState<EventView | null>(null);
  const [allGroups, setAllGroups] = useState(false);
  useEffect(() => {
    if (!tenant) return;
    const path = `/api/events?tenantId=${encodeURIComponent(tenant.tenantId)}`;
    const load = () =>
      getFresh<{ asOf: string | null; events: EventView[] }>(path)
        .then(setData)
        .catch(() => setData((cur) => cur ?? { asOf: null, events: [] }));
    // The list shown last time at once (swr.ts); the fresh one replaces it.
    setData(peek(path) ?? null);
    void load();
    // The page's agent added or changed an event: show it.
    const made = (e: Event) => (e as CustomEvent<{ tab: string }>).detail?.tab === 'events' && void load();
    window.addEventListener('agent:made', made);
    return () => window.removeEventListener('agent:made', made);
  }, [tenant]);
  const groups = useMemo(() => {
    const n = (g: string) => (data?.events ?? []).filter((e) => e.category === g).length;
    return [...new Set((data?.events ?? []).map((e) => e.category))].sort((a, b) => n(b) - n(a));
  }, [data]);
  const SHOWN = 4;
  const visible = allGroups ? groups : [...groups.slice(0, SHOWN), ...(groups.indexOf(tab) >= SHOWN ? [tab] : [])];
  if (!tenant) return null;
  const shown = (data?.events ?? []).filter((e) => tab === 'all' || e.category === tab);
  return (
    <div className="cd-page">
      {/* Header and tabs stay on screen while the page scrolls (Nimit, 2026-12-03) */}
      <div className="pg-sticky">
      <div className="cd-page-head">
        <div>
          <h1>Trigger Events</h1>
          {/* One short line, like the other pages (Nimit, 2026-12-04); the counts' window moves to its hover. */}
          <p className="cd-lede" title={data?.asOf ? `Counts are for the 30 days to ${fmtDate(data.asOf)}.` : undefined}>
            Real-time or batched events, for any benefit, offer, journey or campaign to use.
          </p>
        </div>
      </div>
      {data && !!data.events.length && (
        <div className="lg-tabs ev-tabs" role="tablist" aria-label="Event group">
          <button role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>
            <Layers size={15} aria-hidden="true" /> All <span>{data.events.length}</span>
          </button>
          {visible.map((g) => {
            const Icon = GROUP_ICON[g] ?? Zap;
            return (
              <button key={g} role="tab" aria-selected={tab === g} className={tab === g ? 'on' : ''} onClick={() => setTab((t) => (t === g ? 'all' : g))}>
                <Icon size={15} aria-hidden="true" /> {groupLabel(g)} <span>{data.events.filter((e) => e.category === g).length}</span>
              </button>
            );
          })}
          {groups.length > SHOWN && (
            <button className="ev-more" aria-expanded={allGroups} onClick={() => setAllGroups((v) => !v)}>
              {allGroups ? 'Show fewer' : `+${groups.length - visible.length} more`}
            </button>
          )}
        </div>
      )}
      </div>
      {data === null && <div className="of-empty">Loading events…</div>}
      {data && !data.events.length && <div className="of-empty">No events for this bank yet. Ask the agent to add the first one.</div>}
      {!!shown.length && (
        <section className="og-sec" role="tabpanel">
          <div className="lg-grid">
            {shown.map((e) => (
              <article key={e.key} className={`lg-card ev-card${e.status === 'retired' ? ' retired' : ''}`}>
                <header>
                  <span className="lg-tier">
                    {groupLabel(e.category)}
                    {e.status === 'retired' && <span className="lg-retired">Retired</span>}
                  </span>
                  <b>{e.name}</b>
                </header>
                <div className="lg-counts">
                  {e.stats ? (
                    <>
                      <span>
                        <b>{e.stats.last30.toLocaleString('en-IN')}</b> in 30 days
                      </span>
                      <span>
                        <b>{e.stats.customers30.toLocaleString('en-IN')}</b> customers
                      </span>
                    </>
                  ) : (
                    <span className="ev-none">None received yet</span>
                  )}
                </div>
                <p className="ev-desc">{e.description}</p>
                {e.useFor && (
                  <p className="ev-use">
                    <b>Use it to</b> {e.useFor}
                  </p>
                )}
                <dl>
                  {e.fires && (
                    <>
                      <dt>Fires</dt>
                      <dd>{e.fires}</dd>
                    </>
                  )}
                  <dt>Attributes</dt>
                  <dd>
                    {e.attributes.length ? (
                      <span className="ev-attrs">
                        {e.attributes.map((a) => (
                          <span key={a.name} className="ev-attr" title={a.values?.length ? a.values.join(' · ') : undefined}>
                            {a.name}
                            <i>{a.values?.length ? (a.values.length <= 3 ? a.values.join(' · ') : `${a.values.length} values`) : a.type === 'number' ? a.unit ?? 'number' : a.type}</i>
                          </span>
                        ))}
                      </span>
                    ) : (
                      'None'
                    )}
                  </dd>
                  {e.stats?.lastAt && (
                    <>
                      <dt>Last received</dt>
                      <dd>{fmtDate(e.stats.lastAt)}</dd>
                    </>
                  )}
                </dl>
                <button className="ev-json-btn" onClick={() => setJsonOf(e)}>
                  <Braces size={13} aria-hidden="true" /> View JSON
                </button>
              </article>
            ))}
          </div>
        </section>
      )}
      {jsonOf && <EventJson e={jsonOf} onClose={() => setJsonOf(null)} />}
    </div>
  );
}

/**
 * The event as the bank sends it (Nimit, 2026-12-03: "show the JSON structure of the event"): an example payload and
 * its schema, both made from the event's attributes, so they can never drift from the library. This is the shape we
 * ask the bank's systems to send; the transport (stream or file) does not change it.
 */
/** The attribute's key in the payload: its name in snake_case ("pre-approved amount" → pre_approved_amount). */
const keyOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const exampleOf = (a: EventAttribute): string | number | boolean => {
  if (a.values?.length) return a.values[0];
  if (a.type === 'yes/no') return true;
  if (a.type === 'number') return a.unit === '₹' ? 5000 : a.unit === '%' ? 25 : a.unit === 'months' ? 3 : a.unit === 'days' ? 30 : a.unit === 'minutes' ? 15 : 1;
  return `example ${a.name}`;
};
function eventPayload(e: EventView) {
  return {
    event: e.key,
    name: e.name,
    category: e.category,
    customer_id: 'CUST-0001234',
    occurred_at: '2026-12-03T10:15:00+05:30',
    attributes: Object.fromEntries(e.attributes.map((a) => [keyOf(a.name), exampleOf(a)])),
  };
}
function eventSchema(e: EventView) {
  return {
    type: 'object',
    required: ['event', 'customer_id', 'occurred_at', 'attributes'],
    properties: {
      event: { type: 'string', const: e.key },
      name: { type: 'string', const: e.name },
      category: { type: 'string', const: e.category },
      customer_id: { type: 'string', description: "The bank's customer id" },
      occurred_at: { type: 'string', format: 'date-time', description: 'When it happened, with the time zone' },
      attributes: {
        type: 'object',
        properties: Object.fromEntries(
          e.attributes.map((a) => [
            keyOf(a.name),
            {
              title: a.name,
              type: a.type === 'number' ? 'number' : a.type === 'yes/no' ? 'boolean' : 'string',
              ...(a.values?.length ? { enum: a.values } : {}),
              ...(a.unit ? { unit: a.unit } : {}),
            },
          ]),
        ),
      },
    },
  };
}
function EventJson({ e, onClose }: { e: EventView; onClose: () => void }) {
  const [view, setView] = useState<'example' | 'schema'>('example');
  const [copied, setCopied] = useState(false);
  const text = JSON.stringify(view === 'example' ? eventPayload(e) : eventSchema(e), null, 2);
  useEffect(() => {
    const k = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="im-back kn-back" onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      <div className="ev-json" role="dialog" aria-modal="true" aria-label={`${e.name} as JSON`}>
        <header>
          <div>
            <h2>{e.name}</h2>
            <p>What the bank's systems send for this event.</p>
          </div>
          <button className="ev-json-x" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="ev-json-bar">
          <span className="ev-json-tabs" role="tablist">
            {(['example', 'schema'] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => (setView(v), setCopied(false))}>
                {v === 'example' ? 'Example' : 'Schema'}
              </button>
            ))}
          </span>
          <button
            className="ev-json-copy"
            onClick={() => {
              void navigator.clipboard?.writeText(text).then(() => setCopied(true));
            }}
          >
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <pre className="ev-json-code">{text}</pre>
      </div>
    </div>,
    document.body,
  );
}
