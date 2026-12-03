// What a submitted journey or campaign opens on (Nimit, 2026-12-02/03). One page, one rhythm: every section is a title,
// one line saying what it shows, then white cards, all on the same left edge as the tabs.
//   About            what it is: the brief, goal, products, dates, who joins, the groups
//   Results          the headline numbers
//   Funnel           joined → converted, each bar split by group; then each group against its control group
//   Trends           two lines over time
//   Custom analytics the designer's own charts for this item's questions
// Fixed code; the numbers come from GET /api/campaign/overview (server/itemOverview.ts).
import { useEffect, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { LineChart } from './Charts';
import { AnalyticsPanel } from './AnalyticsView';
import { GroupTable, StageFunnel, Tiles, fmtCount, fmtInr, fmtPct, type FunnelStage, type Tile } from './overviewParts';
import { scopeNames, type LogoView } from './api';
import type { CampaignKind } from './kind';
import { load, peek } from '../swr';
import type { CampaignObject } from './types';

interface Overview {
  mode: 'actual' | 'none';
  window?: { from: string; to: string };
  headline: { joined: number; heldBack: number; converted: number; rate: number | null; uplift: number | null; spend: number | null };
  funnel: FunnelStage[];
  buckets: { id: string; name: string; joined: number; converted: number; rate: number | null; control?: { joined: number; converted: number; rate: number | null } }[];
  trends?: { title: string; unit: string; rows: Record<string, string | number>[] }[];
  note?: string;
  incentives?: { budgetCap: number | null; rows: { id: string; label: string; kind: 'offer' | 'benefit'; given: number; earned: number; pending: number; posted: number; clawback: number }[] };
}

const day = (d: string, year = false) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;

function Section({ title, sub, children }: { title: string; sub?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="pg-sec">
      <header className="pg-sec-head">
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </header>
      {children}
    </section>
  );
}

/** What it is, before any number: the brief and the facts that frame the results. */
function About({ c, kind, logos }: { c: CampaignObject; kind: CampaignKind; logos: LogoView[] }) {
  const journey = kind === 'flow';
  const products = !c.scope ? 'Not set' : 'all' in c.scope ? 'All products' : (scopeNames(c.scope, logos) ?? []).join(', ');
  const s = c.schedule;
  const when = !s ? 'Not scheduled' : journey ? `Live from ${day(s.startDate, true)}, until stopped` : s.endDate ? `${day(s.startDate)} to ${day(s.endDate, true)} · ${daysBetween(s.startDate, s.endDate)} days` : `From ${day(s.startDate, true)}`;
  const e = c.entry;
  const joins =
    e?.kind === 'event'
      ? `The moment it happens: ${e.eventType}`
      : journey
        ? `New customers who qualify, checked ${c.membership?.refresh ?? 'weekly'}`
        : 'Everyone eligible on the start date';
  const groups = `${c.buckets.length} group${c.buckets.length === 1 ? '' : 's'}${c.everyoneElse?.approach === 'journey' ? ' + everyone else' : ''}`;
  const facts: [string, React.ReactNode][] = [
    ['Goal', c.goalLine || c.goal?.eventType || 'Not set'],
    ['Products', products],
    [journey ? 'Running' : 'Dates', when],
    ['Who joins', joins],
    [
      'Groups',
      <>
        {groups}
        {c.testing && (
          <span className="pg-testing">
            <FlaskConical size={12} aria-hidden="true" /> Testing
          </span>
        )}
      </>,
    ],
  ];
  return (
    <div className="pg-card pg-about">
      {c.description && <p className="pg-about-brief">{c.description}</p>}
      <dl className="pg-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function OverviewView(props: { sessionId: string; tenantId: string; kind: CampaignKind; busy: boolean; onAsk: () => void; campaign: CampaignObject | null; logos: LogoView[] }) {
  const path = `/api/campaign/overview?sessionId=${encodeURIComponent(props.sessionId)}&tenantId=${encodeURIComponent(props.tenantId)}`;
  const [data, setData] = useState<Overview | null>(() => peek<Overview>(path) ?? null);
  const [error, setError] = useState<string | null>(null);
  const noun = props.kind === 'flow' ? 'journey' : 'campaign';
  useEffect(() => {
    // The last numbers at once when coming back; fresh ones replace them if they changed (swr.ts).
    const l = load<Overview & { error?: string }>(
      path,
      (d) => (d.error ? setError(String(d.error)) : (setError(null), setData(d))),
      () => setError('Could not load the results.'),
    );
    if (!l.cached) setData(null);
    return l.cancel;
  }, [path]);

  const h = data?.headline;
  const tiles: Tile[] = h
    ? [
        { label: 'joined', value: fmtCount(h.joined), sub: h.heldBack ? `incl. ${fmtCount(h.heldBack)} held back` : undefined },
        { label: 'converted', value: fmtCount(h.converted) },
        { label: 'conversion rate', value: fmtPct(h.rate) },
        ...(h.uplift != null ? [{ label: 'vs control group', value: `${h.uplift > 0 ? '+' : ''}${h.uplift.toLocaleString('en-IN', { maximumFractionDigits: 1 })} pts`, tone: h.uplift > 0 ? ('good' as const) : h.uplift < 0 ? ('bad' as const) : undefined }] : []),
        ...(h.spend != null ? [{ label: 'spent on offers', value: fmtInr(h.spend) }] : []),
      ]
    : [];
  const groups = (data?.buckets ?? []).map((b) => ({ id: b.id, name: b.name }));
  const hasControl = (data?.buckets ?? []).some((b) => b.control);

  return (
    <div className="pg-body">
      {props.campaign && (
        <Section title={`About this ${noun}`}>
          <About c={props.campaign} kind={props.kind} logos={props.logos} />
        </Section>
      )}

      <Section title="Results" sub={data?.window ? `Actual results, ${day(data.window.from)} to ${day(data.window.to, true)}.` : undefined}>
        {error && <div className="pg-card pg-empty bad">{error}</div>}
        {!data && !error && <div className="pg-card pg-empty">Loading the results…</div>}
        {data?.mode === 'none' && <div className="pg-card pg-empty">{data.note ?? 'Results start once it is live.'}</div>}
        {data?.mode === 'actual' && <Tiles tiles={tiles} />}
      </Section>

      {data?.mode === 'actual' && (
        <>
          <Section title="Funnel" sub={`The people messaged, at each stage, split by group.${hasControl ? ' The control group gets no messages; it is in the table.' : ''}`}>
            <StageFunnel stages={data.funnel} groups={groups} />
            <GroupTable
              groups={groups}
              head={['Group', 'Joined', 'Converted', 'Rate', ...(hasControl ? ['Control rate', 'vs control'] : [])]}
              rows={data.buckets.map((b) => ({
                id: b.id,
                name: b.name,
                cells: [
                  fmtCount(b.joined),
                  fmtCount(b.converted),
                  fmtPct(b.rate),
                  ...(hasControl
                    ? [b.control ? fmtPct(b.control.rate) : '—', b.control && b.rate != null && b.control.rate != null ? `${b.rate - b.control.rate > 0 ? '+' : ''}${(Math.round((b.rate - b.control.rate) * 10) / 10).toLocaleString('en-IN')} pts` : '—']
                    : []),
                ],
              }))}
            />
          </Section>

          {!!data.trends?.length && (
            <Section title="Trends" sub={props.kind === 'flow' ? 'Week by week, from the day each customer joined.' : 'Week by week through the campaign.'}>
              <div className="pg-grid2">
                {data.trends.map((t) => (
                  <div key={t.title} className="pg-card pg-chart">
                    <h3>{t.title}</h3>
                    {t.rows.length > 1 ? <LineChart rows={t.rows} unit={t.unit === '%' ? '%' : undefined} height={180} /> : <p className="pg-muted">Not enough weeks yet to draw a line.</p>}
                  </div>
                ))}
              </div>
            </Section>
          )}
        </>
      )}

      {/* What its offers have done and cost, against its budget: zeros until it is live (the tracking shows from day one). */}
      {data?.incentives && (
        <Section title={`Offers and benefits in this ${noun}`} sub={`What each offer its messages carry has been given, earned and cost through this ${noun}${data.incentives.budgetCap ? ', against its budget' : ''}.`}>
          {(() => {
            const inc = data.incentives!;
            const used = inc.rows.reduce((t, r) => t + r.pending + r.posted, 0);
            return (
              <>
                {inc.budgetCap ? (
                  <div className="pg-card pg-budget">
                    <div className="pg-budget-top">
                      <b>{fmtInr(used)}</b> of {fmtInr(inc.budgetCap)} budget used
                      <span>{fmtInr(Math.max(0, inc.budgetCap - used))} left</span>
                    </div>
                    <div className="bo-meter" role="img" aria-label={`${fmtInr(used)} of ${fmtInr(inc.budgetCap)} used`}>
                      <i className="mine" style={{ width: `${Math.min(100, (100 * used) / inc.budgetCap)}%` }} />
                    </div>
                  </div>
                ) : null}
                <GroupTable
                  groups={inc.rows.map((r) => ({ id: r.id }))}
                  head={['Offer', 'Given', 'Earned', 'Pending', 'Posted', 'Clawed back']}
                  rows={inc.rows.map((r) => ({
                    id: r.id,
                    name: `${r.label}${r.kind === 'benefit' ? ' (benefit: mentioned)' : ''}`,
                    cells: r.kind === 'benefit' ? ['—', '—', '—', '—', '—'] : [fmtCount(r.given), fmtCount(r.earned), fmtInr(r.pending), fmtInr(r.posted), fmtInr(r.clawback)],
                  }))}
                />
                {data.mode !== 'actual' && <p className="pg-note-sm">Zeros until it goes live: each offer is tracked from the day a customer is given it.</p>}
              </>
            );
          })()}
        </Section>
      )}

      <Section title={`Custom ${noun} analytics`} sub={`Charts the designer built for this ${noun}'s own questions, from the bank's data. Everything above is the same for every ${noun}.`}>
        <div className="pg-custom">
          <AnalyticsPanel sessionId={props.sessionId} tenantId={props.tenantId} kind={props.kind} busy={props.busy} onAsk={props.onAsk} />
        </div>
      </Section>
    </div>
  );
}
