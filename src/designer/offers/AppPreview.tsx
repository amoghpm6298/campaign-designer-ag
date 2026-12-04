// How the offer looks in the customer's app (Nimit, 2026-12-03), beside its Setup, as the Hyperface dashboard shows
// it: two tabs, Home display (the card on the app's home page) and Offer display (the page that opens on tapping it).
// Hyperface powers that app too. Drawn from the translation layer's display content (src/data/offerSetup.ts): what
// the content pass wrote (server/offerAgent/creative.ts); what isn't written yet stays blank.
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, Lock, Maximize2, X } from 'lucide-react';
import { apiUrl } from '../api';
import { AgentStar } from '../analyst/AgentStar';
import { termPoints, type DisplayContent } from '../../data/offerSetup';

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** Fill what is missing, from inside the preview (2026-12-04). */
export interface Fill {
  busy: 'content' | 'image' | 'logo' | null;
  writeCopy: () => void;
  makeBanner: () => void;
}

function FillButton({ label, doing, busy, onClick }: { label: string; doing: boolean; busy: boolean; onClick: () => void }) {
  return (
    <button type="button" className="ap-fill" disabled={busy} onClick={onClick}>
      <AgentStar size={13} /> {doing ? 'Working on it…' : label}
    </button>
  );
}

function Banner({ d, tall, fill }: { d: DisplayContent; tall?: boolean; fill?: Fill }) {
  return (
    <div className={`ap-banner${tall ? ' tall' : ''}`} style={{ background: `linear-gradient(135deg, ${d.color}, ${d.color}cc)` }}>
      {d.imageUrl ? (
        <img src={apiUrl(d.imageUrl)} alt="" loading="lazy" />
      ) : fill ? (
        <span className="ap-banner-empty">
          <FillButton label="Generate banner" doing={fill.busy === 'image'} busy={fill.busy !== null} onClick={fill.makeBanner} />
        </span>
      ) : (
        <span className="ap-banner-empty">No image yet</span>
      )}
      <span className="ap-logo" style={{ color: d.color }}>
        {d.logoUrl ? <img src={apiUrl(d.logoUrl)} alt="" /> : d.logoText}
      </span>
    </div>
  );
}

export function AppPreview({ d, actions, fill }: { d: DisplayContent; actions?: ReactNode; fill?: Fill }) {
  const [tab, setTab] = useState<'home' | 'offer'>('home');
  const [aboutOpen, setAboutOpen] = useState(true);
  const [termsOpen, setTermsOpen] = useState(false);
  /** Scrolled past the banner's top: the status bar gets the page's colour, as on a phone. */
  const [scrolled, setScrolled] = useState(false);
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [full]);
  // A sample point on the milestone, to show the progress bar the customer sees.
  const done = d.milestone ? Math.round(d.milestone.threshold * 0.65) : 0;
  const stageOf = (k: 'home' | 'offer', big = false) => (
      <div className={`ap-stage${big ? ' big' : ''}`}>
        {k === 'home' ? (
          <div className="ap-card">
            <Banner d={d} fill={fill} />
            <div className="ap-card-body">
              {d.label && <span className="ap-label">{d.label}</span>}
              {d.title && <b>{d.title}</b>}
              {!d.title && fill && <FillButton label="Write the copy" doing={fill.busy === 'content'} busy={fill.busy !== null} onClick={fill.writeCopy} />}
            </div>
          </div>
        ) : (
          <div className="ap-phone">
            <div className={`ap-screen${scrolled ? ' scrolled' : ''}`}>
              {/* The phone's Dynamic Island only: no clock or signal (2026-12-04), nothing to pull the eye off the offer. */}
              <div className="ap-status" aria-hidden="true">
                <span className="ap-island" />
              </div>
              {/* The banner scrolls with the page, as in the app (2026-12-04); only the status bar stays put. */}
              <div className="ap-scroll" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}>
              <Banner d={d} tall fill={fill} />
              <div className="ap-page">
                {d.bannerTitle && <h3>{d.bannerTitle}</h3>}
                {!d.bannerTitle && fill && <FillButton label="Write the copy" doing={fill.busy === 'content'} busy={fill.busy !== null} onClick={fill.writeCopy} />}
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
  );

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
        <button className="ap-full-btn" onClick={() => setFull(true)} aria-label="See it full screen" title="See it full screen">
          <Maximize2 size={15} />
        </button>
      </div>
      {stageOf(tab)}
      {d.defaulted.length > 0 && !fill && <p className="ap-note">Display content isn't written yet.</p>}
      {actions && <div className="ap-actions">{actions}</div>}
      {/* Full screen (Nimit, 2026-12-04): both views side by side, at full size, in a window over the page. */}
      {full &&
        createPortal(
          <div className="im-back de-back" onMouseDown={(e) => e.target === e.currentTarget && setFull(false)}>
            <div className="im ap-full" role="dialog" aria-modal="true" aria-label="How it looks in the app">
              <header className="im-head">
                <h2>How it looks in the app</h2>
                <button className="fpm-x" onClick={() => setFull(false)} aria-label="Close">
                  <X size={18} />
                </button>
              </header>
              <div className="ap-full-body">
                <figure>
                  <figcaption>Home display</figcaption>
                  {stageOf('home', true)}
                </figure>
                <figure>
                  <figcaption>Offer display</figcaption>
                  {stageOf('offer', true)}
                </figure>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </aside>
  );
}
