// Products: what the bank wants to sell (Smart Engage 2.0), next to Offers.
// An offer is a reward on the current card; a product is a different thing to
// sell: a card upgrade, a loan on the card, insurance. Product campaigns
// (intent "Drive product sign-ups") and cross-sells pitch them, with the
// product page from Links. Every save is checked by the server
// (server/products.ts checkProduct).
import { useEffect, useMemo, useRef, useState } from 'react';
import { CreditCard, PiggyBank, Wallet, type LucideIcon } from 'lucide-react';
import { apiUrl } from './api';
import { HistoryPanel } from './analyst/HistoryPanel';
import { fmtDate } from './time';
import { fetchLinks, peekLinks, type BankLink } from './LinksSection';
import type { Tenant } from './types';
import './links.css';
import { getFresh, peek } from './swr';
import './offers.css';

type ProductType = 'card' | 'loan' | 'fd' | 'rd' | 'sweep' | 'account' | 'insurance' | 'other';
interface Cond {
  attribute?: string;
  operator?: string;
  value?: string;
}
/**
 * The product type an offering is for: set on it (line), else read from what it is. Deposits, sweep and account
 * upgrades are savings; cards, card loans and card insurance are credit cards.
 */
type OfferingLine = 'credit_card' | 'savings' | 'debit_card';
const LINE_TABS: { line: OfferingLine; title: string; Icon: LucideIcon }[] = [
  { line: 'credit_card', title: 'Credit cards', Icon: CreditCard },
  { line: 'savings', title: 'Savings accounts', Icon: PiggyBank },
  { line: 'debit_card', title: 'Debit cards', Icon: Wallet },
];
const offeringLine = (p: Pick<Product, 'product_type' | 'line'>): OfferingLine => p.line ?? (['fd', 'rd', 'sweep', 'account'].includes(p.product_type) ? 'savings' : 'credit_card');

export interface Product {
  /** The product type it is for (2026-12-03); read from its type when not set. */
  line?: OfferingLine;
  product_id: string;
  product_name: string;
  product_type: ProductType;
  description: string;
  target_audience_description: string;
  eligibility_rules: { include: string[]; exclude: string[] };
  eligibility: Cond[];
  link: string;
  status: 'live' | 'paused' | 'retired';
  updatedAt?: string;
}
interface SignalInfo {
  key: string;
  label: string;
  type: string;
  values?: string[];
  operators: string[];
}

const TYPE: Record<ProductType, string> = { card: 'Card', loan: 'Loan', fd: 'Fixed deposit', rd: 'Recurring deposit', sweep: 'Auto-sweep', account: 'Savings account', insurance: 'Insurance', other: 'Other' };
const blank = (): Product => ({ product_id: '', product_name: '', product_type: 'card', description: '', target_audience_description: '', eligibility_rules: { include: [], exclude: [] }, eligibility: [], link: '', status: 'live' });

async function post(path: string, body: unknown): Promise<{ ok: boolean; error?: string; problems?: string[] }> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json().catch(() => ({ ok: false, error: `Request failed (${res.status})` }))) as { ok: boolean; error?: string; problems?: string[] };
}

