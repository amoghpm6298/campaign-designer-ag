// The Analytics tab of a flow or campaign: what the designer chose to measure
// (its KPI and charts, each with the question it answers and the SQL behind it),
// run by the app on the bank's data within the scope. Before launch these are
// the baseline: what the target looks like today and over the last 90 days.
// The designer writes the spec (set_analytics); code checks, runs and caches it
// (server/analytics.ts). Charts follow the dataviz rules: one hue, thin marks,
// a labelled latest value, hover for every point, and a table view.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, X } from 'lucide-react';
import { AgentStar } from '../analyst/AgentStar';
import { BarChart, LineChart, seriesName } from './Charts';
import { getFresh, load, peek } from '../swr';

export type ChartType = 'line' | 'bar' | 'funnel' | 'number';
export interface ChartSpec {
  id: string;
  title: string;
  question: string;
  type: ChartType;
  sql: string;
  unit?: '%' | 'count' | '₹';
  bucketId?: string;
  why?: string;
  /** What the value axis measures, in a few words. */
  yLabel?: string;
}
export interface ChartResult {
  rows: Record<string, unknown>[];
  error?: string;
}
export interface AnalyticsView {
  spec: { kpi: ChartSpec & { definition?: string; target?: number | null }; charts: ChartSpec[] } | null;
  results: Record<string, ChartResult>;
  ranAt?: string;
  dataAsOf?: string | null;
  error?: string;
  /** One line per chart saying what it shows, by chart id. */
  insights?: Record<string, string>;
}

const analyticsPath = (sessionId: string, tenantId: string, refresh = false) => `/api/campaign/analytics?${new URLSearchParams({ sessionId, tenantId, ...(refresh ? { refresh: '1' } : {}) })}`;
export async function fetchAnalytics(sessionId: string, tenantId: string, refresh = false): Promise<AnalyticsView> {
  try {
    return await getFresh<AnalyticsView>(analyticsPath(sessionId, tenantId, refresh));
  } catch {
    return { spec: null, results: {}, error: 'Could not reach the server.' };
  }
}

const fmt = (v: unknown, unit?: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '');
  if (unit === '%') return `${Math.round(n * 10) / 10}%`;
  if (unit === '₹') return `₹${Math.round(n).toLocaleString('en-IN')}`;
  return Math.round(n).toLocaleString('en-IN');
};
const wk = (iso: unknown) => {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

export function AnalyticsPanel({ sessionId, tenantId, kind, busy, onAsk }: { sessionId: string; tenantId: string; kind: 'flow' | 'campaign'; busy: boolean; onAsk: () => void }) {
  const [data, setData] = useState<AnalyticsView | null>(() => peek<AnalyticsView>(analyticsPath(sessionId, tenantId)) ?? null);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    // The last charts at once when coming back; fresh ones replace them if they changed (swr.ts).
    const l = load<AnalyticsView>(analyticsPath(sessionId, tenantId), setData, () => setData({ spec: null, results: {}, error: 'Could not reach the server.' }));
    if (!l.cached) setData(null);
    return l.cancel;
    // Re-read after the designer finishes a turn (it may have rewritten the analytics).
  }, [sessionId, tenantId, busy]);
  const refresh = async () => {
    setRefreshing(true);
    setData(await fetchAnalytics(sessionId, tenantId, true));
    setRefreshing(false);
  };
  if (!data) return <div className="an-empty">Working out the numbers…</div>;
  if (data.error && !data.spec) return <div className="an-empty">{data.error}</div>;
  if (!data.spec)
    return (
      <div className="an-empty">
        <b>No analytics yet</b>
        <p>The designer writes them when it builds this {kind}: the KPI and the charts that show whether its bet is working.</p>
        <button className="cv-btn primary" disabled={busy} onClick={onAsk}>
          <AgentStar size={14} /> Ask the designer for analytics
        </button>
      </div>
    );
  const { kpi, charts } = data.spec;
  return (
    <div className="an">
      <div className="an-head">
        <span className="an-badge" title="Nothing runs yet: these are worked out from the bank's data as it is today.">
          Baseline: before launch
        </span>
        <span className="an-asof">{data.dataAsOf ? `Bank data up to ${wk(data.dataAsOf)}` : ''}</span>
        <button className="cv-btn an-refresh" onClick={refresh} disabled={refreshing}>
          <RefreshCw size={13} /> {refreshing ? 'Running…' : 'Refresh'}
        </button>
      </div>
      <KpiTile spec={kpi} res={data.results[kpi.id]} insight={data.insights?.[kpi.id]} />
      <div className="an-grid">
        {charts.map((c) => (
          <ChartCard key={c.id} spec={c} res={data.results[c.id]} insight={data.insights?.[c.id]} />
        ))}
      </div>
    </div>
  );
}

