// The charts behind Analytics, dashboards and the page agents' answers, drawn with Recharts (the library the
// propensity agent uses; Nimit, 2026-12-02: the hand-drawn SVG had no axes). Dataviz rules: one hue (the accent),
// thin marks, one y-axis with units, recessive grid and axes, the latest value labelled, every point on hover.
import { Bar, BarChart as RBarChart, CartesianGrid, LabelList, Line, LineChart as RLineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export type Unit = '%' | 'count' | '₹' | undefined;

/** A value in its unit, in full (tooltips, labels). */
export const fmtValue = (v: unknown, unit?: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '');
  if (unit === '%') return `${Math.round(n * 10) / 10}%`;
  if (unit === '₹') return `₹${Math.round(n).toLocaleString('en-IN')}`;
  return Math.round(n).toLocaleString('en-IN');
};
/** A value in its unit, short (axis ticks): ₹1.2L, ₹3.4Cr, 12k. */
const fmtTick = (v: unknown, unit?: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '');
  if (unit === '%') return `${Math.round(n * 10) / 10}%`;
  const a = Math.abs(n);
  const short = a >= 1e7 ? `${+(n / 1e7).toFixed(1)}Cr` : a >= 1e5 ? `${+(n / 1e5).toFixed(1)}L` : a >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : `${Math.round(n)}`;
  return unit === '₹' ? `₹${short}` : short;
};
/** A week's date, short: "9 Feb". */
export const fmtWeek = (iso: unknown) => {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? String(iso ?? '') : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

const INK = { muted: 'var(--text-muted, #667085)', faint: 'var(--text-faint, #98a2b3)', grid: 'var(--border, #e4e7ec)' };
const tick = { fill: INK.muted, fontSize: 11 };

function Tip({ active, payload, label, unit, week }: { active?: boolean; payload?: { value: unknown }[]; label?: unknown; unit?: string; week?: boolean }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="ch-tip">
      <span>{week ? `Week of ${fmtWeek(label)}` : String(label ?? '')}</span>
      <b>{fmtValue(payload[0].value, unit)}</b>
    </div>
  );
}

/** One line over weeks: axes with units, the latest value labelled, every week on hover, an optional dashed target. */
export function LineChart({ rows, unit, target = null, height = 190 }: { rows: Record<string, unknown>[]; unit?: string; target?: number | null; height?: number }) {
  const data = rows.map((r) => ({ week: String(r.week ?? ''), value: Number(r.value) || 0 }));
  const last = data.length - 1;
  return (
    <div className="ch" style={{ height }} role="img" aria-label={`Weekly values, latest ${fmtValue(data[last]?.value, unit)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <RLineChart data={data} margin={{ top: 14, right: 52, bottom: 4, left: 0 }}>
          <CartesianGrid vertical={false} stroke={INK.grid} strokeDasharray="3 3" />
          <XAxis dataKey="week" tickFormatter={fmtWeek} tick={tick} tickLine={false} axisLine={{ stroke: INK.grid }} minTickGap={24} />
          <YAxis tickFormatter={(v) => fmtTick(v, unit)} tick={tick} tickLine={false} axisLine={false} width={48} domain={[(min: number) => Math.min(0, min), 'auto']} allowDecimals={unit === '%'} />
          {target != null && <ReferenceLine y={target} stroke={INK.faint} strokeDasharray="4 4" label={{ value: `Target ${fmtValue(target, unit)}`, position: 'insideTopRight', fill: INK.muted, fontSize: 11 }} />}
          <Tooltip content={<Tip unit={unit} week />} cursor={{ stroke: INK.faint, strokeWidth: 1 }} />
          <Line
            type="monotone"
            dataKey="value"
            stroke="currentColor"
            strokeWidth={2}
            dot={(p: { cx?: number; cy?: number; index?: number }) => (p.index === last ? <circle key="last" cx={p.cx} cy={p.cy} r={4} fill="currentColor" stroke="var(--surface, #fff)" strokeWidth={2} /> : <g key={p.index} />)}
            activeDot={{ r: 4, stroke: 'var(--surface, #fff)', strokeWidth: 2, fill: 'currentColor' }}
            isAnimationActive={false}
          >
            <LabelList dataKey="value" content={(p: { index?: number; x?: number | string; y?: number | string; value?: unknown }) => (p.index === last ? <text x={Number(p.x) + 8} y={Number(p.y) + 4} className="ch-last">{fmtValue(p.value, unit)}</text> : null)} />
          </Line>
        </RLineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** A bar's name on one line, shortened with "…" past MAX_LABEL characters; the full name on hover. */
const MAX_LABEL = 26;
function CategoryTick({ x, y, payload }: { x?: number | string; y?: number | string; payload?: { value?: unknown } }) {
  const full = String(payload?.value ?? '');
  const short = full.length > MAX_LABEL ? `${full.slice(0, MAX_LABEL - 1).trimEnd()}…` : full;
  return (
    <text x={Number(x) - 6} y={Number(y)} dy={4} textAnchor="end" fill="var(--text, #101828)" fontSize={11}>
      <title>{full}</title>
      {short}
    </text>
  );
}

/** Horizontal bars (a funnel is bars in step order): category labels on the left, values beside each bar. */
export function BarChart({ rows, unit, labelKey, valueKey }: { rows: Record<string, unknown>[]; unit?: string; labelKey: string; valueKey: string }) {
  const data = rows.map((r) => ({ label: String(r[labelKey] ?? ''), value: Number(r[valueKey]) || 0 }));
  const longest = Math.min(MAX_LABEL, Math.max(...data.map((d) => d.label.length), 4));
  return (
    <div className="ch" style={{ height: Math.max(120, data.length * 30 + 36) }} role="img" aria-label="Bar chart">
      <ResponsiveContainer width="100%" height="100%">
        <RBarChart data={data} layout="vertical" margin={{ top: 4, right: 64, bottom: 4, left: 0 }} barCategoryGap={6}>
          <CartesianGrid horizontal={false} stroke={INK.grid} strokeDasharray="3 3" />
          <XAxis type="number" tickFormatter={(v) => fmtTick(v, unit)} tick={tick} tickLine={false} axisLine={{ stroke: INK.grid }} />
          <YAxis type="category" dataKey="label" tick={<CategoryTick />} tickLine={false} axisLine={false} width={14 + longest * 6.3} interval={0} />
          <Tooltip content={<Tip unit={unit} />} cursor={{ fill: 'var(--surface-2, #f2f4f7)' }} />
          <Bar dataKey="value" fill="currentColor" radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
            <LabelList dataKey="value" position="right" formatter={(v: unknown) => fmtValue(v, unit)} className="ch-val" />
          </Bar>
        </RBarChart>
      </ResponsiveContainer>
    </div>
  );
}