export function ProductsView({ tenant }: { tenant: Tenant | null }) {
  const keptProducts = tenant ? peek<{ products?: Product[] }>(`/api/products?tenantId=${encodeURIComponent(tenant.tenantId)}`)?.products : undefined;
  const [products, setProducts] = useState<Product[]>(() => keptProducts ?? []);
  const [links, setLinks] = useState<BankLink[]>(() => (tenant && peekLinks(tenant.tenantId)) || []);
  const [signals, setSignals] = useState<SignalInfo[]>([]);
  const [loading, setLoading] = useState(!keptProducts);
  const [lineTab, setLineTab] = useState<OfferingLine>('credit_card');
  const [editing, setEditing] = useState<{ product: Product; isNew: boolean } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const tenantId = tenant?.tenantId ?? '';

  const reload = async () => {
    if (!tenantId) return;
    const r = await getFresh<{ products?: Product[] }>(`/api/products?tenantId=${encodeURIComponent(tenantId)}`).catch(() => null);
    setProducts((r as { products?: Product[] } | null)?.products ?? []);
    setLoading(false);
  };
  // The tab's agent changed something: show it.
  useEffect(() => {
    const made = (e: Event) => (e as CustomEvent<{ tab: string }>).detail?.tab === 'offerings' && void reload();
    window.addEventListener('agent:made', made);
    return () => window.removeEventListener('agent:made', made);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);
  useEffect(() => {
    // The list shown last time at once (swr.ts); the fresh one replaces it.
    const kept = peek<{ products?: Product[] }>(`/api/products?tenantId=${encodeURIComponent(tenantId)}`)?.products;
    if (kept) setProducts(kept);
    setLoading(!kept);
    setEditing(null);
    reload();
    fetchLinks(tenantId).then(setLinks).catch(() => setLinks([]));
    fetch(apiUrl(`/api/signals?tenantId=${encodeURIComponent(tenantId)}`))
      .then((x) => x.json())
      .then((r: { signals?: SignalInfo[] }) => setSignals(r.signals ?? []))
      .catch(() => setSignals([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  const sigLabel = useMemo(() => new Map(signals.map((s) => [s.key, s.label])), [signals]);
  const linkLabel = useMemo(() => new Map(links.map((l) => [l.ref, l])), [links]);
  const condText = (c: Cond) => (c.operator === 'Is' ? `${sigLabel.get(c.attribute ?? '') ?? c.attribute}: ${c.value === 'true' ? 'yes' : 'no'}` : `${sigLabel.get(c.attribute ?? '') ?? c.attribute} ${String(c.operator ?? '').toLowerCase()} ${c.value}`);

  if (!tenant) return null;
  const sorted = [...products].sort((a, b) => (a.status === b.status ? 0 : a.status === 'live' ? -1 : 1));
  const open = (product: Product, isNew: boolean) => {
    setProblems([]);
    setEditing({ product: structuredClone(product), isNew });
  };
  const save = async () => {
    if (!editing) return;
    setSaving(true);
    const r = await post('/api/products', { tenantId, product: editing.product });
    setSaving(false);
    if (!r.ok) return setProblems(r.problems ?? [r.error ?? 'Not saved.']);
    setEditing(null);
    reload();
  };
  const setStatus = async (id: string, status: Product['status']) => {
    const r = await post('/api/products/status', { tenantId, id, status });
    if (r.ok) reload();
  };

  return (
    <div className="cd-page">
      <div className="cd-page-head">
        <div>
          <h1>Cross-sell catalogue</h1>
        </div>
        <button className="of-create hf-cta" onClick={() => open(blank(), true)}>
          Add product
        </button>
      </div>

      {editing && (
        <ProductForm
          key={editing.isNew ? 'new' : editing.product.product_id}
          draft={editing.product}
          isNew={editing.isNew}
          signals={signals}
          links={links.filter((l) => l.status === 'active')}
          problems={problems}
          saving={saving}
          onChange={(product) => setEditing((e) => (e ? { ...e, product } : e))}
          onCancel={() => setEditing(null)}
          onSave={save}
        />
      )}
      {editing && !editing.isNew && tenant && (
        <HistoryPanel
          tenantId={tenant.tenantId}
          tab="offerings"
          itemId={editing.product.product_id}
          onRestored={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}

      {loading && <div className="of-empty">Loading the catalogue…</div>}
      {!loading && !products.length && <div className="of-empty">Nothing in the catalogue yet. Add the first product to cross-sell.</div>}
      {/* Split by the product type each offering is for, like Accounts & cards (Nimit, 2026-12-03). */}
      {!loading && !!products.length && (
        <div className="lg-tabs" role="tablist" aria-label="Product type">
          {LINE_TABS.map(({ line, title, Icon }) => (
            <button key={line} role="tab" aria-selected={lineTab === line} className={lineTab === line ? 'on' : ''} onClick={() => setLineTab(line)}>
              <Icon size={15} aria-hidden="true" /> {title} <span>{products.filter((p) => offeringLine(p) === line).length}</span>
            </button>
          ))}
        </div>
      )}
      {!loading && !!products.length && !sorted.some((p) => offeringLine(p) === lineTab) && (
        <div className="of-empty">No {LINE_TABS.find((t) => t.line === lineTab)!.title.toLowerCase()} to cross-sell yet.</div>
      )}

      <div className="of-list">
        {sorted.filter((p) => offeringLine(p) === lineTab).map((p) => {
          const l = linkLabel.get(p.link);
          return (
            <article key={p.product_id} className={`of-card ${p.status}`}>
              <header className="of-head">
                <div className="of-title">
                  <b>{p.product_name}</b>
                  <code>{p.product_id}</code>
                  <span className="of-state pr-type">{TYPE[p.product_type]}</span>
                  {p.status === 'paused' && <span className="of-state">Paused</span>}
                  {p.status === 'retired' && <span className="of-state">Retired</span>}
                </div>
                <div className="of-act">
                  <button onClick={() => open(p, false)}>Edit</button>
                  {p.status !== 'live' ? <button onClick={() => setStatus(p.product_id, 'live')}>{p.status === 'retired' ? 'Bring back' : 'Resume'}</button> : <button className="warn" onClick={() => setStatus(p.product_id, 'paused')}>Pause</button>}
                </div>
              </header>
              <p className="of-line pr-desc">{p.description}</p>
              <dl className="of-facts">
                <div>
                  <dt>Target audience</dt>
                  <dd>{p.target_audience_description || '—'}</dd>
                </div>
                <div>
                  {/* The deep link itself (Nimit, 2026-12-03), not the link's name. */}
                  <dt>Product page</dt>
                  <dd>
                    {l ? (
                      <a className="of-url" href={l.url} target="_blank" rel="noreferrer" title={l.label}>
                        {l.url.replace(/^https?:\/\//, '')}
                      </a>
                    ) : (
                      <span className="kl-missing">No link “{p.link}” in Links</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Eligibility</dt>
                  <dd>
                    {p.eligibility_rules.include.map((t, i) => (
                      <span key={`i${i}`} className="of-cond">
                        Includes: {t}
                      </span>
                    ))}
                    {p.eligibility_rules.exclude.map((t, i) => (
                      <span key={`x${i}`} className="of-cond">
                        Leaves out: {t}
                      </span>
                    ))}
                    {p.eligibility.map((c, i) => (
                      <span key={`c${i}`} className="of-cond">
                        Checked: {condText(c)}
                      </span>
                    ))}
                    {!p.eligibility.length && !p.eligibility_rules.include.length && 'Any customer'}
                  </dd>
                </div>
              </dl>
              {p.updatedAt && <div className="of-when">Changed {fmtDate(p.updatedAt)}</div>}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function ProductForm(props: {
  draft: Product;
  isNew: boolean;
  signals: SignalInfo[];
  links: BankLink[];
  problems: string[];
  saving: boolean;
  onChange: (p: Product) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const { draft: p, isNew, signals, links, problems, saving, onChange, onCancel, onSave } = props;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, []);
  const set = (patch: Partial<Product>) => onChange({ ...p, ...patch });
  const setCond = (i: number, patch: Cond) => set({ eligibility: p.eligibility.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  return (
    <div ref={ref} className="kl-form of-form">
      <div className="kl-grid">
        <label>
          Name
          <input value={p.product_name} placeholder="Travel credit card" onChange={(e) => set({ product_name: e.target.value })} />
        </label>
        <label>
          Reference
          <input value={p.product_id} disabled={!isNew} placeholder="travel_card" onChange={(e) => set({ product_id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
          <span className="kl-hint">{isNew ? 'Lower-case, set once. Campaigns refer to the product by this.' : 'Set when the offering was created; it never changes.'}</span>
        </label>
        <label>
          Type
          <select value={p.product_type} onChange={(e) => set({ product_type: e.target.value as ProductType })}>
            {(Object.keys(TYPE) as ProductType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE[t]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Product page
          <select value={p.link} onChange={(e) => set({ link: e.target.value })}>
            <option value="">Choose a link</option>
            {links.map((l) => (
              <option key={l.ref} value={l.ref}>
                {l.label} · {l.url.replace(/^https?:\/\//, '')}
              </option>
            ))}
          </select>
          <span className="kl-hint">A deep link from the Links tab. Add the page there first if it’s missing.</span>
        </label>
        <label className="wide">
          What it is
          <textarea rows={2} value={p.description} onChange={(e) => set({ description: e.target.value })} />
        </label>
        <label className="wide">
          Target audience
          <input value={p.target_audience_description} placeholder="Customers whose top spend is travel." onChange={(e) => set({ target_audience_description: e.target.value })} />
        </label>
        <label>
          Includes (one per line)
          <textarea rows={2} value={p.eligibility_rules.include.join('\n')} onChange={(e) => set({ eligibility_rules: { ...p.eligibility_rules, include: e.target.value.split('\n') } })} />
        </label>
        <label>
          Leaves out (one per line)
          <textarea rows={2} value={p.eligibility_rules.exclude.join('\n')} onChange={(e) => set({ eligibility_rules: { ...p.eligibility_rules, exclude: e.target.value.split('\n') } })} />
        </label>
        <div className="of-conds wide">
          <span className="of-label">Checked on the bank’s data</span>
          <span className="kl-hint">The same eligibility as rules on signals, so campaigns can count who qualifies. All must hold.</span>
          {p.eligibility.map((c, i) => {
            const s = signals.find((x) => x.key === c.attribute);
            return (
              <div key={i} className="of-cond-row">
                <select aria-label="Signal" value={c.attribute ?? ''} onChange={(e) => setCond(i, { attribute: e.target.value, operator: signals.find((x) => x.key === e.target.value)?.operators[0], value: '' })}>
                  <option value="">Choose a signal</option>
                  {signals.map((x) => (
                    <option key={x.key} value={x.key}>
                      {x.label}
                    </option>
                  ))}
                </select>
                <select aria-label="Operator" value={c.operator ?? ''} onChange={(e) => setCond(i, { operator: e.target.value })}>
                  {(s?.operators ?? []).map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
                <input aria-label="Value" value={c.value ?? ''} list={s?.values?.length ? `pr-v-${s.key}` : undefined} onChange={(e) => setCond(i, { value: e.target.value })} />
                {s?.values?.length ? (
                  <datalist id={`pr-v-${s.key}`}>
                    {s.values.map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                ) : null}
                <button className="of-x" aria-label="Remove" onClick={() => set({ eligibility: p.eligibility.filter((_, j) => j !== i) })}>
                  ✕
                </button>
              </div>
            );
          })}
          <button className="of-add" onClick={() => set({ eligibility: [...p.eligibility, { attribute: '', operator: '', value: '' }] })}>
            + Add a rule
          </button>
        </div>
      </div>
      {problems.length > 0 && (
        <ul className="kl-error of-problems">
          {problems.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      )}
      <div className="kl-actions">
        <button className="cd-btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="cd-btn primary" disabled={saving} onClick={onSave}>
          {saving ? 'Saving…' : 'Save product'}
        </button>
      </div>
    </div>
  );
}
