// The charts behind Analytics, dashboards and the page agents' answers, drawn with Recharts (the library the
// propensity agent uses; Nimit, 2026-12-02: the hand-drawn SVG had no axes, and the charts were hard to read).
// Dataviz rules: thin marks, one y-axis with units and a title, recessive grid and axes, every point on hover.
// A chart may compare up to 3 groups (one value column each: "messaged", "control"): one line or bar per group in a
// fixed colour order, named in a legend, so colour is never the only cue. One group keeps the accent colour and its
// latest value labelled.
import { Bar, BarChart as RBarChart, CartesianGrid, Label, LabelList, Legend, Line, LineChart as RLineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export type Unit = '%' | 'count' | '₹' | undefined;

/** A value in its unit, in full (tooltips, labels). */
export const fmtValue = (v: unknown, unit?: string) => {
  if (v == null || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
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
/** A column name in words: "messaged" → "Messaged", "control_rate" → "Control rate". "value" is the chart's one measure. */
export const seriesName = (k: string) => {
  const s = k.replace(/_/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** What the value axis measures: the chart's own words when it has them, else from its unit. */
export const valueAxisTitle = (unit?: string, yLabel?: string) => yLabel?.trim() || (unit === '%' ? 'Percent (%)' : unit === '₹' ? 'Rupees (₹)' : 'Count');
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}/.test(v);
const axisTitle = { fill: 'var(--text-muted, #667085)', fontSize: 11, fontWeight: 600 };

const INK = { muted: 'var(--text-muted, #667085)', faint: 'var(--text-faint, #98a2b3)', grid: 'var(--border, #e4e7ec)' };
const tick = { fill: INK.muted, fontSize: 11 };
/** Series colours in a fixed order (never cycled): the accent, then a contrasting orange, then teal. */
// The same order as the Overview's group colours (overviewParts.tsx GROUP_COLORS).
const SERIES = ['var(--accent, #0a66f0)', '#d9730d', '#0f766e', '#7c3aed', '#c2185b', '#5b7a0f'];

/** The value columns of a chart's rows: every column but the axis one. */
const seriesOf = (rows: Record<string, unknown>[], axis: string) => Object.keys(rows[0] ?? {}).filter((k) => k !== axis);
const num = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function Tip({ active, payload, label, unit, week, multi }: { active?: boolean; payload?: { value: unknown; name?: unknown; color?: string }[]; label?: unknown; unit?: string; week?: boolean; multi?: boolean }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="ch-tip">
      <span>{week ? `Week of ${fmtWeek(label)}` : String(label ?? '')}</span>
      {multi ? (
        payload.map((p, i) => (
          <span key={i} className="ch-tip-row">
            <i style={{ background: p.color }} aria-hidden="true" /> {String(p.name ?? '')} <b>{fmtValue(p.value, unit)}</b>
          </span>
        ))
      ) : (
        <b>{fmtValue(payload[0].value, unit)}</b>
      )}
    </div>
  );
}

const legend = <Legend verticalAlign="top" align="left" height={26} iconType="plainline" iconSize={14} wrapperStyle={{ fontSize: 12, color: 'var(--text, #101828)', paddingLeft: 52 }} />;

/** Lines over weeks: axes with titles, every week on hover, an optional dashed target; one group's latest value labelled. */
export function LineChart({ rows, unit, target = null, height = 190, yLabel }: { rows: Record<string, unknown>[]; unit?: string; target?: number | null; height?: number; yLabel?: string }) {
  const keys = seriesOf(rows, 'week');
  const multi = keys.length > 1;
  const data = rows.map((r) => ({ week: String(r.week ?? ''), ...Object.fromEntries(keys.map((k) => [k, num(r[k])])) }));
  const last = data.length - 1;
  const lastOf = (k: string) => (data[last] as Record<string, unknown>)?.[k];
  return (
    <div className="ch" style={{ height: height + 22 + (multi ? 26 : 0) }} role="img" aria-label={multi ? `Weekly values for ${keys.map(seriesName).join(' and ')}` : `Weekly values, latest ${fmtValue(lastOf(keys[0]), unit)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <RLineChart data={data} margin={{ top: multi ? 4 : 14, right: multi ? 16 : 52, bottom: 18, left: 8 }}>
          <CartesianGrid vertical={false} stroke={INK.grid} strokeDasharray="3 3" />
          <XAxis dataKey="week" tickFormatter={fmtWeek} tick={tick} tickLine={false} axisLine={{ stroke: INK.grid }} minTickGap={24}>
            <Label value="Week" position="insideBottom" offset={-14} style={axisTitle} />
          </XAxis>
          <YAxis tickFormatter={(v) => fmtTick(v, unit)} tick={tick} tickLine={false} axisLine={false} width={52} domain={[(min: number) => Math.min(0, min), 'auto']} allowDecimals={unit === '%'}>
            <Label value={valueAxisTitle(unit, yLabel)} angle={-90} position="insideLeft" offset={-2} style={{ ...axisTitle, textAnchor: 'middle' }} />
          </YAxis>
          {multi && legend}
          {target != null && <ReferenceLine y={target} stroke={INK.faint} strokeDasharray="4 4" label={{ value: `Target ${fmtValue(target, unit)}`, position: 'insideTopRight', fill: INK.muted, fontSize: 11 }} />}
          <Tooltip content={<Tip unit={unit} week multi={multi} />} cursor={{ stroke: INK.faint, strokeWidth: 1 }} />
          {keys.map((k, i) => (
            <Line
              key={k}
              type="linear"
              dataKey={k}
              name={seriesName(k)}
              stroke={SERIES[i]}
              strokeWidth={2}
              connectNulls
              dot={(p: { cx?: number; cy?: number; index?: number }) => (!multi && p.index === last ? <circle key="last" cx={p.cx} cy={p.cy} r={4} fill="currentColor" stroke="var(--surface, #fff)" strokeWidth={2} /> : <g key={p.index} />)}
              activeDot={{ r: 4, stroke: 'var(--surface, #fff)', strokeWidth: 2, fill: SERIES[i] }}
              isAnimationActive={false}
            >
              {!multi && <LabelList dataKey={k} content={(p: { index?: number; x?: number | string; y?: number | string; value?: unknown }) => (p.index === last ? <text x={Number(p.x) + 8} y={Number(p.y) + 4} className="ch-last">{fmtValue(p.value, unit)}</text> : null)} />}
            </Line>
          ))}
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

/** Horizontal bars (a funnel is bars in step order): names on the left, the value beside each bar; one bar per group when comparing. */
export function BarChart({ rows, unit, labelKey, valueKey, yLabel }: { rows: Record<string, unknown>[]; unit?: string; labelKey: string; valueKey?: string; yLabel?: string }) {
  const keys = valueKey && labelKey !== 'label' ? [valueKey] : seriesOf(rows, labelKey);
  const multi = keys.length > 1;
  // Dates as names read "9 Feb", not "2026-02-09".
  const raw = rows.map((r) => String(r[labelKey] ?? ''));
  const dated = raw.length > 0 && raw.every(isDate);
  const data = rows.map((r, i) => ({ label: dated ? fmtWeek(raw[i]) : raw[i], ...Object.fromEntries(keys.map((k) => [k, num(r[k]) ?? 0])) }));
  const longest = Math.min(MAX_LABEL, Math.max(...data.map((d) => d.label.length), 4));
  const rowH = multi ? 18 * keys.length + 12 : 30;
  return (
    <div className="ch" style={{ height: Math.max(130, data.length * rowH + 58 + (multi ? 26 : 0)) }} role="img" aria-label={multi ? `Bars for ${keys.map(seriesName).join(' and ')}` : 'Bar chart'}>
      <ResponsiveContainer width="100%" height="100%">
        <RBarChart data={data} layout="vertical" margin={{ top: dated && !multi ? 18 : 4, right: 64, bottom: 18, left: 0 }} barCategoryGap={multi ? 8 : 6} barGap={2}>
          <CartesianGrid horizontal={false} stroke={INK.grid} strokeDasharray="3 3" />
          <XAxis type="number" tickFormatter={(v) => fmtTick(v, unit)} tick={tick} tickLine={false} axisLine={{ stroke: INK.grid }}>
            <Label value={valueAxisTitle(unit, yLabel)} position="insideBottom" offset={-14} style={axisTitle} />
          </XAxis>
          <YAxis type="category" dataKey="label" tick={<CategoryTick />} tickLine={false} axisLine={false} width={14 + longest * 6.3} interval={0}>
            {dated && !multi && <Label value="Week" position="top" offset={6} style={{ ...axisTitle, textAnchor: 'end' }} />}
          </YAxis>
          {multi && legend}
          <Tooltip content={<Tip unit={unit} multi={multi} />} cursor={{ fill: 'var(--surface-2, #f2f4f7)' }} />
          {keys.map((k, i) => (
            <Bar key={k} dataKey={k} name={seriesName(k)} fill={SERIES[i]} radius={[0, 4, 4, 0]} maxBarSize={multi ? 14 : 18} isAnimationActive={false}>
              <LabelList dataKey={k} position="right" formatter={(v: unknown) => fmtValue(v, unit)} className="ch-val" />
            </Bar>
          ))}
        </RBarChart>
      </ResponsiveContainer>
    </div>
  );
}
