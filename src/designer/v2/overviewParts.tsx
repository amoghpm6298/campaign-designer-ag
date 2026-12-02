// The pieces every Overview is built from (Nimit, 2026-12-02): journeys, campaigns, offers and benefits open on the same
// shapes, so they read the same. Headline tiles, a top-to-bottom funnel whose bars are split by group, and a by-group
// table. Colour never stands alone: the legend names each group, every segment shows its count on hover, and the table
// names every group.

/** One colour per group, in a fixed order (the line charts use the same order). */
export const GROUP_COLORS = ['#0a66f0', '#d9730d', '#0f766e', '#7c3aed', '#c2185b', '#5b7a0f'];

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
export const fmtCount = (n: number | null | undefined) => (n == null ? '—' : Math.round(n).toLocaleString('en-IN'));
export const fmtPct = (n: number | null | undefined) => (n == null ? '—' : `${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`);
export const fmtInr = (n: number | null | undefined) => (n == null ? '—' : n >= 100000 ? `₹${(n / 100000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} L` : inr(n));

export interface Tile {
  label: string;
  value: string;
  sub?: string;
  tone?: 'good' | 'bad';
}

export function Tiles({ tiles }: { tiles: Tile[] }) {
  return (
    <div className="ov-tiles">
      {tiles.map((t) => (
        <div key={t.label} className="ov-tile">
          <b className={t.tone ? `tone-${t.tone}` : ''}>{t.value}</b>
          <span>{t.label}</span>
          {t.sub && <i>{t.sub}</i>}
        </div>
      ))}
    </div>
  );
}

export interface FunnelStage {
  name: string;
  total: number;
  byBucket: Record<string, number>;
}

/** Top to bottom, each bar from the same left edge and split by group, with its count and its share of the stage above. */
export function StageFunnel({ stages, groups }: { stages: FunnelStage[]; groups: { id: string; name: string }[] }) {
  const top = Math.max(1, ...stages.map((s) => s.total));
  const color = (id: string) => GROUP_COLORS[Math.max(0, groups.findIndex((g) => g.id === id)) % GROUP_COLORS.length];
  return (
    <div className="ov-funnel">
      {groups.length > 1 && (
        <div className="ov-legend" aria-hidden="true">
          {groups.map((g) => (
            <span key={g.id}>
              <i style={{ background: color(g.id) }} />
              {g.name}
            </span>
          ))}
        </div>
      )}
      {stages.map((s, i) => {
        const prev = i ? stages[i - 1].total : null;
        return (
          <div key={s.name} className="ov-stage">
            <span className="ov-stage-name">{s.name}</span>
            <span className="ov-bar" role="img" aria-label={`${s.name}: ${fmtCount(s.total)}${groups.length > 1 ? `; ${groups.map((g) => `${g.name} ${fmtCount(s.byBucket[g.id] ?? 0)}`).join(', ')}` : ''}`}>
              {groups.map((g) => {
                const n = s.byBucket[g.id] ?? 0;
                if (!n) return null;
                return <span key={g.id} className="ov-seg" style={{ width: `${(100 * n) / top}%`, background: color(g.id) }} title={`${g.name}: ${fmtCount(n)}`} />;
              })}
            </span>
            <span className="ov-stage-n">{fmtCount(s.total)}</span>
            <span className="ov-stage-pct">{prev ? fmtPct(Math.round((1000 * s.total) / prev) / 10) : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

export interface GroupRow {
  id: string;
  name: string;
  cells: (string | number)[];
}

/** The by-group table under the funnel: a colour dot (the funnel's), the group's name, then its numbers. */
export function GroupTable({ head, rows, groups }: { head: string[]; rows: GroupRow[]; groups: { id: string }[] }) {
  const color = (id: string) => GROUP_COLORS[Math.max(0, groups.findIndex((g) => g.id === id)) % GROUP_COLORS.length];
  return (
    <div className="ov-table-wrap">
      <table className="ov-table">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={i ? 'num' : ''}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <i className="ov-dot" style={{ background: color(r.id) }} />
                {r.name}
              </td>
              {r.cells.map((c, i) => (
                <td key={i} className="num">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
