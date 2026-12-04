// A benefit's Overview sections (Nimit, 2026-12-03, from the team's Manage Offers analytics): Spend impact →
// Engagement → Cost & payouts; the Split by product follows (IncentiveOverview). The numbers come from
// server/benefitOverview.ts. Dataviz rules: one axis per chart, a legend, every point on hover, the categorical order
// (blue, orange, aqua) and a sequential blue ramp for the progress bands (grey = not started).
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export interface BenefitData {
  shape: 'transaction' | 'threshold' | 'milestone' | 'balance' | 'event';
  allPurchases: boolean;
  category: string | null;
  earnsOn?: string;
  noun?: 'offer' | 'benefit';
  threshold: number;
  cycleDays: number | null;
  period: '30' | '90' | 'all';
  grain: 'day' | 'week';
  from: string;
  to: string;
  products: { id: string; name: string }[];
  spend: { total: number; txns: number; eligible: number; eligibleTxns: number; days: number; series: { at: string; total: number; eligible: number }[]; lift: { measured: number; joined: number; before: number; after: number } | null; trend?: { month: string; partial: boolean; eligibleSpend: number; earners: number }[] };
  engagement: { eligible: number; started: number; achieved: number | null; nearMiss: number | null; months: { month: string; partial: boolean; values: Record<string, number> }[] };
  payouts: { postingOff: boolean; qualifiers: number; pending: number; beneficiaries: number; posted: number; clawback: number; series: { at: string; pending: number; posted: number; clawback: number }[] };
  comms: { at: string; sent: number; by: string }[];
}
/** An offer's Overview (server/offerOverview.ts): counted from the customers given it. */
export interface OfferData extends Omit<BenefitData, 'products' | 'engagement'> {
  base: 'given';
  givers: { id: string; name: string; kind: string; state: string }[];
  waiting: string | null;
  engagement: { given: number; optedIn: number | null; started: number; achieved: number | null; nearMiss: number | null; months: { month: string; partial: boolean; values: Record<string, number> }[] };
  budget: { id: string; name: string; state: string; cap: number | null; usedByThisOffer: number; usedByAllOffers: number }[];
}
export interface BenefitParams {
  period: '30' | '90' | 'all';
  grain: 'day' | 'week';
  product: string;
  comms: boolean;
}

const BLUE = '#2a78d6';
const ORANGE = '#eb6834';
const AQUA = '#1baf7a';
const OTHER = '#c9d3e0';
const BAND_COLOUR: Record<string, string> = { 'Not started': '#d0d5dd', '1–49%': '#86b6ef', '50–89%': '#3987e5', '90–99%': '#1c5cab', Achieved: '#0d366b' };
const ink = { fill: 'var(--text-muted, #667085)', fontSize: 11 };
const grid = 'var(--border, #e4e7ec)';

