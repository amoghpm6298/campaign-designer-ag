// What a journey or campaign opens on (Nimit, 2026-12-02): is it working? Headline numbers, a funnel from joined to
// converted split by group, each group against its control group, weekly trends, the designer's own charts, and a small
// picture of the design that opens the full canvas. Fixed code; the numbers come from GET /api/campaign/overview
// (server/itemOverview.ts): actual results. Shown only once the item has been submitted; a draft opens on its design.
import { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight } from 'lucide-react';
import { apiUrl } from '../api';
import { LineChart } from './Charts';
import { AnalyticsPanel } from './AnalyticsView';
import { GroupTable, StageFunnel, Tiles, fmtCount, fmtInr, fmtPct, type FunnelStage, type Tile } from './overviewParts';
import type { CampaignKind } from './kind';

interface Overview {
  mode: 'actual' | 'none';
  window?: { from: string; to: string };
  headline: { joined: number; heldBack: number; converted: number; rate: number | null; uplift: number | null; spend: number | null };
  funnel: FunnelStage[];
  buckets: { id: string; name: string; joined: number; converted: number; rate: number | null; control?: { joined: number; converted: number; rate: number | null } }[];
  trends?: { title: string; unit: string; rows: Record<string, string | number>[] }[];
  note?: string;
}

const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function OverviewView(props: { sessionId: string; tenantId: string; kind: CampaignKind; busy: boolean; onAsk: () => void; onOpenDesign: () => void; design: React.ReactNode }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    let live = true;
    setData(null);
    fetch(apiUrl(`/api/campaign/overview?sessionId=${encodeURIComponent(props.sessionId)}&tenantId=${encodeURIComponent(props.tenantId)}`))
      .then((r) => r.json())
      .then((d) => live && (d.error ? setError(String(d.error)) : setData(d as Overview)))
      .catch(() => live && setError('Could not load the results.'));
    return () => {
      live = false;
    };
  }, [props.sessionId, props.tenantId, props.busy]);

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
    <div className="ov-page">
      {error && <div className="ov-note bad">{error}</div>}
      {!data && !error && <div className="ov-note">Loading…</div>}

      {data && data.mode === 'none' && <div className="ov-note">{data.note ?? 'Nothing to show yet.'}</div>}

      {data && data.mode !== 'none' && (
        <>
          <div className="ov-kicker">
            <span className="ov-pill">Actual{data.window ? `, ${day(data.window.from)} to ${day(data.window.to)}` : ''}</span>
          </div>
          <Tiles tiles={tiles} />

          <section className="ov-sec">
            <h2>Funnel</h2>
            <p className="ov-sub">The people messaged, at each stage, by group. The control group gets no messages; it is in the table below.</p>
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
          </section>

          <section className="ov-sec">
            <h2>Trends</h2>
            {data.trends?.length ? (
              <div className="ov-trends">
                {data.trends.map((t) => (
                  <div key={t.title} className="ov-trend">
                    <b>{t.title}</b>
                    {t.rows.length > 1 ? <LineChart rows={t.rows} unit={t.unit === '%' ? '%' : undefined} height={170} /> : <p className="ov-sub">Not enough weeks yet to draw a line.</p>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="ov-sub">Trends start once it is live.</p>
            )}
          </section>
        </>
      )}

      <section className="ov-sec">
        <button className="ov-more" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          {more ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />} More charts
          <span>The designer's own charts for this {props.kind === 'flow' ? 'journey' : 'campaign'}</span>
        </button>
        {more && <AnalyticsPanel sessionId={props.sessionId} tenantId={props.tenantId} kind={props.kind} busy={props.busy} onAsk={props.onAsk} />}
      </section>

      <section className="ov-sec">
        <div className="ov-design-head">
          <h2>The design</h2>
          <button className="ov-link" onClick={props.onOpenDesign}>
            Open the design <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
        {/* A panel, not a <button>: the canvas inside has buttons of its own. */}
        <div
          className="ov-design"
          role="button"
          tabIndex={0}
          aria-label="Open the design"
          onClick={props.onOpenDesign}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            props.onOpenDesign();
          }}
        >
          {props.design ?? <span className="ov-sub">The design appears here once the designer has built it.</span>}
        </div>
      </section>
    </div>
  );
}
