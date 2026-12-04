// Accounts & cards: the bank's products, by type: credit cards (MARQUEE, ACE, KLICK…), savings accounts and debit
// cards, each with its terms and benefits, and how many are held. Every flow, campaign, offer and benefit is for one
// or more of these, or for all of them. Read-only: the catalogue is the bank's lineup from public sources, so fees,
// rates and rewards are indicative. (Card logos only until 2026-12-02, when Smart Engage became bank-wide.)
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CreditCard, MoreHorizontal, PiggyBank, Wallet, X, type LucideIcon } from 'lucide-react';
import { apiUrl } from './api';
import type { Tenant } from './types';
import { fetchLogos, peekLogos, type LogoView } from './v2/api';

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
/** One tab per product type (Nimit, 2026-12-02: tabs at the top, each with its icon, instead of stacked sections). */
const SECTIONS: { line: NonNullable<LogoView['line']>; title: string; held: string; active: string; Icon: LucideIcon }[] = [
  { line: 'credit_card', title: 'Credit cards', held: 'cards', active: 'activated', Icon: CreditCard },
  { line: 'savings', title: 'Savings accounts', held: 'accounts', active: 'operative', Icon: PiggyBank },
  { line: 'debit_card', title: 'Debit cards', held: 'cards', active: 'activated', Icon: Wallet },
];