function KpiTile({ spec, res, insight }: { spec: ChartSpec & { definition?: string; target?: number | null }; res?: ChartResult; insight?: string }) {
  const rows = res?.rows ?? [];
  const last = rows[rows.length - 1];
  return (
    <section className="an-kpi">
      <div className="an-kpi-text">
        <span className="an-kpi-h">Key result</span>
        <b className="an-kpi-title">{spec.title}</b>
        {spec.definition && <p className="an-kpi-def">{spec.definition}</p>}
        {insight && <Insight text={insight} />}
        {res?.error ? (
          <p className="an-err">{res.error}</p>
        ) : (
          <div className="an-kpi-num">
            <b>{last ? fmt(last.value, spec.unit) : '—'}</b>
            <span>latest week{last ? ` (to ${wk(last.week)})` : ''}</span>
            {spec.target != null && <span className="an-target">Target {fmt(spec.target, spec.unit)}</span>}
          </div>
        )}
      </div>
      {!res?.error && rows.length > 1 && <LineChart rows={rows} unit={spec.unit} target={spec.target ?? null} height={210} yLabel={spec.yLabel} />}
      <Behind spec={spec} rows={res?.error ? [] : rows} />
    </section>
  );
}

/** What a chart shows, in one checked sentence, above it. */
function Insight({ text }: { text: string }) {
  return (
    <p className="an-insight">
      <span>Insight</span>
      {text}
    </p>
  );
}

/** One chart. `compact`: a preview inside a clickable card, so no buttons of its own. */
/** One chart. `compact`: a preview inside a clickable card, so no buttons of its own. */
export function ChartCard({ spec, res, compact = false, insight }: { spec: ChartSpec; res?: ChartResult; compact?: boolean; insight?: string }) {
  const rows = res?.rows ?? [];
  // A long list of bars needs the room: it takes a whole row, so the cards beside it stay their own size.
  const tall = !res?.error && (spec.type === 'bar' || spec.type === 'funnel') && rows.length > 6;
  return (
    <article className={`an-card${tall ? ' tall' : ''}`}>
      <header>
        <b>{spec.title}</b>
        <span className="an-q">{spec.question}</span>
      </header>
      {insight && !compact && <Insight text={insight} />}
      {res?.error ? (
        <p className="an-err">{res.error}</p>
      ) : !rows.length ? (
        <p className="an-muted">No data for this yet.</p>
      ) : spec.type === 'line' ? (
        <LineChart rows={rows} unit={spec.unit} yLabel={spec.yLabel} />
      ) : spec.type === 'number' ? (
        <div className="an-number">{fmt(rows[0]?.value, spec.unit)}</div>
      ) : (
        <BarChart rows={rows} unit={spec.unit} labelKey={spec.type === 'funnel' ? 'step' : 'label'} valueKey={spec.type === 'funnel' ? 'count' : undefined} yLabel={spec.yLabel} />
      )}
      {!compact && (
        <footer>
          <Behind spec={spec} rows={res?.error ? [] : rows} />
        </footer>
      )}
    </article>
  );
}

type DetailTab = 'table' | 'sql' | 'why';

/** Table, SQL and "Why this chart": buttons that open the full-page view, so the chart in the card stays as it is. */
function Behind({ spec, rows }: { spec: ChartSpec; rows: Record<string, unknown>[] }) {
  const [open, setOpen] = useState<DetailTab | null>(null);
  return (
    <div className="an-behind">
      <span className="an-behind-btns">
        {!!rows.length && spec.type !== 'number' && (
          <button type="button" className="cv-tool-btn" onClick={() => setOpen('table')}>
            Table
          </button>
        )}
        <button type="button" className="cv-tool-btn" onClick={() => setOpen('sql')}>
          SQL
        </button>
        {spec.why && (
          <button type="button" className="cv-tool-btn" onClick={() => setOpen('why')}>
            Why this chart
          </button>
        )}
      </span>
      {open && <ChartDetails spec={spec} rows={rows} tab={open} onTab={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** A chart's data, SQL and reasoning over the whole page, to read in full. */
function ChartDetails({ spec, rows, tab, onTab, onClose }: { spec: ChartSpec; rows: Record<string, unknown>[]; tab: DetailTab; onTab: (t: DetailTab) => void; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const tabs: [DetailTab, string][] = [
    ...(rows.length && spec.type !== 'number' ? [['table', `Table (${rows.length} rows)`] as [DetailTab, string]] : []),
    ['sql', 'SQL'],
    ...(spec.why ? [['why', 'Why this chart'] as [DetailTab, string]] : []),
  ];
  return createPortal(
    <div className="ch-modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ch-modal" role="dialog" aria-modal="true" aria-label={spec.title}>
        <header className="ch-modal-head">
          <div>
            <h2>{spec.title}</h2>
            {spec.question && <p>{spec.question}</p>}
          </div>
          <button type="button" className="fpm-x" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="ch-modal-tabs" role="tablist">
          {tabs.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => onTab(k)}>
              {label}
            </button>
          ))}
        </div>
        <div className="ch-modal-body">
          {tab === 'table' && <DataTable rows={rows} unit={spec.unit} />}
          {tab === 'sql' && <pre className="cv-sql-code">{spec.sql.trim()}</pre>}
          {tab === 'why' && <p className="an-why">{spec.why}</p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function DataTable({ rows, unit }: { rows: Record<string, unknown>[]; unit?: string }) {
  const cols = Object.keys(rows[0] ?? {});
  return (
    <div className="cv-sql-table">
      <table>
        <thead>
          <tr>{cols.map((c) => <th key={c}>{seriesName(c)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c}>{c === 'week' || c === 'label' || c === 'step' ? String(r[c] ?? '') : fmt(r[c], unit)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

