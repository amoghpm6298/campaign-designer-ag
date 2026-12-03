// The Overview of a live offer or benefit (Nimit, 2026-12-02): the same shapes as a journey's. Headline numbers, a funnel
// split by group (the journey or campaign that gave an offer; the card a benefit is earned on), a by-group table,
// trends, and a short picture of the setup that opens the Setup tab. Fixed code from GET /api/incentives/overview
// (server/incentiveOverview.ts). A draft has no Overview: it opens on its setup.
import { useEffect, useState } from 'react';
import { load, peek } from '../swr';
import { LineChart } from '../v2/Charts';
import { GroupTable, StageFunnel, Tiles, fmtCount, fmtInr, fmtPct, type FunnelStage } from '../v2/overviewParts';
import { BenefitSections, type BenefitData, type BenefitParams, type OfferData } from './BenefitSections';
import './benefit.css';

interface Data {
  mode: 'actual' | 'none';
  kind: 'offer' | 'benefit';
  window?: { from: string; to: string };
  tiles: { label: string; value: number | null; unit: 'count' | '%' | '₹' }[];
  funnel: FunnelStage[];
  groups: { id: string; name: string; cells: (number | null)[] }[];
  groupHead: string[];
  groupUnits: ('count' | '%' | '₹')[];
  trends?: { title: string; unit: string; rows: Record<string, string | number>[] }[];
  note?: string;
  benefit?: BenefitData | null;
  offer?: OfferData | null;
}