export function LogosView({ tenant }: { tenant: Tenant | null }) {
  const [logos, setLogos] = useState<LogoView[] | null>(() => (tenant ? peekLogos(tenant.tenantId) : null));
  const [tab, setTab] = useState<NonNullable<LogoView['line']>>('credit_card');
  const [menu, setMenu] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<LogoView | null>(null);
  // What deactivating the product in the popup would stop, and what keeps running (GET /api/catalogue/deactivate).
  type Affected = { kind: 'journey' | 'campaign' | 'benefit' | 'offer'; id: string; name: string };
  const [impact, setImpact] = useState<{ stops: Affected[]; keeps: Affected[] } | null>(null);
  const [working, setWorking] = useState(false);
  const askDeactivate = (l: LogoView) => {
    setMenu(null);
    setImpact(null);
    setConfirm(l);
    fetch(apiUrl(`/api/catalogue/deactivate?tenantId=${encodeURIComponent(tenant?.tenantId ?? '')}&id=${encodeURIComponent(l.logo_id)}`))
      .then((r) => r.json())
      .then((d) => setImpact(d.error ? { stops: [], keeps: [] } : d))
      .catch(() => setImpact({ stops: [], keeps: [] }));
  };
  const deactivate = async (l: LogoView) => {
    if (!tenant) return;
    setWorking(true);
    const r = await fetch(apiUrl('/api/catalogue/deactivate'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: tenant.tenantId, id: l.logo_id }) })
      .then((x) => x.json())
      .catch(() => ({ ok: false, error: 'Could not reach the server.' }));
    setWorking(false);
    setConfirm(null);
    const n = (r.stopped ?? []).length;
    setNotice(r.ok ? { ok: true, text: `${l.name} deactivated.${n ? ` ${n} item${n === 1 ? '' : 's'} on it stopped.` : ''}` } : { ok: false, text: String(r.error ?? 'Not deactivated.') });
    fetchLogos(tenant.tenantId).then(setLogos).catch(() => undefined);
  };
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!tenant) return;
    setLogos(peekLogos(tenant.tenantId));
    fetchLogos(tenant.tenantId).then(setLogos).catch(() => setLogos([]));
    // The page's agent added, changed, retired or removed a product: show it.
    const made = (e: Event) => (e as CustomEvent<{ tab: string }>).detail?.tab === 'catalogue' && void fetchLogos(tenant.tenantId).then(setLogos).catch(() => undefined);
    window.addEventListener('agent:made', made);
    return () => window.removeEventListener('agent:made', made);
  }, [tenant]);
  if (!tenant) return null;
  const lineOf = (l: LogoView) => l.line ?? 'credit_card';
  // Retire, put back in use, remove: by hand, here (an admin's job: the page's agent only adds and edits).
  const act = async (action: 'retire' | 'unretire' | 'delete', l: LogoView) => {
    setMenu(null);
    setConfirm(null);
    const r = await fetch(apiUrl('/api/catalogue/change'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: tenant.tenantId, action, id: l.logo_id }) })
      .then((x) => x.json())
      .catch(() => ({ ok: false, error: 'Could not reach the server.' }));
    setNotice(r.ok ? { ok: true, text: `${l.name}: ${action === 'delete' ? 'removed' : action === 'retire' ? 'retired' : 'back in use'}. It can be undone from its history (ask the agent).` } : { ok: false, text: String(r.error ?? 'Not changed.') });
    fetchLogos(tenant.tenantId).then(setLogos).catch(() => undefined);
  };
  const nameOf = (id?: string) => (logos ?? []).find((x) => x.logo_id === id)?.name ?? id ?? '';
  return (
    <div className="cd-page">
      {/* Header and tabs stay on screen while the page scrolls (Nimit, 2026-12-03) */}
      <div className="pg-sticky">
      <div className="cd-page-head">
        <div>
          <h1>Accounts &amp; cards</h1>
          <p className="cd-lede">All the bank's product variants enabled on the platform.</p>
        </div>
      </div>
      {logos && !!logos.length && (
        <div className="lg-tabs" role="tablist" aria-label="Product type">
          {SECTIONS.map(({ line, title, Icon }) => (
            <button key={line} role="tab" aria-selected={tab === line} className={tab === line ? 'on' : ''} onClick={() => setTab(line)}>
              <Icon size={15} aria-hidden="true" /> {title} <span>{(logos ?? []).filter((l) => lineOf(l) === line).length}</span>
            </button>
          ))}
        </div>
      )}
      </div>
      {notice && (
        <div className={`lg-notice${notice.ok ? '' : ' bad'}`} role="status">
          {notice.text}
          <button aria-label="Dismiss" onClick={() => setNotice(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {confirm &&
        createPortal(
        <div className="im-back kn-back" onMouseDown={(e) => e.target === e.currentTarget && !working && setConfirm(null)}>
          <div className="lg-confirm" role="dialog" aria-modal="true" aria-labelledby="lg-confirm-t">
            <h2 id="lg-confirm-t">Deactivate {confirm.name}?</h2>
            <p>It can no longer be picked for new journeys, campaigns, offers or benefits. Anything running on this product alone expires now.</p>
            {!impact ? (
              <p className="lg-impact-note">Checking what runs on it…</p>
            ) : (
              <>
                {impact.stops.length > 0 ? (
                  <div className="lg-impact">
                    <b>These expire</b>
                    <ul>
                      {impact.stops.map((a) => (
                        <li key={a.kind + a.id}>
                          <span className="lg-impact-kind">{a.kind}</span> {a.name}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="lg-impact-note">Nothing active runs on this product alone.</p>
                )}
                {impact.keeps.length > 0 && (
                  <div className="lg-impact keeps">
                    <b>These keep running for their other products</b>
                    <ul>
                      {impact.keeps.map((a) => (
                        <li key={a.kind + a.id}>
                          <span className="lg-impact-kind">{a.kind}</span> {a.name}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
            <p className="lg-impact-note">You can put the product back in use later. Anything that expired stays stopped.</p>
            <div className="lg-confirm-actions">
              <button className="cv-btn" onClick={() => setConfirm(null)} disabled={working}>Cancel</button>
              <button className="cv-btn danger" onClick={() => void deactivate(confirm)} disabled={!impact || working}>
                {working ? 'Deactivating…' : 'Deactivate'}
              </button>
            </div>
          </div>
        </div>,
          document.body,
        )}
      {logos === null && <div className="of-empty">Loading products…</div>}
      {logos && !logos.length && <div className="of-empty">No products for this bank yet.</div>}
      {SECTIONS.filter((sec) => sec.line === tab).map((sec) => {
        const items = (logos ?? []).filter((l) => lineOf(l) === sec.line);
        if (!items.length) return logos?.length ? <div key={sec.line} className="of-empty">No {sec.title.toLowerCase()} for this bank yet.</div> : null;
        return (
          <section key={sec.line} className="og-sec" role="tabpanel">
            <div className="lg-grid">
              {items.map((l) => (
                <article key={l.logo_id} className={`lg-card${l.status === 'retired' ? ' retired' : ''}`}>
                  <header>
                    {/* No tier label (Nimit, 2026-12-03: "noise"); the line shows only for a deactivated product. */}
                    {l.status === 'retired' && (
                      <span className="lg-tier">
                        <span className="lg-retired">Deactivated</span>
                      </span>
                    )}
                    <b>{l.name}</b>
                    <span className="lg-net">
                      {l.logo_code && <span className="lg-code">Logo {l.logo_code}</span>}
                      {l.logo_code && l.network ? ' · ' : ''}
                      {l.network}
                    </span>
                    <span className="lg-menu">
                      <button aria-label={`Actions for ${l.name}`} aria-expanded={menu === l.logo_id} onClick={() => setMenu(menu === l.logo_id ? null : l.logo_id)}>
                        <MoreHorizontal size={16} />
                      </button>
                      {menu === l.logo_id && (
                        <span className="lg-menu-list" role="menu">
                          {l.status === 'retired' ? (
                            <button role="menuitem" onClick={() => void act('unretire', l)}>Put back in use</button>
                          ) : (
                            <button role="menuitem" className="danger" onClick={() => askDeactivate(l)}>
                              Deactivate…
                            </button>
                          )}
                        </span>
                      )}
                    </span>
                  </header>
                  <dl>
                    {sec.line === 'savings' ? (
                      <>
                        <dt>Minimum balance</dt>
                        <dd>{l.min_balance ? `${inr(l.min_balance)} average a month` : 'None'}</dd>
                        <dt>Interest</dt>
                        <dd>{l.interest_rate ? `${l.interest_rate}% a year` : '—'}</dd>
                        <dt>Debit card</dt>
                        <dd>{nameOf(l.debit_card)}</dd>
                      </>
                    ) : (
                      <>
                        <dt>Fees</dt>
                        <dd>
                          {l.joining_fee ? `${inr(l.joining_fee)} joining · ` : ''}
                          {l.annual_fee ? `${inr(l.annual_fee)} a year` : 'No annual fee'}
                          {l.fee_waiver ? <span className="lg-sub">{l.fee_waiver}</span> : null}
                        </dd>
                        {l.rewards_rule && (
                          <>
                            <dt>Rewards</dt>
                            <dd>{l.rewards_rule}</dd>
                          </>
                        )}
                        {sec.line === 'debit_card' && l.account && (
                          <>
                            <dt>Comes with</dt>
                            <dd>{nameOf(l.account)}</dd>
                          </>
                        )}
                      </>
                    )}
                    <dt>Benefits</dt>
                    <dd>
                      <ul>
                        {l.key_benefits.map((b) => (
                          <li key={b}>{b}</li>
                        ))}
                      </ul>
                    </dd>
                  </dl>
                </article>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
