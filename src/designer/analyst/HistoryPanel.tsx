// An item's history on an Ops tab (an offering, a link, a Knowledge Base entry): every version, newest first, with
// what changed and who changed it, and Restore on each earlier one. The same log the tab's agent undoes from.
import { useEffect, useState } from 'react';
import { History, RotateCcw } from 'lucide-react';
import { fetchVersions, restoreVersion, type Tab, type Version } from './api';
import './analyst.css';

const when = (iso: string) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

export function HistoryPanel({ tenantId, tab, itemId, onRestored }: { tenantId: string; tab: Tab; itemId: string; onRestored?: () => void }) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const load = () =>
    fetchVersions(tenantId, tab, itemId)
      .then(setVersions)
      .catch(() => setVersions([]));
  useEffect(() => {
    if (open) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, itemId]);
  const latest = versions?.length ? Math.max(...versions.map((v) => v.n)) : -1;
  return (
    <div className="hp">
      <button type="button" className="hp-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <History size={14} aria-hidden="true" /> History
      </button>
      {open && (
        <div className="hp-body">
          {versions === null && <p className="hp-empty">Loading…</p>}
          {versions?.length === 0 && <p className="hp-empty">No changes recorded yet. From now on, every change shows here and can be undone.</p>}
          {!!versions?.length && (
            <ol>
              {[...versions].reverse().map((v) => (
                <li key={v.n} className={v.n === latest ? 'now' : ''}>
                  <span className="hp-v">v{v.n}</span>
                  <span className="hp-what">
                    <b>{v.summary}</b>
                    <span>{v.n === 0 ? 'Before the first recorded change' : `${when(v.at)} · ${v.by}`}</span>
                  </span>
                  {v.n === latest ? (
                    <span className="hp-now">Current</span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => {
                        setBusy(v.n);
                        setErr('');
                        restoreVersion(tenantId, tab, itemId, v.n)
                          .then(() => load())
                          .then(() => onRestored?.())
                          .catch((e) => setErr((e as Error).message))
                          .finally(() => setBusy(null));
                      }}
                    >
                      <RotateCcw size={12} aria-hidden="true" /> {busy === v.n ? 'Restoring…' : 'Restore'}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
          {err && <p className="hp-err">{err}</p>}
        </div>
      )}
    </div>
  );
}
