// The Overview of a live offer or benefit (Nimit, 2026-12-02): the same shapes as a journey's. Headline numbers, a funnel
// split by group (the journey or campaign that gave an offer; the card a benefit is earned on), a by-group table,
// trends, and a short picture of the setup that opens the Setup tab. Fixed code from GET /api/incentives/overview
// (server/incentiveOverview.ts). A draft has no Overview: it opens on its setup.
import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { load, peek } from '../swr';
import { LineChart } from '../v2/Charts';
import { GroupTable, StageFunnel, Tiles, fmtCount, fmtInr, fmtPct, type FunnelStage } from '../v2/overviewParts';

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
}

const fmt = (v: number | null, unit: 'count' | '%' | '₹') => (unit === '%' ? fmtPct(v) : unit === '₹' ? fmtInr(v) : fmtCount(v));
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function IncentiveOverview({ id, tenantId, setup, onOpenSetup }: { id: string; tenantId: string; setup: React.ReactNode; onOpenSetup: () => void }) {
  const path = `/api/incentives/overview?id=${encodeURIComponent(id)}&tenantId=${encodeURIComponent(tenantId)}`;
  const [data, setData] = useState<Data | null>(() => peek<Data>(path) ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // The last numbers at once when coming back; fresh ones replace them if they changed (swr.ts).
    const l = load<Data & { error?: string }>(
      path,
      (d) => (d.error ? setError(String(d.error)) : (setError(null), setData(d))),
      () => setError('Could not load the results.'),
    );
    if (!l.cached) setData(null);
    return l.cancel;
  }, [path]);
  const groups = (data?.groups ?? []).map((g) => ({ id: g.id, name: g.name }));
  return (
    <div className="ov-inline">
      {error && <div className="ov-note bad">{error}</div>}
      {!data && !error && <div className="ov-note">Loading…</div>}
      {data?.mode === 'none' && <div className="ov-note">{data.note}</div>}
      {data?.mode === 'actual' && (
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
      <section className="ov-sec">
        <div className="ov-design-head">
          <h2>The setup</h2>
          <button className="ov-link" onClick={onOpenSetup}>
            Open the setup <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
        <div
          className="ov-setup"
          role="button"
          tabIndex={0}
          aria-label="Open the setup"
          onClick={onOpenSetup}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            onOpenSetup();
          }}
        >
          {setup}
        </div>
      </section>
    </div>
  );
}
