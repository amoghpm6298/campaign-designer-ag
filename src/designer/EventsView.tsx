// Events: the bank's event library (Nimit, 2026-12-02). What customers do that the bank tells us about, beyond
// account-level data: app activity, applications, support, replies, offers viewed, and card and debit card
// transactions. Journeys and campaigns start on them, use them as goals and wait for them. One tab per group, each
// event with what it means, its attributes, and how many arrived in the last 30 days. Changes go through the page's
// agent (live, with undo), like the other Operations pages.
import { useEffect, useMemo, useState } from 'react';
import { AppWindow, ArrowLeftRight, CreditCard, FileText, HeartHandshake, Headset, Lock, Sparkles, Wallet, Layers, Map as MapIcon, MessageSquareReply, Tag, Zap, type LucideIcon } from 'lucide-react';
import { apiUrl } from './api';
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
  const [data, setData] = useState<{ asOf: string | null; events: EventView[] } | null>(null);
  const [tab, setTab] = useState<string>('all');
  // The four biggest groups show; the rest behind "+N more" (Nimit, 2026-12-02: 14 chips were too many).
  const [allGroups, setAllGroups] = useState(false);
  useEffect(() => {
    if (!tenant) return;
    const load = () =>
      fetch(apiUrl(`/api/events?tenantId=${encodeURIComponent(tenant.tenantId)}`))
        .then((r) => r.json())
        .then(setData)
        .catch(() => setData({ asOf: null, events: [] }));
    setData(null);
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
      <div className="cd-page-head">
        <div>
          <h1>Events</h1>
          {data?.asOf && <p className="ev-asof">Counts are for the 30 days to {fmtDate(data.asOf)}.</p>}
        </div>
      </div>
      {data === null && <div className="of-empty">Loading events…</div>}
      {data && !data.events.length && <div className="of-empty">No events for this bank yet. Ask the agent to add the first one.</div>}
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
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
