// Edit the display elements of an offer or benefit by hand (Nimit, 2026-12-04: "full ops control"). Every field the
// customer reads can be typed over; the banner and the logo can be removed, uploaded from the computer or drawn by
// the image model. The AI buttons sit next to the field they fill. Nothing is saved until Save: a drafted line or a
// drawn image only fills the form (POST /api/incentives/display with draft), and Save writes it all at once.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ImageIcon, Loader2, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import { AgentStar } from '../analyst/AgentStar';
import { apiUrl } from '../api';

type Fields = {
  bannerTitle: string;
  bannerDescription: string;
  label: string;
  title: string;
  description: string;
  about: string;
  ctaText: string;
  ctaLink: string;
  displayColor: string;
  illustrationUrl: string;
  logoUrl: string;
};
type CopyKey = 'bannerTitle' | 'bannerDescription' | 'label' | 'title' | 'description' | 'about' | 'ctaText';

const COPY: { key: CopyKey; label: string; long?: boolean; hint?: string }[] = [
  { key: 'bannerTitle', label: 'Banner title' },
  { key: 'bannerDescription', label: 'Banner description', long: true },
  { key: 'label', label: 'Card label' },
  { key: 'title', label: 'Display title' },
  { key: 'description', label: 'Description', long: true },
  { key: 'about', label: 'About the offer', long: true, hint: 'One point per line.' },
  { key: 'ctaText', label: 'Button text' },
];

const post = async (path: string, body: unknown) =>
  (await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json())
    .catch(() => ({ ok: false, error: 'Could not reach the server.' }))) as { ok: boolean; error?: string; imageError?: string; url?: string; display?: Record<string, unknown> };

/** A file from the computer, as a data URL. */
const readFile = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error('The file could not be read.'));
    r.readAsDataURL(f);
  });

