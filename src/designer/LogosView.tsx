// Accounts & cards: the bank's products, by type: credit cards (MARQUEE, ACE, KLICK…), savings accounts and debit
// cards, each with its terms and benefits, and how many are held. Every flow, campaign, offer and benefit is for one
// or more of these, or for all of them. Read-only: the catalogue is the bank's lineup from public sources, so fees,
// rates and rewards are indicative. (Card logos only until 2026-12-02, when Smart Engage became bank-wide.)
import { useEffect, useState } from 'react';
import { CreditCard, MoreHorizontal, PiggyBank, Wallet, X, type LucideIcon } from 'lucide-react';
import { apiUrl } from './api';
import type { Tenant } from './types';
import { fetchLogos, type LogoView } from './v2/api';

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
/** One tab per product type (Nimit, 2026-12-02: tabs at the top, each with its icon, instead of stacked sections). */
const SECTIONS: { line: NonNullable<LogoView['line']>; title: string; held: string; active: string; Icon: LucideIcon }[] = [
  { line: 'credit_card', title: 'Credit cards', held: 'cards', active: 'activated', Icon: CreditCard },
  { line: 'savings', title: 'Savings accounts', held: 'accounts', active: 'operative', Icon: PiggyBank },
  { line: 'debit_card', title: 'Debit cards', held: 'cards', active: 'activated', Icon: Wallet },
];

export function LogosView({ tenant }: { tenant: Tenant | null }) {
  const [logos, setLogos] = useState<LogoView[] | null>(null);
  const [tab, setTab] = useState<NonNullable<LogoView['line']>>('credit_card');
  const [menu, setMenu] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<LogoView | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!tenant) return;
    setLogos(null);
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
      <div className="cd-page-head">
        <div>
          <h1>Accounts &amp; cards</h1>
        </div>
      </div>
      {notice && (
        <div className={`lg-notice${notice.ok ? '' : ' bad'}`} role="status">
          {notice.text}
          <button aria-label="Dismiss" onClick={() => setNotice(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {confirm && (
        <div className="im-back" onMouseDown={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="lg-confirm" role="dialog" aria-modal="true" aria-labelledby="lg-confirm-t">
            <h2 id="lg-confirm-t">Remove {confirm.name}?</h2>
            <p>It goes from the bank's products for everything: journeys, campaigns, offers and benefits. It is refused if anything uses it or customers hold it; retire it instead then. A removal can be undone from its history.</p>
            <div className="lg-confirm-actions">
              <button className="cv-btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="cv-btn danger" onClick={() => void act('delete', confirm)}>Remove</button>
            </div>
          </div>
        </div>
      )}
      {logos === null && <div className="of-empty">Loading products…</div>}
      {logos && !logos.length && <div className="of-empty">No products for this bank yet.</div>}
      {logos && !!logos.length && (
        <div className="lg-tabs" role="tablist" aria-label="Product type">
          {SECTIONS.map(({ line, title, Icon }) => (
            <button key={line} role="tab" aria-selected={tab === line} className={tab === line ? 'on' : ''} onClick={() => setTab(line)}>
              <Icon size={15} aria-hidden="true" /> {title} <span>{(logos ?? []).filter((l) => lineOf(l) === line).length}</span>
            </button>
          ))}
        </div>
      )}
      {SECTIONS.filter((sec) => sec.line === tab).map((sec) => {
        const items = (logos ?? []).filter((l) => lineOf(l) === sec.line);
        if (!items.length) return logos?.length ? <div key={sec.line} className="of-empty">No {sec.title.toLowerCase()} for this bank yet.</div> : null;
        const total = items.reduce((n, l) => n + (l.cards ?? 0), 0);
        return (
          <section key={sec.line} className="og-sec" role="tabpanel">
            <div className="lg-grid">
              {items.map((l) => (
                <article key={l.logo_id} className={`lg-card${l.status === 'retired' ? ' retired' : ''}`}>
                  <header>
                    <span className="lg-tier">
                      {l.tier}
                      {l.status === 'retired' && <span className="lg-retired">Retired</span>}
                    </span>
                    <b>{l.name}</b>
                    {l.network && <span className="lg-net">{l.network}</span>}
                    <span className="lg-menu">
                      <button aria-label={`Actions for ${l.name}`} aria-expanded={menu === l.logo_id} onClick={() => setMenu(menu === l.logo_id ? null : l.logo_id)}>
                        <MoreHorizontal size={16} />
                      </button>
                      {menu === l.logo_id && (
                        <span className="lg-menu-list" role="menu">
                          {l.status === 'retired' ? (
                            <button role="menuitem" onClick={() => void act('unretire', l)}>Put back in use</button>
                          ) : (
                            <button role="menuitem" onClick={() => void act('retire', l)}>Retire</button>
                          )}
                          <button role="menuitem" className="danger" onClick={() => (setMenu(null), setConfirm(l))}>
                            Remove…
                          </button>
                        </span>
                      )}
                    </span>
                  </header>
                  {l.cards != null && (
                    <div className="lg-counts">
                      <span>
                        <b>{l.cards.toLocaleString('en-IN')}</b> {sec.held}
                        {total ? ` · ${Math.round((100 * l.cards) / total)}%` : ''}
                      </span>
                      <span>
                        <b>{(l.activated ?? 0).toLocaleString('en-IN')}</b> {sec.active}
                      </span>
                    </div>
                  )}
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
