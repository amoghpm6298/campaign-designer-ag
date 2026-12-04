// How the offer looks in the customer's app (Nimit, 2026-12-03), beside its Setup, as the Hyperface dashboard shows
// it: two tabs, Home display (the card on the app's home page) and Offer display (the page that opens on tapping it).
// Hyperface powers that app too. Drawn from the translation layer's display content (src/data/offerSetup.ts): what
// the content pass wrote (server/offerAgent/creative.ts); what isn't written yet stays blank.
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, Lock } from 'lucide-react';
import { apiUrl } from '../api';
import { termPoints, type DisplayContent } from '../../data/offerSetup';

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

function Banner({ d, tall }: { d: DisplayContent; tall?: boolean }) {
  return (
    <div className={`ap-banner${tall ? ' tall' : ''}`} style={{ background: `linear-gradient(135deg, ${d.color}, ${d.color}cc)` }}>
      {d.imageUrl ? <img src={apiUrl(d.imageUrl)} alt="" loading="lazy" /> : <span className="ap-banner-empty">No image yet</span>}
      <span className="ap-logo" style={{ color: d.color }}>
        {d.logoUrl ? <img src={apiUrl(d.logoUrl)} alt="" /> : d.logoText}
      </span>
    </div>
  );
}

export function AppPreview({ d, actions }: { d: DisplayContent; actions?: ReactNode }) {
  const [tab, setTab] = useState<'home' | 'offer'>('home');
  const [aboutOpen, setAboutOpen] = useState(true);
  const [termsOpen, setTermsOpen] = useState(false);
  // A sample point on the milestone, to show the progress bar the customer sees.
  const done = d.milestone ? Math.round(d.milestone.threshold * 0.65) : 0;
  return (
    <aside className="ap" aria-label="How it looks in the app">
      <div className="ap-tabs" role="tablist">
        {(
          [
            ['home', 'Home display'],
            ['offer', 'Offer display'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="ap-stage">
        {tab === 'home' ? (
          <div className="ap-card">
            <Banner d={d} />
            <div className="ap-card-body">
              {d.label && <span className="ap-label">{d.label}</span>}
              {d.title && <b>{d.title}</b>}
            </div>
          </div>
        ) : (
          <div className="ap-phone">
            <div className="ap-screen">
              {/* An iPhone's status bar and Dynamic Island, so it reads like the real thing. */}
              <div className="ap-status" aria-hidden="true">
                <span>9:41</span>
                <span className="ap-island" />
                <span className="ap-icons">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
              <Banner d={d} tall />
              <div className="ap-page">
                {d.bannerTitle && <h3>{d.bannerTitle}</h3>}
                {d.bannerDescription && <p className="ap-sub">{d.bannerDescription}</p>}
                {d.milestone && (
                  <div className="ap-progress">
                    <span className="ap-lock" aria-hidden="true">
                      <Lock size={14} />
                    </span>
                    <div>
                      <b>{d.milestone.measure === 'COUNT' ? `${d.milestone.threshold - Math.round(d.milestone.threshold * 0.65)} more transactions to unlock` : `Spend ${inr(d.milestone.threshold - done)} more to unlock`}</b>
                      <span className="ap-bar">
                        <span style={{ width: '65%', background: d.color }} />
                      </span>
                      <span className="ap-ends">
                        <span>{d.milestone.measure === 'COUNT' ? '0' : '₹0'}</span>
                        <span>{d.milestone.measure === 'COUNT' ? d.milestone.threshold : inr(d.milestone.threshold)}</span>
                      </span>
                    </div>
                  </div>
                )}
                <div className="ap-box">
                  <button className="ap-acc" aria-expanded={aboutOpen} onClick={() => setAboutOpen((v) => !v)}>
                    About the offer {aboutOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>
                  {aboutOpen && (
                    <ul>
                      {d.about.map((a) => (
                        <li key={a}>
                          <span style={{ background: d.color }} aria-hidden="true" />
                          {a}
                        </li>
                      ))}
                    </ul>
                  )}
                  <button className="ap-acc" aria-expanded={termsOpen} onClick={() => setTermsOpen((v) => !v)}>
                    Offer terms {termsOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>
                  {termsOpen && (
                    <ul className="ap-terms">
                      {termPoints(d.terms).map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              <div className="ap-cta-bar">
                {d.ctaText && (
                  <span className="ap-cta" style={{ background: d.color }}>
                    {d.ctaText}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {d.defaulted.length > 0 && <p className="ap-note">Display content isn't written yet.</p>}
      {actions && <div className="ap-actions">{actions}</div>}
    </aside>
  );
}