export function DisplayEditor({ tenantId, id, noun, display, onClose, onSaved }: { tenantId: string; id: string; noun: string; display: Record<string, unknown>; onClose: () => void; onSaved: () => void }) {
  const str = (k: string) => (typeof display[k] === 'string' ? (display[k] as string) : '');
  const [f, setF] = useState<Fields>(() => ({
    bannerTitle: str('bannerTitle'),
    bannerDescription: str('bannerDescription'),
    label: str('label'),
    title: str('title'),
    description: str('description'),
    about: Array.isArray(display.about) ? (display.about as unknown[]).map(String).join('\n') : '',
    ctaText: str('ctaText'),
    ctaLink: str('ctaLink'),
    displayColor: str('displayColor'),
    illustrationUrl: str('illustrationUrl'),
    logoUrl: str('logoUrl'),
  }));
  const set = (k: keyof Fields, v: string) => setF((x) => ({ ...x, [k]: v }));
  // What each field held before, newest last, so any change can be undone (Nimit, 2026-12-04): a drafted line, a
  // typed edit, a drawn, uploaded or removed image. Earlier images stay on disk, so going back to one just works.
  const [hist, setHist] = useState<Partial<Record<keyof Fields, string[]>>>({});
  const remember = (k: keyof Fields, before: string) => setHist((h) => ({ ...h, [k]: [...(h[k] ?? []), before].slice(-20) }));
  /** Sets a field and remembers what it held, unless nothing changed. */
  const latest = useRef(f);
  latest.current = f;
  const change = (k: keyof Fields, v: string) => {
    const before = latest.current[k];
    if (before === v) return;
    remember(k, before);
    latest.current = { ...latest.current, [k]: v };
    set(k, v);
  };
  const undo = (k: keyof Fields) => {
    const stack = hist[k] ?? [];
    if (!stack.length) return;
    set(k, stack[stack.length - 1]);
    setHist((h) => ({ ...h, [k]: stack.slice(0, -1) }));
  };
  // A typed edit is remembered as one step: the value when the field was entered, kept when it is left changed.
  const typedFrom = useRef<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, onClose]);

  /** Drafts the copy and fills one field (or every copy field), without saving. */
  const writeCopy = async (only: CopyKey | 'all') => {
    setBusy(only);
    setErr(null);
    const r = await post('/api/incentives/display', { tenantId, id, content: true, draft: true });
    setBusy(null);
    if (!r.ok || !r.display) return setErr(r.error ?? 'Nothing was written.');
    const d = r.display;
    const val = (k: CopyKey) => (k === 'about' ? (Array.isArray(d.about) ? (d.about as unknown[]).map(String).join('\n') : '') : String(d[k] ?? ''));
    if (only === 'all') {
      for (const c of COPY) change(c.key, val(c.key));
      if (!f.displayColor && d.displayColor) change('displayColor', String(d.displayColor));
    } else change(only, val(only));
  };
  /** Draws a new banner or logo, shown here; the offer keeps its current one until Save. */
  const draw = async (which: 'banner' | 'logo') => {
    setBusy(which);
    setErr(null);
    const r = await post('/api/incentives/display', { tenantId, id, [which === 'banner' ? 'image' : 'logo']: true, draft: true });
    setBusy(null);
    const url = r.display?.[which === 'banner' ? 'illustrationUrl' : 'logoUrl'];
    if (!r.ok || typeof url !== 'string') return setErr(r.imageError ?? r.error ?? 'Nothing was drawn.');
    change(which === 'banner' ? 'illustrationUrl' : 'logoUrl', url);
  };
  const upload = async (which: 'banner' | 'logo', file: File | undefined) => {
    if (!file) return;
    if (file.size > 8_000_000) return setErr('That image is too large. Use one under 8 MB.');
    setBusy(`up-${which}`);
    setErr(null);
    const r = await post('/api/incentives/display/upload', { tenantId, id, which, data: await readFile(file).catch(() => '') });
    setBusy(null);
    if (!r.ok || !r.url) return setErr(r.error ?? 'The image was not uploaded.');
    change(which === 'banner' ? 'illustrationUrl' : 'logoUrl', r.url);
  };
  const save = async () => {
    setBusy('save');
    setErr(null);
    const r = await post('/api/incentives/display/save', { tenantId, id, display: { ...f, about: f.about.split('\n').map((s) => s.trim()).filter(Boolean) } });
    setBusy(null);
    if (!r.ok) return setErr(r.error ?? 'Not saved.');
    onSaved();
    onClose();
  };

  const typed = (k: keyof Fields) => ({
    onFocus: () => (typedFrom.current = f[k]),
    onBlur: () => {
      if (typedFrom.current !== null && typedFrom.current !== f[k]) remember(k, typedFrom.current);
      typedFrom.current = null;
    },
  });

  const ai = (label: string, on: () => void, key: string) => (
    <button type="button" className="de-ai" disabled={busy !== null} onClick={on} title={label}>
      <AgentStar size={12} /> {busy === key ? 'Writing…' : label}
    </button>
  );

  const image = (which: 'banner' | 'logo') => {
    const k = which === 'banner' ? 'illustrationUrl' : 'logoUrl';
    const url = f[k];
    return (
      <div className="de-field">
        <div className="de-label-row">
          <span className="de-label">{which === 'banner' ? 'Banner image' : 'Logo'}</span>
          <span className="de-tools">
            <button type="button" className="de-ai" disabled={busy !== null} onClick={() => void draw(which)}>
              <AgentStar size={12} /> {busy === which ? 'Generating…' : url ? `New ${which}` : `Generate ${which}`}
            </button>
            <label className={`de-tool${busy !== null ? ' off' : ''}`}>
              <Upload size={12} aria-hidden="true" /> {busy === `up-${which}` ? 'Uploading…' : 'Upload'}
              <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy !== null} onChange={(e) => (void upload(which, e.target.files?.[0]), (e.target.value = ''))} />
            </label>
            {!!hist[k]?.length && (
              <button type="button" className="de-tool" disabled={busy !== null} onClick={() => undo(k)} title={`Back to the ${which} before`}>
                <RotateCcw size={12} aria-hidden="true" /> Undo
              </button>
            )}
            {url && (
              <button type="button" className="de-tool warn" disabled={busy !== null} onClick={() => change(k, '')}>
                <Trash2 size={12} aria-hidden="true" /> Remove
              </button>
            )}
          </span>
        </div>
        <div className={`de-img ${which}${url ? '' : ' empty'}`}>
          {url ? (
            <img src={apiUrl(url)} alt="" />
          ) : (
            <span className="de-img-empty">
              <ImageIcon size={which === 'logo' ? 22 : 30} aria-hidden="true" />
              {which === 'banner' && <span>No banner yet</span>}
            </span>
          )}
        </div>
      </div>
    );
  };

  // On document.body, so it covers the page agent too (the page is its own stacking layer).
  return createPortal(
    <div className="im-back de-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={box} className="im de" role="dialog" aria-modal="true" aria-labelledby="de-title" tabIndex={-1}>
        <header className="im-head">
          <div>
            <h2 id="de-title">Edit display elements</h2>
            <p className="de-sub">What the customer sees in the app for this {noun}. Changes show in the app once you save.</p>
          </div>
          <button className="fpm-x" onClick={onClose} aria-label="Close" disabled={busy !== null}>
            <X size={18} />
          </button>
        </header>
        <div className="im-body">
          <div className="de-section-head">
            <h3>Copy</h3>
            {ai('Write all the copy', () => void writeCopy('all'), 'all')}
          </div>
          {COPY.map((c) => (
            <div key={c.key} className="de-field">
              <label className="de-label" htmlFor={`de-${c.key}`}>
                {c.label}
              </label>
              {/* Quiet: the AI mark and undo sit inside the box, at its end, in grey (Nimit, 2026-12-04). */}
              <div className="de-box">
                {c.long ? (
                  <textarea id={`de-${c.key}`} rows={c.key === 'about' ? 3 : 2} value={f[c.key]} onChange={(e) => set(c.key, e.target.value)} {...typed(c.key)} />
                ) : (
                  <input id={`de-${c.key}`} value={f[c.key]} onChange={(e) => set(c.key, e.target.value)} {...typed(c.key)} />
                )}
                <span className="de-in">
                  {!!hist[c.key]?.length && (
                    <button type="button" className="de-icon" disabled={busy !== null} onClick={() => undo(c.key)} title="Undo" aria-label={`Undo ${c.label}`}>
                      <RotateCcw size={14} aria-hidden="true" />
                    </button>
                  )}
                  <button type="button" className="de-icon" disabled={busy !== null} onClick={() => void writeCopy(c.key)} title="Write with AI" aria-label={`Write ${c.label} with AI`}>
                    {busy === c.key ? <Loader2 size={14} className="ag-spin" aria-hidden="true" /> : <AgentStar size={14} />}
                  </button>
                </span>
              </div>
              {c.hint && <span className="de-hint">{c.hint}</span>}
            </div>
          ))}
          <div className="de-row2">
            <div className="de-field">
              <label className="de-label" htmlFor="de-link">
                Button link
              </label>
              <input id="de-link" placeholder="https://" value={f.ctaLink} onChange={(e) => set('ctaLink', e.target.value)} {...typed('ctaLink')} />
            </div>
            <div className="de-field">
              <label className="de-label" htmlFor="de-color">
                Colour
              </label>
              <span className="de-color">
                <input type="color" aria-label="Pick a colour" value={/^#[0-9a-f]{6}$/i.test(f.displayColor) ? f.displayColor : '#1d4ed8'} onChange={(e) => set('displayColor', e.target.value.toUpperCase())} />
                <input id="de-color" placeholder="#1D4ED8" value={f.displayColor} onChange={(e) => set('displayColor', e.target.value)} {...typed('displayColor')} />
              </span>
            </div>
          </div>
          <div className="de-section-head">
            <h3>Images</h3>
          </div>
          {image('banner')}
          {image('logo')}
        </div>
        <footer className="im-actions">
          {err && <p className="de-err">{err}</p>}
          <button className="ot-cancel" onClick={onClose} disabled={busy !== null}>
            Cancel
          </button>
          <button className="ot-go" onClick={() => void save()} disabled={busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
