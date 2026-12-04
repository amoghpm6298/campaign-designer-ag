// The Cross-sell catalogue (was Products / Offerings): what the bank sells to existing customers. Each product is what
// it is, who it is for, and who is eligible, all in English (Nimit, 2026-12-03): the eligibility is turned into a
// query on the bank's data after each save (server/productEligibility.ts), shown here with the count it found.
// Products: what the bank wants to sell (Smart Engage 2.0), next to Offers.
// An offer is a reward on the current card; a product is a different thing to
// sell: a card upgrade, a loan on the card, insurance. Product campaigns
// (intent "Drive product sign-ups") and cross-sells pitch them, with the
// product page from Links. Every save is checked by the server
// (server/products.ts checkProduct).
import { setUrl, urlParam } from './route';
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
  /** Who is eligible, in English: the source the check on the data is generated from. */
  eligibility_text?: string;
  link: string;
  status: 'live' | 'paused' | 'retired';
  updatedAt?: string;
  /** From the server: the generated check for the current English, and whether one is being made now. */
  check?: { sql?: string; count?: number; total?: number; notChecked?: string[]; error?: string; at?: string } | null;
  checking?: boolean;
}

const TYPE: Record<ProductType, string> = { card: 'Card', loan: 'Loan', fd: 'Fixed deposit', rd: 'Recurring deposit', sweep: 'Auto-sweep', account: 'Savings account', insurance: 'Insurance', other: 'Other' };
/** The query on lines, one clause each, so its first two lines read as a preview. */
const prettySql = (sql: string) =>
  sql
    .replace(/\s+/g, ' ')
    .replace(/\s+(SELECT|FROM|WHERE|AND|OR|JOIN|LEFT JOIN|GROUP BY|HAVING|ORDER BY|UNION|EXCEPT)\s+/g, '\n$1 ')
    .replace(/^WITH /, 'WITH ')
    .trim();

const blank = (line: OfferingLine): Product => ({ line, product_id: '', product_name: '', product_type: 'other', description: '', target_audience_description: '', eligibility_text: '', link: '', status: 'live' });

async function post(path: string, body: unknown): Promise<{ ok: boolean; error?: string; problems?: string[] }> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json().catch(() => ({ ok: false, error: `Request failed (${res.status})` }))) as { ok: boolean; error?: string; problems?: string[] };
}

export function ProductsView({ tenant }: { tenant: Tenant | null }) {
  const keptProducts = tenant ? peek<{ products?: Product[] }>(`/api/products?tenantId=${encodeURIComponent(tenant.tenantId)}`)?.products : undefined;
  const [products, setProducts] = useState<Product[]>(() => keptProducts ?? []);
  const [links, setLinks] = useState<BankLink[]>(() => (tenant && peekLinks(tenant.tenantId)) || []);
  const [loading, setLoading] = useState(!keptProducts);
  // The tab is in the address (?type=savings): a refresh or a link keeps it.
  const [lineTab, setLineTabState] = useState<OfferingLine>(() => (LINE_TABS.find((t) => t.line === urlParam('type'))?.line ?? 'credit_card'));
  const setLineTab = (l: OfferingLine) => {
    setLineTabState(l);
    setUrl({ type: l === 'credit_card' ? null : l });
  };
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);
  // While a product's eligibility is being checked on the data, look again every few seconds.
  const checking = products.some((p) => p.checking);
  useEffect(() => {
    if (!checking) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checking, tenantId]);
  const [showSql, setShowSql] = useState<string | null>(null);

  const linkLabel = useMemo(() => new Map(links.map((l) => [l.ref, l])), [links]);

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
      {/* Header and tabs stay on screen while the page scrolls (Nimit, 2026-12-03) */}
      <div className="pg-sticky">
      <div className="cd-page-head">
        <div>
          <h1>Cross-sell catalogue</h1>
          <p className="cd-lede">Related add-ons and products to cross-sell to existing customers, to further boost revenue.</p>
        </div>
        <button className="of-create hf-cta" onClick={() => open(blank(lineTab), true)}>
          Add product
        </button>
      </div>
      {!loading && !!products.length && (
        <div className="lg-tabs" role="tablist" aria-label="Product type">
          {LINE_TABS.map(({ line, title, Icon }) => (
            <button key={line} role="tab" aria-selected={lineTab === line} className={lineTab === line ? 'on' : ''} onClick={() => setLineTab(line)}>
              <Icon size={15} aria-hidden="true" /> {title} <span>{products.filter((p) => offeringLine(p) === line).length}</span>
            </button>
          ))}
        </div>
      )}
      </div>

      {editing && (
        <ProductForm
          key={editing.isNew ? 'new' : editing.product.product_id}
          draft={editing.product}
          isNew={editing.isNew}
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
                  {p.product_type !== 'other' && <span className="of-state pr-type">{TYPE[p.product_type]}</span>}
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
                <div className="wide">
                  <dt>Eligibility</dt>
                  <dd>
                    <p className="pr-elig">{p.eligibility_text || 'Not written yet.'}</p>
                  </dd>
                </div>
              </dl>
              {/* Anchored to the card's foot (Nimit, 2026-12-03): the English run on the bank's data, the count it found,
                  and the query: two lines faded as a preview, tap to see it all. */}
              <div className="pr-foot">
                {p.checking ? (
                  <span className="pr-check busy">Checking on the bank’s data…</span>
                ) : p.check?.sql ? (
                  <span className="pr-check ok">{(p.check.count ?? 0).toLocaleString('en-IN')} customers eligible on the bank’s data</span>
                ) : p.check?.error ? (
                  <span className="pr-check bad">{p.check.error}</span>
                ) : (
                  <span className="pr-check">Not checked on the bank’s data yet.</span>
                )}
                {!!p.check?.notChecked?.length && <span className="pr-check warn">Couldn’t check on the data: {p.check.notChecked.join('; ')}</span>}
                {p.check?.sql && !p.checking && (
                  <button
                    className={`pr-sql${showSql === p.product_id ? ' open' : ''}`}
                    aria-expanded={showSql === p.product_id}
                    title={showSql === p.product_id ? 'Show less' : 'Show the full SQL'}
                    onClick={() => setShowSql(showSql === p.product_id ? null : p.product_id)}
                  >
                    <code>{prettySql(p.check.sql)}</code>
                  </button>
                )}
                {p.updatedAt && <div className="of-when">Changed {fmtDate(p.updatedAt)}</div>}
              </div>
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
  links: BankLink[];
  problems: string[];
  saving: boolean;
  onChange: (p: Product) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const { draft: p, isNew, links, problems, saving, onChange, onCancel, onSave } = props;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, []);
  const set = (patch: Partial<Product>) => onChange({ ...p, ...patch });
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
          For
          <select value={offeringLine(p)} onChange={(e) => set({ line: e.target.value as OfferingLine })}>
            {LINE_TABS.map((t) => (
              <option key={t.line} value={t.line}>
                {t.title}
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
        <label className="wide">
          Who is eligible
          <textarea rows={3} value={p.eligibility_text ?? ''} placeholder="Savings customers with over ₹1 lakh that stayed in the account for 3 months and no FD with the bank. Leave out anyone below the minimum balance, or flagged NPA or fraud." onChange={(e) => set({ eligibility_text: e.target.value })} />
          <span className="kl-hint">In plain English: who it includes and who it leaves out. After you save, it is turned into a check on the bank’s data and the number eligible shows on the card.</span>
        </label>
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