const inr = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e7) return `₹${(v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
  if (a >= 1e5) return `₹${(v / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 1 })} L`;
  return `₹${Math.round(v).toLocaleString('en-IN')}`;
};
const inrTick = (v: number) => {
  const a = Math.abs(v);
  return a >= 1e7 ? `₹${+(v / 1e7).toFixed(1)}Cr` : a >= 1e5 ? `₹${+(v / 1e5).toFixed(1)}L` : a >= 1e3 ? `₹${+(v / 1e3).toFixed(1)}k` : `₹${Math.round(v)}`;
};
const num = (v: number) => Math.round(v).toLocaleString('en-IN');
const pctOf = (a: number, b: number) => (b > 0 ? `${((100 * a) / b).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%` : '—');
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const mon = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });

function Tile({ value, label, tone }: { value: string; label: string; tone?: 'bad' | 'good' }) {
  return (
    <div className="bo-tile">
      <b className={tone ? `tone-${tone}` : ''}>{value}</b>
      <span>{label}</span>
    </div>
  );
}

function Tip({ active, payload, label, fmt, labelFmt }: { active?: boolean; payload?: { name?: string; value?: number; color?: string }[]; label?: string; fmt: (v: number) => string; labelFmt: (l: string) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bo-tip">
      <b>{labelFmt(String(label ?? ''))}</b>
      {payload.map((p) => (
        <span key={p.name}>
          <i style={{ background: p.color }} /> {p.name}: {fmt(Number(p.value ?? 0))}
        </span>
      ))}
    </div>
  );
}

/** A legend in the order the series are drawn, text in ink (never the series colour: a light band would vanish). */
const legendOf = (items: [string, string][]) => (
  <Legend
    verticalAlign="bottom"
    height={30}
    content={() => (
      <div className="bo-legend">
        {items.map(([name, colour]) => (
          <span key={name}>
            <i style={{ background: colour }} /> {name}
          </span>
        ))}
      </div>
    )}
  />
);

export function BenefitSections({ b: data, params, onParams, onNudge }: { b: BenefitData | OfferData; params: BenefitParams; onParams: (p: Partial<BenefitParams>) => void; onNudge: (count: number) => void }) {
  // One set of sections for a benefit (every holder) and an offer (those a journey or campaign gave it).
  const offer = 'base' in data ? (data as OfferData) : null;
  const b = data as BenefitData & Partial<OfferData>;
  const baseCount = offer ? offer.engagement.given : (b as BenefitData).engagement.eligible;
  const thing = offer ? 'offer' : (b.noun ?? 'benefit');
  const empty = !!offer?.waiting;
  const ms = b.shape === 'milestone' || b.shape === 'threshold';
  const at = (iso: string) => (b.grain === 'week' ? `Week of ${day(iso)}` : day(iso));
  const commsOn = params.comms && b.comms.length > 0;
  const commDays = [...new Set(b.comms.map((c) => (b.grain === 'week' ? weekOf(c.at) : c.at)))];
  // Every chart draws its full time axis, at zero where there is no data yet: an empty chart shows the tracking is
  // in place (Nimit, 2026-12-03), which a line of text doesn't.
  const axis = timeAxis(b.from, b.to, b.grain);
  const spendBy = new Map(b.spend.series.map((r) => [r.at, r]));
  const spendRows = axis.map((at) => {
    const r = spendBy.get(at);
    return { at, Eligible: r?.eligible ?? 0, Other: r ? r.total - r.eligible : 0, All: r?.total ?? 0 };
  });
  // An empty chart keeps a ₹ scale (the chart library drops the axis when every value is zero).
  const EMPTY_SCALE = { domain: [0, 10000] as [number, number], ticks: [0, 2500, 5000, 7500, 10000], allowDataOverflow: true };
  const spendEmpty = spendRows.every((r) => !r.All);
  const payRowsEmpty = !b.payouts.series.some((r) => r.pending || r.posted || r.clawback);
  const payRows = b.payouts.series.length ? b.payouts.series : payoutAxis(b.from, b.to, b.grain).map((at) => ({ at, pending: 0, posted: 0, clawback: 0 }));
  const lift = b.spend.lift;
  const change = lift && lift.before > 0 ? (lift.after - lift.before) / lift.before : null;
  const latest = b.engagement.months[b.engagement.months.length - 1];
  const keys = ms ? ['Not started', '1–49%', '50–89%', '90–99%', 'Achieved'] : offer ? ['Earned', 'Started, not earned', 'Not started'] : ['Participating', 'Not started'];
  const keyColour = (k: string) => (ms ? BAND_COLOUR[k] : k === 'Participating' || k === 'Earned' ? BLUE : k === 'Started, not earned' ? '#86b6ef' : BAND_COLOUR['Not started']);
  const monthsShown = b.engagement.months.length
    ? b.engagement.months
    : [...new Set(axis.map((d) => d.slice(0, 7)))].map((month) => ({ month, partial: false, values: {} as Record<string, number> }));
  const engRows = monthsShown
    .filter((m) => ms || !m.partial)
    .map((m) => {
      const total = Object.values(m.values).reduce((s, x) => s + x, 0) || 1; // all zero: empty bars, axis kept
      return { at: m.month, partial: m.partial, ...Object.fromEntries(keys.map((k) => [k, (100 * (m.values[k] ?? 0)) / total])) };
    });
  const where = b.earnsOn ?? (b.allPurchases ? 'every purchase' : `spend on ${String(b.category).replace(/_/g, ' ')}`);
  return (
    <>
      <div className="bo-controls" role="group" aria-label="What to show">
        <label>
          Period
          <select value={params.period} onChange={(e) => onParams({ period: e.target.value as BenefitParams['period'] })}>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="all">All 12 weeks</option>
          </select>
        </label>
        <label>
          Show
          <select value={params.grain} onChange={(e) => onParams({ grain: e.target.value as BenefitParams['grain'] })}>
            <option value="day">Daily</option>
            <option value="week">Weekly</option>
          </select>
        </label>
        {offer && offer.givers.length > 1 && (
          <label>
            Given by
            <select value={params.product} onChange={(e) => onParams({ product: e.target.value })}>
              <option value="">Every journey and campaign</option>
              {offer.givers.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!offer && (b.products ?? []).length > 1 && (
          <label>
            Product
            <select value={params.product} onChange={(e) => onParams({ product: e.target.value })}>
              <option value="">All products</option>
              {(b.products ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="bo-check" title={b.comms.length ? 'Mark the days a journey or campaign promoted it' : 'No journey or campaign has promoted it in this period'}>
          <input type="checkbox" checked={params.comms} disabled={!b.comms.length} onChange={(e) => onParams({ comms: e.target.checked })} /> Show communications
        </label>
      </div>
      {offer?.waiting && <div className="bo-waiting">{offer.waiting}</div>}

      <section className="bo-sec">
        <h2>Spend impact</h2>
        <p className="bo-sub">
          {offer
            ? `Spend by the customers given it, from the day they got it${b.allPurchases ? '' : `: it earns on ${where}`}.`
            : b.allPurchases
              ? 'Every purchase on the cards it is on counts toward it.'
              : `It earns on ${where}, out of all spend on the cards it is on${b.noun === 'offer' ? '. Open to everyone eligible; journeys and campaigns boost it' : ''}.`}
        </p>
        <div className="bo-k">{b.allPurchases ? 'Spend' : 'All spend'}</div>
        <div className="bo-tiles">
          <Tile value={inr(b.spend.total)} label="total spend" />
          <Tile value={inr(b.spend.total / b.spend.days)} label="a day, on average" />
          <Tile value={num(b.spend.txns)} label="transactions" />
        </div>
        {!b.allPurchases && (
          <>
            <div className="bo-k">Eligible</div>
            <div className="bo-tiles">
              <Tile value={inr(b.spend.eligible)} label="eligible spend" />
              <Tile value={pctOf(b.spend.eligible, b.spend.total)} label="of spend is eligible" />
              <Tile value={num(b.spend.eligibleTxns)} label="eligible transactions" />
            </div>
          </>
        )}
        {offer ? (
          <>
            <div className="bo-k">Before vs after being given it</div>
            {lift ? (
              <div className="bo-tiles">
                <Tile value={inr(lift.before)} label="a week, 4 weeks before" />
                <Tile value={inr(lift.after)} label="a week, 4 weeks after" />
                <Tile value={change == null ? '—' : `${change >= 0 ? '+' : ''}${(change * 100).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`} label="change in spend per customer" tone={change != null && change < 0 ? 'bad' : undefined} />
                <Tile value={num(lift.measured)} label={`customers measured, of ${num(lift.joined)} given it`} />
              </div>
            ) : (
              <p className="bo-note">{empty ? 'No one has been given it yet.' : 'Not enough history in this period: it needs 4 weeks of data before and after a customer is given it.'}</p>
            )}
            <p className="bo-note">Measured from the day each customer was given it.</p>
          </>
        ) : (
          // Always on, so no before/after (Nimit, 2026-12-04): month by month instead.
          <MonthlyTrend rows={b.spend.trend ?? []} holders={b.engagement.eligible} noun={b.noun ?? 'benefit'} />
        )}
        <div className="bo-ch" role="img" aria-label="Eligible and other spend by period">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={spendRows} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
              <CartesianGrid vertical={false} stroke={grid} strokeDasharray="3 3" />
              <XAxis dataKey="at" tickFormatter={day} tick={ink} tickLine={false} axisLine={{ stroke: grid }} minTickGap={20} />
              <YAxis type="number" {...(spendEmpty ? EMPTY_SCALE : {})} tickFormatter={inrTick} tick={ink} tickLine={false} axisLine={false} width={56} />
              <Tooltip content={<Tip fmt={inr} labelFmt={at} />} cursor={{ fill: 'rgba(16,24,40,.04)' }} />
              {legendOf(b.allPurchases ? [['Spend', BLUE]] : [['Eligible spend', BLUE], ['Other spend', OTHER]])}
              {commsOn && commDays.map((d) => <ReferenceLine key={d} x={d} stroke={ORANGE} strokeDasharray="3 3" />)}
              {b.allPurchases ? <Bar dataKey="All" name="Spend" stackId="s" fill={BLUE} radius={[3, 3, 0, 0]} /> : <Bar dataKey="Eligible" name="Eligible spend" stackId="s" fill={BLUE} />}
              {!b.allPurchases && <Bar dataKey="Other" name="Other spend" stackId="s" fill={OTHER} radius={[3, 3, 0, 0]} />}
            </BarChart>
          </ResponsiveContainer>
        </div>
        {commsOn && <p className="bo-note">Dashed lines: days {[...new Set(b.comms.map((c) => c.by))].join(', ')} sent a message carrying this {thing}.</p>}
      </section>

      <section className="bo-sec">
        <h2>Engagement</h2>
        <p className="bo-sub">
          {offer
            ? ms
              ? `Each customer given it by how far along they are toward ${inr(b.threshold)} within ${b.cycleDays} days of getting it, at the end of each month.`
              : 'Each customer given it: earned it, started (an eligible purchase since), or not started, at the end of each month.'
            : ms
              ? `Each eligible customer by how far along they are toward ${inr(b.threshold)} in the current ${b.cycleDays === 90 ? 'quarter' : `${b.cycleDays}-day window`}, at the end of each month.`
              : 'Eligible customers who made at least one eligible purchase, by month.'}
        </p>
        <div className="bo-tiles">
          {offer ? (
            <>
              <Tile value={num(offer.engagement.given)} label="given it" />
              {offer.engagement.optedIn != null && <Tile value={num(offer.engagement.optedIn)} label={`opted in (${pctOf(offer.engagement.optedIn, offer.engagement.given)})`} />}
              <Tile value={num(offer.engagement.started)} label="started (an eligible purchase since)" />
              <Tile value={num(offer.engagement.achieved ?? 0)} label={`${ms ? 'achieved' : 'earned'} (${pctOf(offer.engagement.achieved ?? 0, offer.engagement.given)})`} />
            </>
          ) : (
            <>
              <Tile value={num(baseCount)} label="eligible customers (hold the product)" />
              <Tile value={num(b.engagement.started)} label={ms ? 'have started' : 'took part in the period'} />
              <Tile value={pctOf(b.engagement.started, baseCount)} label={ms ? 'started' : 'participation rate'} />
              {ms && <Tile value={num(b.engagement.achieved ?? 0)} label="achieved" />}
            </>
          )}
        </div>
        <div className="bo-ch" role="img" aria-label={`Share of ${offer ? 'customers given it' : 'eligible customers'} by state, each month`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={engRows} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
              <CartesianGrid vertical={false} stroke={grid} strokeDasharray="3 3" />
              <XAxis dataKey="at" tickFormatter={(m: string) => `${mon(m)}${engRows.find((r) => r.at === m)?.partial && m === latest?.month ? ` (to ${day(b.to)})` : ''}`} tick={ink} tickLine={false} axisLine={{ stroke: grid }} />
              <YAxis type="number" allowDataOverflow domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} tick={ink} tickLine={false} axisLine={false} width={44} />
              <Tooltip content={<Tip fmt={(v) => `${v.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`} labelFmt={(m) => mon(m)} />} cursor={{ fill: 'rgba(16,24,40,.04)' }} />
              {legendOf(keys.map((k) => [k, keyColour(k)] as [string, string]))}
              {keys.map((k) => (
                <Bar key={k} dataKey={k} name={k} stackId="e" fill={keyColour(k)} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
        {ms && !!b.engagement.nearMiss && (
          <button className="bo-nudge" onClick={() => onNudge(b.engagement.nearMiss!)}>
            → Nudge the {num(b.engagement.nearMiss)} customers at 90–99%
          </button>
        )}
        {!ms && !offer && <p className="bo-note">Whole months only: the first and last months of the data are partial.</p>}
      </section>

      <section className="bo-sec">
        <h2>Cost &amp; payouts</h2>
        <p className="bo-sub">{b.payouts.postingOff ? 'Shown to customers only: nothing is credited, so there is nothing owed.' : 'Rewards are credited on the posting rule (by default with the next statement). Pending is what the bank owes but hasn\'t paid yet.'}</p>
        <div className="bo-k">Pipeline</div>
        <div className="bo-tiles">
          <Tile value={num(b.payouts.qualifiers)} label="qualified (earned it)" />
          {!b.payouts.postingOff && <Tile value={inr(b.payouts.pending)} label="pending: owed, not yet paid" />}
        </div>
        {!b.payouts.postingOff && (
          <>
            <div className="bo-k">Fulfilled</div>
            <div className="bo-tiles">
              <Tile value={num(b.payouts.beneficiaries)} label="paid out to" />
              <Tile value={inr(b.payouts.posted)} label="posted" />
              <Tile value={inr(b.payouts.clawback)} label="clawed back on refunds" tone={b.payouts.clawback > 0 ? 'bad' : undefined} />
            </div>
            <div className="bo-ch" role="img" aria-label="Pending balance, posted and clawed back over time">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={payRows} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
                  <CartesianGrid vertical={false} stroke={grid} strokeDasharray="3 3" />
                  <XAxis dataKey="at" tickFormatter={day} tick={ink} tickLine={false} axisLine={{ stroke: grid }} minTickGap={20} />
                  <YAxis type="number" {...(payRowsEmpty ? EMPTY_SCALE : {})} tickFormatter={inrTick} tick={ink} tickLine={false} axisLine={false} width={56} />
                  <Tooltip content={<Tip fmt={inr} labelFmt={(d) => day(d)} />} cursor={{ stroke: 'var(--text-faint, #98a2b3)' }} />
                  {legendOf([['Pending (owed, not paid)', BLUE], ['Posted, to date', ORANGE], ['Clawed back, to date', AQUA]])}
                  <Area type="monotone" dataKey="pending" name="Pending (owed, not paid)" stroke={BLUE} fill={BLUE} fillOpacity={0.2} strokeWidth={2} />
                  <Line type="monotone" dataKey="posted" name="Posted, to date" stroke={ORANGE} strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="clawback" name="Clawed back, to date" stroke={AQUA} strokeWidth={2} strokeDasharray="4 3" dot={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="bo-note">On any day, what was earned = pending + posted + clawed back.</p>
          </>
        )}
      </section>

      {offer && (
        <section className="bo-sec">
          <h2>Budget</h2>
          <p className="bo-sub">Each journey or campaign that gives it has its own budget for offers. What this offer has cost it, and all its offers together, against that budget.</p>
          {!offer.budget.length ? (
            <p className="bo-note">No journey or campaign gives it yet.</p>
          ) : (
            <div className="bo-budget">
              {offer.budget.map((g) => (
                <div key={g.id} className="bo-budget-row">
                  <div className="bo-budget-name">
                    <b>{g.name}</b>
                    <span>{g.state}</span>
                  </div>
                  {g.cap ? (
                    <>
                      <div className="bo-meter" role="img" aria-label={`${inr(g.usedByAllOffers)} of ${inr(g.cap)} used`}>
                        <i style={{ width: `${Math.min(100, (100 * g.usedByAllOffers) / g.cap)}%` }} />
                        <i className="mine" style={{ width: `${Math.min(100, (100 * g.usedByThisOffer) / g.cap)}%` }} />
                      </div>
                      <div className="bo-budget-nums">
                        <span>
                          <b>{inr(g.usedByThisOffer)}</b> this offer
                        </span>
                        <span>
                          <b>{inr(g.usedByAllOffers)}</b> all its offers
                        </span>
                        <span>
                          <b>{inr(Math.max(0, g.cap - g.usedByAllOffers))}</b> left of {inr(g.cap)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <p className="bo-note">No budget cap set: {inr(g.usedByThisOffer)} spent on this offer so far.</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

const weekOf = (iso: string) => {
  const t = new Date(`${iso}T00:00:00Z`);
  const wd = (t.getUTCDay() + 6) % 7;
  return new Date(t.getTime() - wd * 86_400_000).toISOString().slice(0, 10);
};

/** The chart's x positions from `from` to `to`: each day, or the Monday of each week. */
function timeAxis(from: string, to: string, grain: 'day' | 'week'): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    const k = grain === 'day' ? d : weekOf(d);
    if (out[out.length - 1] !== k) out.push(k);
  }
  return out;
}
/** The payouts chart's days (each day, or each Sunday and the last day), as the server samples them. */
function payoutAxis(from: string, to: string, grain: 'day' | 'week'): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    const iso = d.toISOString().slice(0, 10);
    if (grain === 'day' || d.getUTCDay() === 0 || iso === to) out.push(iso);
  }
  return out;
}

/** A benefit month by month: eligible spend, and the share of its holders who earned it. Two charts, one scale each. */
function MonthlyTrend({ rows, holders, noun }: { rows: { month: string; partial: boolean; eligibleSpend: number; earners: number }[]; holders: number; noun: string }) {
  if (!rows.length) return null;
  const mon = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  const data = rows.map((r) => ({ m: `${mon(r.month)}${r.partial ? '*' : ''}`, Spend: r.eligibleSpend, Earned: holders > 0 ? Math.round((1000 * r.earners) / holders) / 10 : 0, earners: r.earners }));
  const anyPartial = rows.some((r) => r.partial);
  return (
    <>
      <div className="bo-k">Month by month</div>
      <div className="bo-trend">
        <figure>
          <figcaption>Eligible spend</figcaption>
          <div className="bo-ch sm" role="img" aria-label="Eligible spend each month">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
                <CartesianGrid vertical={false} stroke={grid} strokeDasharray="3 3" />
                <XAxis dataKey="m" tick={ink} tickLine={false} axisLine={{ stroke: grid }} />
                <YAxis tickFormatter={inrTick} tick={ink} tickLine={false} axisLine={false} width={56} />
                <Tooltip content={<Tip fmt={inr} labelFmt={(l) => l} />} cursor={{ fill: 'rgba(16,24,40,.04)' }} />
                <Bar dataKey="Spend" name="Eligible spend" fill={BLUE} radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </figure>
        <figure>
          <figcaption>Holders who earned it</figcaption>
          <div className="bo-ch sm" role="img" aria-label={`Share of holders who earned the ${noun} each month`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
                <CartesianGrid vertical={false} stroke={grid} strokeDasharray="3 3" />
                <XAxis dataKey="m" tick={ink} tickLine={false} axisLine={{ stroke: grid }} />
                <YAxis tickFormatter={(v: number) => `${v}%`} tick={ink} tickLine={false} axisLine={false} width={44} />
                <Tooltip content={<Tip fmt={(v) => `${v}% of holders`} labelFmt={(l) => l} />} cursor={{ fill: 'rgba(16,24,40,.04)' }} />
                <Bar dataKey="Earned" name="Earned it" fill={BLUE} radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </figure>
      </div>
      <p className="bo-note">Out of {num(holders)} holders.{anyPartial ? ' * Part of a month.' : ''}</p>
    </>
  );
}