const fmt = (v: number | null, unit: 'count' | '%' | '₹') => (unit === '%' ? fmtPct(v) : unit === '₹' ? fmtInr(v) : fmtCount(v));
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function IncentiveOverview({ id, tenantId, about, name, debit = false }: { id: string; tenantId: string; about: React.ReactNode; name?: string; debit?: boolean }) {
  // A benefit's filters (period, daily or weekly, one product, communications): part of the request.
  const [params, setParams] = useState<BenefitParams>({ period: 'all', grain: 'week', product: '', comms: true });
  const path = `/api/incentives/overview?id=${encodeURIComponent(id)}&tenantId=${encodeURIComponent(tenantId)}${params.period !== 'all' ? `&period=${params.period}` : ''}${params.grain !== 'week' ? `&grain=${params.grain}` : ''}${params.product ? `&product=${encodeURIComponent(params.product)}` : ''}`;
  const [data, setData] = useState<Data | null>(() => peek<Data>(path) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  useEffect(() => {
    // The last numbers at once when coming back; fresh ones replace them if they changed (swr.ts).
    // A filter change keeps the charts on screen, marked as updating, until the new numbers arrive.
    setUpdating(true);
    const l = load<Data & { error?: string }>(
      path,
      (d) => (setUpdating(false), d.error ? setError(String(d.error)) : (setError(null), setData(d))),
      () => (setUpdating(false), setError('Could not load the results.')),
    );
    if (l.cached) setUpdating(false);
    return l.cancel;
  }, [path]);
  // A different offer or benefit starts empty.
  useEffect(() => setData(peek<Data>(path) ?? null), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = (data?.groups ?? []).map((g) => ({ id: g.id, name: g.name }));
  return (
    <div className="ov-inline">
      {/* What it is first, then the numbers (Nimit, 2026-12-03); the old setup block at the end repeated it. */}
      {about}
      {error && <div className="ov-note bad">{error}</div>}
      {!data && !error && <div className="ov-note">Loading…</div>}
      {data?.mode === 'none' && !data.offer && !data.benefit && <div className="ov-note">{data.note}</div>}
      {/* The sections always draw, empty until there is data: empty charts show the tracking is in place (Nimit). */}
      {(data?.benefit || data?.offer) && (
        <>
          {updating && <div className="bo-updating" role="status">Updating…</div>}
          <BenefitSections
            b={(data.offer ?? data.benefit)!}
            params={params}
            onParams={(p) => setParams((x) => ({ ...x, ...p }))}
            onNudge={(n) =>
              window.dispatchEvent(
                new CustomEvent('cv:new-journey', {
                  // A journey for the near-misses (DesignerShell opens it with this brief as its first message).
                  detail: {
                    intent: debit ? 'debit_usage' : 'usage',
                    brief: data.offer
                      ? `Nudge the ${n.toLocaleString('en-IN')} customers who were given the offer "${name ?? id}" and are 90–99% of the way to its ₹${data.offer.threshold.toLocaleString('en-IN')} target, so they reach it within its ${data.offer.cycleDays ?? 30} days.`
                      : `Nudge the ${n.toLocaleString('en-IN')} customers who are 90–99% of the way to the ₹${(data.benefit?.threshold ?? 0).toLocaleString('en-IN')} milestone of the benefit "${name ?? id}" ${data.benefit?.cycleDays === 90 ? 'this quarter' : 'in this window'}, so they reach it before it resets.`,
                  },
                }),
              )
            }
          />
          <section className="bo-sec">
            <h2>{data.kind === 'offer' ? (data.offer ? 'Split by journey or campaign' : 'Used in journeys and campaigns') : 'Split by product'}</h2>
            <p className="bo-sub">
              {data.kind === 'offer'
                ? data.offer
                  ? 'Who gave it, how many got it and earned it, and what it cost.'
                  : 'It is open to everyone eligible. Journeys and campaigns boost it: each one that uses it, the customers it messaged about it, and how many of them earned it after. A draft shows at zero until it goes live.'
                : 'Holders of the products it is on, and who earned it, split by product.'}
            </p>
            {(() => {
              // Empty: one row per giver (an offer) or product (a benefit), at zero, so the table shows what it tracks.
              const zeroRows = data.offer
                ? data.offer.givers.map((g) => ({ id: g.id, name: g.name }))
                : data.kind === 'offer'
                  ? []
                  : (data.benefit?.products ?? []).map((p) => ({ id: p.id, name: p.name }));
              const rows = data.groups.length ? data.groups : zeroRows.map((g) => ({ ...g, cells: [0, 0, null, 0] as (number | null)[] }));
              const gs = data.groups.length ? groups : zeroRows;
              const head = data.groupHead.length ? data.groupHead : data.kind === 'offer' ? (data.offer ? ['Given by', 'Given', 'Earned', 'Take-up', 'Cost'] : ['Journey or campaign', 'Messaged', 'Earned after', 'Take-up', 'Cost']) : ['Product', 'Holders', 'Earned', 'Share', 'Cost'];
              const units = (data.groupUnits.length ? data.groupUnits : ['count', 'count', '%', '₹']) as ('count' | '%' | '₹')[];
              const stages = data.funnel.length ? data.funnel : (data.offer ? ['Given', 'Earned'] : ['Hold the card', 'Earned']).map((name) => ({ name, total: 0, byBucket: Object.fromEntries(gs.map((g) => [g.id, 0])) }));
              return (
                <>
                  <StageFunnel stages={stages} groups={gs} />
                  {rows.length ? <GroupTable groups={gs} head={head} rows={rows.map((g) => ({ id: g.id, name: g.name, cells: g.cells.map((c, i) => fmt(c, units[i])) }))} /> : <p className="bo-note">No journey or campaign gives it yet.</p>}
                </>
              );
            })()}
          </section>
        </>
      )}
      {data?.mode === 'actual' && !data.benefit && !data.offer && (
        <>
          <div className="ov-kicker">
            <span className="ov-pill">Actual{data.window ? `, ${day(data.window.from)} to ${day(data.window.to)}` : ''}</span>
          </div>
          <Tiles tiles={data.tiles.map((t) => ({ label: t.label, value: fmt(t.value, t.unit) }))} />
          <section className="ov-sec">
            <h2>Funnel</h2>
            <p className="ov-sub">{data.kind === 'offer' ? 'At each stage, split by the journey or campaign that gave it.' : 'Holders of the cards it is on, and who earned it, split by card.'}</p>
            <StageFunnel stages={data.funnel} groups={groups} />
            <GroupTable groups={groups} head={data.groupHead} rows={data.groups.map((g) => ({ id: g.id, name: g.name, cells: g.cells.map((c, i) => fmt(c, data.groupUnits[i])) }))} />
          </section>
          {!!data.trends?.length && (
            <section className="ov-sec">
              <h2>Trends</h2>
              <div className="ov-trends">
                {data.trends.map((t) => (
                  <div key={t.title} className="ov-trend">
                    <b>{t.title}</b>
                    {t.rows.length > 1 ? <LineChart rows={t.rows} unit={t.unit === '₹' ? '₹' : undefined} height={170} /> : <p className="ov-sub">Not enough data yet to draw a line.</p>}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
