// A page's dashboards, the second section under its items: one card each, with its first charts, and the whole
// dashboard when opened (it runs again on the latest data). The page's agent builds them.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, LayoutDashboard, RefreshCw, Trash2 } from 'lucide-react';
import { ChartCard } from '../v2/AnalyticsView';
import { askAgent, deleteDashboard, fetchDashboard, fetchDashboards, peekDashboard, peekDashboards, TAB_NOUN, TAB_TITLE, type Dashboard, type Tab } from './api';
import '../v2/v2.css';
import './analyst.css';
import { AgentStar } from './AgentStar';

const EXAMPLE: Partial<Record<Tab, string>> = {
  benefits: 'Build a dashboard of what each benefit costs us, by card and by month',
  offers: 'Build a dashboard of offer take-up and cost, by offer and by card',
  flows: 'Build a dashboard of how my live journeys convert, week by week',
  campaigns: 'Build a dashboard comparing my campaigns: reach, opens and conversion against control',
};

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

export function DashboardsSection({ tenantId, tab }: { tenantId: string; tab: Tab }) {
  const [list, setList] = useState<Dashboard[] | null>(() => peekDashboards(tenantId, tab));
  const [openId, setOpenId] = useState<string | null>(null);
  const load = () =>
    fetchDashboards(tenantId, tab)
      .then(setList)
      .catch(() => setList([]));
  useEffect(() => {
    setList(peekDashboards(tenantId, tab));
    void load();
    const made = (e: Event) => (e as CustomEvent<{ tab: Tab }>).detail.tab === tab && void load();
    const open = (e: Event) => setOpenId((e as CustomEvent<{ id: string }>).detail.id);
    window.addEventListener('agent:made', made);
    window.addEventListener('agent:openDashboard', open);
    return () => {
      window.removeEventListener('agent:made', made);
      window.removeEventListener('agent:openDashboard', open);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, tab]);

  return (
    <section className="db-sec" aria-labelledby={`db-h-${tab}`}>
      <div className="db-sec-head">
        <h2 id={`db-h-${tab}`}>Dashboards</h2>
        <button className="db-ask" onClick={() => askAgent(tab, EXAMPLE[tab] ?? '')}>
          <AgentStar size={14} /> Ask the agent for one
        </button>
      </div>
      {list === null ? (
        <div className="db-empty">Loading dashboards…</div>
      ) : !list.length ? (
        <button className="db-empty db-empty-btn" onClick={() => askAgent(tab, EXAMPLE[tab] ?? '')}>
          <LayoutDashboard size={18} aria-hidden="true" />
          <span>
            <b>No dashboards yet.</b> Ask the agent to build one, for example: “{EXAMPLE[tab] ?? ''}”.
          </span>
        </button>
      ) : (
        <div className="db-grid">
          {list.map((d) => (
            <button key={d.id} className="db-card" onClick={() => setOpenId(d.id)}>
              <span className="db-card-head">
                <b>{d.title}</b>
                <span>
                  {d.charts.length} chart{d.charts.length === 1 ? '' : 's'} · last refreshed {when(d.lastRun?.at ?? d.updatedAt)}
                </span>
              </span>
              {d.lastRun?.summary ? <span className="db-card-sum">{d.lastRun.summary}</span> : d.description && <span className="db-card-desc">{d.description}</span>}
              <span className="db-card-charts" aria-hidden="true">
                {d.charts.slice(0, 2).map((c) => (
                  <ScaledPreview key={c.id}>
                    <ChartCard spec={c} res={d.lastRun?.results[c.id]} compact />
                  </ScaledPreview>
                ))}
              </span>
            </button>
          ))}
        </div>
      )}
      {openId && (
        <DashboardView
          tenantId={tenantId}
          tab={tab}
          id={openId}
          onClose={() => setOpenId(null)}
          onDeleted={() => {
            setOpenId(null);
            void load();
          }}
        />
      )}
    </section>
  );
}

/** The whole dashboard: shown at once from its last run, then run again on the latest data. */
function DashboardView({ tenantId, tab, id, onClose, onDeleted }: { tenantId: string; tab: Tab; id: string; onClose: () => void; onDeleted: () => void }) {
  const [d, setD] = useState<Dashboard | null>(() => peekDashboard(tenantId, tab, id));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    fetchDashboard(tenantId, tab, id, true)
      .then(setD)
      .catch((e) => setError((e as Error).message))
      .finally(() => setRefreshing(false));
  };
  useEffect(() => {
    // Opens on its saved numbers (prefetched: at once). It re-runs on its own only when they are over a day old;
    // otherwise Refresh does it (Nimit, 2026-12-03: a re-run on every open took ~10 s).
    const kept = peekDashboard(tenantId, tab, id);
    if (kept) setD(kept);
    fetchDashboard(tenantId, tab, id)
      .then((x) => {
        setD(x);
        if (!x.lastRun || Date.now() - new Date(x.lastRun.at).getTime() > 24 * 60 * 60_000) refresh();
      })
      .catch((e) => setError((e as Error).message));
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return (
    // A full page over the app, with a way back to the page it came from (or Esc).
    <div className="dbv-page" role="dialog" aria-modal="true" aria-labelledby="dbv-title">
      <div className="dbv-bar">
        <button className="ag-back dbv-back" onClick={onClose} title="Back (Esc)">
          <ChevronLeft size={15} aria-hidden="true" /> Back to {TAB_TITLE[tab]}
        </button>
      </div>
      <div className="dbv">
        <header className="dbv-head">
          <div>
            <h2 id="dbv-title">{d?.title ?? 'Dashboard'}</h2>
            {d?.description && <p>{d.description}</p>}

          </div>
          <span className="dbv-btns">
            {/* When its numbers were last run on the data: shown beside Refresh, so the two read together. */}
            <span className="dbv-refreshed" role="status">
              {refreshing ? 'Refreshing with the latest data…' : d?.lastRun ? `Last refreshed ${when(d.lastRun.at)}` : ''}
            </span>
            <button className="cv-tool-btn" onClick={refresh} disabled={refreshing}>
              <RefreshCw size={13} aria-hidden="true" /> Refresh
            </button>
            <button
              className="cv-tool-btn"
              onClick={() => {
                onClose();
                askAgent(tab, `On the dashboard "${d?.title ?? ''}": `);
              }}
            >
              <AgentStar size={13} /> Edit with the agent
            </button>
            {confirm ? (
              <span className="dbv-confirm">
                Delete this dashboard? It can't be undone.
                <button
                  className="cv-tool-btn danger"
                  onClick={() =>
                    deleteDashboard(tenantId, tab, id)
                      .then(onDeleted)
                      .catch((e) => setError((e as Error).message))
                  }
                >
                  Delete
                </button>
                <button className="cv-tool-btn" onClick={() => setConfirm(false)}>
                  Keep
                </button>
              </span>
            ) : (
              <button className="cv-tool-btn" onClick={() => setConfirm(true)} aria-label="Delete dashboard" title="Delete dashboard">
                <Trash2 size={13} aria-hidden="true" />
              </button>
            )}
          </span>
        </header>
        {error && <p className="ag-error">{error}</p>}
        {d?.lastRun?.summary && (
          <p className={`dbv-sum${refreshing ? ' stale' : ''}`} aria-live="polite">
            {d.lastRun.summary}
          </p>
        )}
        {!d && !error && <div className="db-empty">Opening…</div>}
        {d && (
          <div className="dbv-grid">
            {d.charts.map((c) => (
              <ChartCard key={c.id} spec={c} res={d.lastRun?.results[c.id]} insight={d.lastRun?.insights?.[c.id]} />
            ))}
          </div>
        )}
        {d && !d.charts.length && <div className="db-empty">This dashboard has no charts. Ask the agent to add some to your {TAB_NOUN[tab]} dashboard.</div>}
      </div>
    </div>
  );
}

/**
 * A chart preview that looks exactly like the chart on the dashboard page, only smaller (Nimit, 2026-12-02: previews
 * drawn at the preview's own narrow width came out squashed). It is drawn at the page's card width and scaled down
 * as one picture to fit, so its proportions never change.
 */
const PAGE_CARD_WIDTH = 400;
function ScaledPreview({ children }: { children: React.ReactNode }) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState({ scale: 0.5, height: 0 });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const measure = () => {
      const scale = Math.min(1, o.clientWidth / PAGE_CARD_WIDTH);
      setBox({ scale, height: i.offsetHeight * scale });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  return (
    <span ref={outer} className="db-mini" style={{ height: box.height || undefined }}>
      <span ref={inner} className="db-mini-inner" style={{ width: PAGE_CARD_WIDTH, transform: `scale(${box.scale})` }}>
        {children}
      </span>
    </span>
  );
}
