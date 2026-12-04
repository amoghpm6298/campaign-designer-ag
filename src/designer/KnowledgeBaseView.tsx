// Knowledge Base (Nimit, 2026-12-03): the bank's subjective knowledge, as note cards. Anything the designer must
// obey as a setting (channels, timing, approach, exclusions, delivery) lives on Operations › Communication settings.
//
// Each card is one entry the designer reads on every turn (knowledgeForPrompt), of a kind borrowed from the
// propensity agent's Definitions and Skills:
//   About the bank  pinned at the top
//   Definition      a term and its meaning, used exactly
//   Playbook        how the bank wants something done
//   Note            free knowledge (every entry the app ships with)
// Uploaded documents are cards too. Every card can be switched off: kept here, not sent to the designer.
// Shipped notes can be corrected and restored, never deleted (switch them off instead); your own notes and documents
// can be deleted. The storage is the same overrides file as before, so nothing the designer reads changed shape.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Eye, EyeOff, FileText, Pencil, Trash2, Keyboard, Lightbulb, Mic, MoreHorizontal, Pin, Plus, Search, Upload, X, type LucideIcon } from 'lucide-react';
import { fmtDate } from './time';
import { SUPPORTED_DOC_TYPES, MAX_DOC_BYTES, isSupportedDoc } from './storage';
import { addEntry, changeCount, isUserAdded, removeEntry, revertEntry, setDocuments, setEntryValue, setOff, updateAdded, type KnowledgeOverrides } from './knowledgeStore';
import { MicButton } from './voice/MicButton';
import type { Capabilities, KnowledgeBase, KnowledgeDocument, KnowledgeEntry, Tenant } from './types';
import './designer.css';
import './knowledge.css';

interface Props {
  knowledge: KnowledgeBase;
  seed: KnowledgeBase | null;
  overrides: KnowledgeOverrides;
  capabilities: Capabilities | null;
  onOverrides: (o: KnowledgeOverrides) => void;
  onReset: () => void;
  tenant?: Tenant | null;
}

type Kind = NonNullable<KnowledgeEntry['kind']>;
const KINDS: { key: Kind; label: string; Icon: LucideIcon; topic: string; title: string; body: string }[] = [
  { key: 'note', label: 'General note', Icon: BookOpen, topic: 'Your notes', title: 'e.g. Customers in Tier 2 cities prefer Hindi', body: 'What should the designer know?' },
  { key: 'definition', label: 'Definition', Icon: Lightbulb, topic: 'Definitions', title: 'e.g. Dormant customer', body: 'e.g. No card transaction in the last 90 days.' },
  { key: 'playbook', label: 'Playbook', Icon: FileText, topic: 'Playbooks', title: 'e.g. Festive campaigns', body: 'When it applies, then the steps. e.g. Launch 10 days before the festival. Send a last call 2 days before it ends.' },
  { key: 'about', label: 'About the bank', Icon: Pin, topic: 'About the bank', title: 'e.g. Who we are', body: 'Who the bank serves, what it is known for, what it wants this year.' },
];
const kindOf = (e: KnowledgeEntry): Kind => e.kind ?? 'note';
/**
 * Titles a person would have typed, for the notes the app ships with (Nimit, 2026-12-03: "imagine someone typed them
 * in"). Screen only: the designer still reads each entry under its own label, so nothing it receives changes.
 */
const TITLE: Record<string, string> = {
  'market-country-and-customers': 'Who our customers are',
  'market-currency': 'Writing amounts in rupees',
  'market-regulator': 'The regulator',
  'market-channel-reality': 'Where customers actually read messages',
  'market-competing-for-spend': 'Competing with UPI for spend',
  'market-emi-is-mainstream': 'EMI is mainstream',
  'market-seasonality': 'When people spend',
  'market-language': 'Language and tone',
  'savings-accounts-why-deposits-matter-now': 'Why deposits matter now',
  'savings-accounts-measure-deposits-by-average-balance': 'Measure deposits by average balance',
  'savings-accounts-calendar': 'The savings year',
  'savings-accounts-what-banks-run-today': 'What other banks run today',
  'debit-cards-activation': 'Getting debit cards activated',
  'debit-cards-spend': 'Where debit cards win',
  'debit-cards-benefits-tied-to-the-account': 'Debit benefits follow the balance',
  'events-calendar-2026-11-07-festive-campaign-freeze-begins': 'Festive campaign freeze starts 7 Nov',
  'events-calendar-2026-11-21-festive-campaign-freeze-ends': 'Festive campaign freeze ends 21 Nov',
  'events-calendar-2026-12-01-quarter-end-statement-cycle': 'Quarter-end statements go out 1 Dec',
  'historical-learnings-campaign-performance-history': 'No campaign history yet',
};
const titleOf = (e: KnowledgeEntry) => TITLE[e.id] ?? e.label;
/** What a calendar entry means, in words ("type: freeze" says little on a card). */
const bodyOf = (e: KnowledgeEntry) => (e.id.startsWith('events-calendar-') && /^type:/.test(e.value) ? `${e.label.replace(/^\S+ — /, '')}. ${e.value.replace(/^type:\s*/, 'Type: ')}.` : e.value);
/** Seeded entries that are settings, shown on Communication settings instead. */
const SETTINGS_TOPICS = new Set(['Channel costs & availability', 'Preferences', 'Operational constraints']);
const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`);

type Open = { type: 'entry'; id: string } | { type: 'doc'; id: string } | { type: 'add'; how: 'type' | 'speak' | 'upload' } | null;

export function KnowledgeBaseView({ knowledge, seed, overrides, onOverrides, onReset, tenant }: Props) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Open>(null);
  const [menu, setMenu] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  // One tab per kind, plus documents (Nimit, 2026-12-03: "show as tabs, and I switch between them").
  type KbTab = Kind | 'docs';
  const [kbTab, setKbTab] = useState<KbTab>('note');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const seededIds = useMemo(() => new Set((seed?.entries ?? []).map((e) => e.id)), [seed]);
  const entries = knowledge.entries.filter((e) => !(seededIds.has(e.id) && SETTINGS_TOPICS.has(e.category)));
  const docs = (knowledge.documents ?? []).filter((d) => d.scope === 'shared' || d.scope === tenant?.tenantId);
  const q = query.trim().toLowerCase();
  const match = (s: string) => !q || s.toLowerCase().includes(q);
  const shown = entries.filter((e) => match(`${titleOf(e)} ${e.label} ${e.value} ${e.category}`));
  const shownDocs = docs.filter((d) => match(`${d.filename} ${d.text ?? ''}`));

  const allTopics = [...new Set(entries.map((e) => e.category))].sort();

  const edited = (e: KnowledgeEntry) => !!overrides.overrides[e.id];
  const toggle = (id: string, on: boolean) => onOverrides(setOff(overrides, id, !on));

  async function handleFiles(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    const problems: string[] = [];
    const added: KnowledgeDocument[] = [];
    for (const file of Array.from(files)) {
      const base = { id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, filename: file.name, scope: 'shared' as const, sizeBytes: file.size, uploadedAt: new Date().toISOString() };
      if (!isSupportedDoc(file.name)) {
        problems.push(`${file.name}: this format can't be read yet. Use ${SUPPORTED_DOC_TYPES.join(', ')}.`);
        continue;
      }
      if (file.size > MAX_DOC_BYTES) {
        problems.push(`${file.name}: too large (${fmtSize(file.size)}). The limit is ${fmtSize(MAX_DOC_BYTES)}.`);
        continue;
      }
      try {
        const text = await file.text();
        if (!text.trim()) {
          problems.push(`${file.name}: the file is empty.`);
          continue;
        }
        added.push({ ...base, status: 'ready', text });
      } catch (e) {
        problems.push(`${file.name}: could not be read (${(e as Error).message}).`);
      }
    }
    if (added.length) onOverrides(setDocuments(overrides, [...added, ...(knowledge.documents ?? [])]));
    setErrors(problems);
    setBusy(false);
    if (fileInput.current) fileInput.current.value = '';
    if (added.length) setOpen(null);
  }

  const Card = ({ e }: { e: KnowledgeEntry }) => {
    return (
      <article className={`kn-card${e.off ? ' off' : ''}${kindOf(e) === 'about' ? ' about' : ''}`}>
        <button className="kn-card-body" onClick={() => setOpen({ type: 'entry', id: e.id })}>
          <b>{titleOf(e)}</b>
          <p>{bodyOf(e)}</p>
        </button>
        <footer>
          {confirmDel === e.id ? (
            <span className="kn-del-ask">
              Delete this note?
              <button className="kn-del-yes" onClick={() => (onOverrides(removeEntry(overrides, e.id)), setConfirmDel(null))}>
                Delete
              </button>
              <button className="kn-del-no" onClick={() => setConfirmDel(null)}>
                Keep
              </button>
            </span>
          ) : (
            <>
              <span className="kn-src">{edited(e) || isUserAdded(overrides, e.id) ? `Edited ${e.editedAt ? fmtDate(e.editedAt) : ''}` : ''}</span>
              <span className="kn-card-act">
                <button className="kn-eye kn-hover" aria-label={`Edit "${titleOf(e)}"`} title="Edit" onClick={() => setOpen({ type: 'entry', id: e.id })}>
                  <Pencil size={15} />
                </button>
                <button className="kn-eye kn-hover" aria-label={`Delete "${titleOf(e)}"`} title="Delete" onClick={() => setConfirmDel(e.id)}>
                  <Trash2 size={15} />
                </button>
                <Toggle on={!e.off} onChange={(on) => toggle(e.id, on)} label={`Send "${titleOf(e)}" to the designer`} />
              </span>
            </>
          )}
        </footer>
      </article>
    );
  };
  const DocCard = ({ d }: { d: KnowledgeDocument }) => (
    <article className={`kn-card doc${d.off ? ' off' : ''}`}>
      <button className="kn-card-body" onClick={() => setOpen({ type: 'doc', id: d.id })}>
        <b>{d.filename}</b>
        <p>{d.status === 'ready' ? d.text : `Not readable: ${d.error ?? 'unknown error'}`}</p>
      </button>
      <footer>
        {confirmDel === d.id ? (
          <span className="kn-del-ask">
            Delete this document?
            <button className="kn-del-yes" onClick={() => (onOverrides(setDocuments(overrides, (knowledge.documents ?? []).filter((x) => x.id !== d.id))), setConfirmDel(null))}>
              Delete
            </button>
            <button className="kn-del-no" onClick={() => setConfirmDel(null)}>
              Keep
            </button>
          </span>
        ) : (
          <>
            <span className="kn-src">
              {fmtSize(d.sizeBytes)} · {fmtDate(d.uploadedAt)}
            </span>
            <span className="kn-card-act">
              <button className="kn-eye kn-hover" aria-label={`Delete ${d.filename}`} title="Delete" onClick={() => setConfirmDel(d.id)}>
                <Trash2 size={15} />
              </button>
              <Toggle on={!d.off} onChange={(on) => toggle(d.id, on)} label={`Send ${d.filename} to the designer`} />
            </span>
          </>
        )}
      </footer>
    </article>
  );

  const nothing = !shown.length && !shownDocs.length;
  return (
    <div className="cd-page kn-page">
      {/* Header and tabs stay on screen while the page scrolls (Nimit, 2026-12-03) */}
      <div className="pg-sticky">
      <div className="cd-page-head kn-head">
        <div>
          <h1>Knowledge Base</h1>
          <p className="cd-lede">Custom insights that automatically fine-tune every AI agent across the platform.</p>
        </div>
        <div className="kn-head-act">
          {changeCount(overrides) > 0 && (
            <span className="kn-more">
              <button className="kn-icon" aria-label="More" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
                <MoreHorizontal size={16} />
              </button>
              {menu && (
                <span className="kn-menu" role="menu">
                  <button
                    role="menuitem"
                    className="danger"
                    onClick={() => {
                      setMenu(false);
                      onReset();
                    }}
                  >
                    Reset everything to how it shipped
                  </button>
                </span>
              )}
            </span>
          )}
          <button className="cv-btn primary kn-add" onClick={() => setOpen({ type: 'add', how: kbTab === 'docs' ? 'upload' : 'type' })}>
            <Plus size={15} aria-hidden="true" /> Add to knowledge base
          </button>
        </div>
      </div>
      <div className="lg-tabs kn-tabs" role="tablist" aria-label="Kind of knowledge">
        {([...KINDS.map((k) => [k.key, k.key === 'note' ? 'General notes' : k.key === 'about' ? 'About the bank' : `${k.label}s`, k.Icon] as const), ['docs', 'Documents', FileText] as const]).map(([key, label, Icon]) => (
          <button key={key} role="tab" aria-selected={kbTab === key} className={kbTab === key ? 'on' : ''} onClick={() => setKbTab(key)}>
            <Icon size={15} aria-hidden="true" /> {label} <span>{key === 'docs' ? shownDocs.length : shown.filter((e) => kindOf(e) === key).length}</span>
          </button>
        ))}
      </div>
      </div>

      <input ref={fileInput} type="file" multiple accept={SUPPORTED_DOC_TYPES.join(',')} style={{ display: 'none' }} onChange={(e) => void handleFiles(e.target.files)} />

      <label className="kn-search">
        <Search size={15} aria-hidden="true" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search notes and documents" aria-label="Search the knowledge base" />
      </label>

      {errors.length > 0 && (
        <div className="cd-alert bad" role="alert">
          <b>Not added</b>
          <ul>
            {errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {/* One flat set of notes per tab: your own newest first, then the rest as shipped. */}
      <div className="kn-grid">
        {kbTab === 'docs'
          ? shownDocs.map((d) => <DocCard key={d.id} d={d} />)
          : shown
              .filter((e) => kindOf(e) === kbTab)
              .sort((a, b) => Number(isUserAdded(overrides, b.id)) - Number(isUserAdded(overrides, a.id)) || (isUserAdded(overrides, a.id) ? (b.editedAt ?? '').localeCompare(a.editedAt ?? '') : 0))
              .map((e) => <Card key={e.id} e={e} />)}
      </div>
      {!nothing && (kbTab === 'docs' ? !shownDocs.length : !shown.some((e) => kindOf(e) === kbTab)) && (
        <div className="of-empty kn-empty">
          {q ? 'Nothing here matches that search.' : kbTab === 'docs' ? 'No documents yet.' : `No ${kbTab === 'note' ? 'general notes' : kbTab === 'about' ? 'notes about the bank' : `${KINDS.find((k) => k.key === kbTab)!.label.toLowerCase()}s`} yet.`}{' '}
          <button className="cd-link" onClick={() => setOpen({ type: 'add', how: kbTab === 'docs' ? 'upload' : 'type' })}>
            Add one
          </button>
        </div>
      )}
      {nothing && <div className="of-empty">{q ? 'Nothing matches that search.' : 'Nothing here yet. Add the first thing the designer should know.'}</div>}

      {open?.type === 'add' && (
        <AddPanel
          startKind={kbTab === 'docs' ? 'note' : kbTab}
          how={open.how}
          onHow={(how) => setOpen({ type: 'add', how })}
          topics={allTopics}
          tenantId={tenant?.tenantId ?? ''}
          busy={busy}
          onUpload={() => fileInput.current?.click()}
          onSave={(n) => {
            onOverrides(addEntry(overrides, { category: n.topic, label: n.title, value: n.body, ...(n.kind !== 'note' ? { kind: n.kind } : {}) }));
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.type === 'entry' &&
        (() => {
          const e = knowledge.entries.find((x) => x.id === open.id);
          if (!e) return null;
          return (
            <EntryEditor
              e={e}
              mine={isUserAdded(overrides, e.id)}
              original={seed?.entries.find((x) => x.id === e.id)?.value ?? null}
              topics={allTopics}
              tenantId={tenant?.tenantId ?? ''}
              onSave={(patch) => {
                onOverrides(isUserAdded(overrides, e.id) ? updateAdded(overrides, e.id, patch) : setEntryValue(overrides, e.id, patch.value ?? e.value));
                setOpen(null);
              }}
              onRestore={() => {
                onOverrides(revertEntry(overrides, e.id));
                setOpen(null);
              }}
              onDelete={() => {
                onOverrides(removeEntry(overrides, e.id));
                setOpen(null);
              }}
              onClose={() => setOpen(null)}
            />
          );
        })()}
      {open?.type === 'doc' &&
        (() => {
          const d = docs.find((x) => x.id === open.id);
          if (!d) return null;
          return (
            <Modal title={d.filename} onClose={() => setOpen(null)}>
              <p className="kn-meta">
                {fmtSize(d.sizeBytes)} · uploaded {fmtDate(d.uploadedAt)}
              </p>
              <pre className="kn-doc-text">{d.text ?? d.error}</pre>
              <div className="kn-actions">
                <button
                  className="cv-btn danger"
                  onClick={() => {
                    onOverrides(setDocuments(overrides, (knowledge.documents ?? []).filter((x) => x.id !== d.id)));
                    setOpen(null);
                  }}
                >
                  Delete document
                </button>
                <span className="kn-gap" />
                <button className="cv-btn" onClick={() => setOpen(null)}>
                  Close
                </button>
              </div>
            </Modal>
          );
        })()}
    </div>
  );
}

/** The eye: shown to the designer, or hidden from it (kept here). */
function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button aria-pressed={on} aria-label={label} title={on ? 'The designer reads this. Tap to hide it from the designer.' : 'Hidden from the designer. Tap to use it again.'} className={`kn-eye${on ? '' : ' off'}`} onClick={() => onChange(!on)}>
      {on ? <Eye size={16} /> : <EyeOff size={16} />}
    </button>
  );
}

/** Drawn on document.body, so the backdrop covers the whole window whatever the page's own layout does. */
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="im-back kn-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="kn-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="kn-icon" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** One note's fields: kind, title, topic, the words (with the mic). */
function NoteFields({ kind, setKind, title, setTitle, topic, setTopic, body, setBody, topics, tenantId, lockKind, lockTitle, autoMic }: {
  kind: Kind; setKind?: (k: Kind) => void; title: string; setTitle?: (v: string) => void; topic: string; setTopic?: (v: string) => void;
  body: string; setBody: (v: string) => void; topics: string[]; tenantId: string; lockKind?: boolean; lockTitle?: boolean; autoMic?: boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const k = KINDS.find((x) => x.key === kind)!;
  return (
    <div className="kn-fields">
      {!lockKind && setKind && (
        <div className="kn-kinds" role="radiogroup" aria-label="Kind">
          {KINDS.map((x) => (
            <button key={x.key} role="radio" aria-checked={kind === x.key} className={kind === x.key ? 'on' : ''} onClick={() => setKind(x.key)}>
              <x.Icon size={13} aria-hidden="true" /> {x.label}
            </button>
          ))}
        </div>
      )}
      {!lockTitle && (
        <label>
          <span>Title</span>
          <input value={title} onChange={(e) => setTitle?.(e.target.value)} placeholder={k.title} autoFocus={!autoMic} />
        </label>
      )}
      {kind === 'note' && setTopic && (
        <label>
          <span>Topic</span>
          <input value={topic} list="kn-topics" onChange={(e) => setTopic(e.target.value)} placeholder="Your notes" />
          <datalist id="kn-topics">
            {topics.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
      )}
      <label>
        <span>{kind === 'definition' ? 'What it means' : kind === 'playbook' ? 'When it applies, and the steps' : 'Note'}</span>
        <div className="kn-body">
          <textarea ref={box} value={body} onChange={(e) => setBody(e.target.value)} placeholder={k.body} rows={kind === 'playbook' ? 9 : 6} />
          <MicButton value={body} onChange={setBody} tenantId={tenantId} target={box} />
        </div>
        {autoMic && <small className="kn-hint">Tap the mic and speak. Your words land here for you to tidy.</small>}
      </label>
    </div>
  );
}

function AddPanel({ startKind, how, onHow, topics, tenantId, busy, onUpload, onSave, onClose }: {
  startKind: Kind; how: 'type' | 'speak' | 'upload'; onHow: (h: 'type' | 'speak' | 'upload') => void; topics: string[]; tenantId: string; busy: boolean;
  onUpload: () => void; onSave: (n: { kind: Kind; title: string; topic: string; body: string }) => void; onClose: () => void;
}) {
  const [kind, setKind] = useState<Kind>(startKind);
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [body, setBody] = useState('');
  const k = KINDS.find((x) => x.key === kind)!;
  const ready = title.trim() && body.trim();
  return (
    <Modal title="Add to knowledge base" onClose={onClose}>
      <div className="kn-how" role="tablist" aria-label="How">
        {(
          [
            ['type', 'Type', Keyboard],
            ['speak', 'Speak', Mic],
            ['upload', 'Upload a document', Upload],
          ] as const
        ).map(([key, label, Icon]) => (
          <button key={key} role="tab" aria-selected={how === key} className={how === key ? 'on' : ''} onClick={() => onHow(key)}>
            <Icon size={15} aria-hidden="true" /> {label}
          </button>
        ))}
      </div>
      {how === 'upload' ? (
        <div className="kn-upload">
          <FileText size={28} aria-hidden="true" />
          <b>Brand guidelines, tone of voice, product rules, past learnings</b>
          <p>
            {SUPPORTED_DOC_TYPES.join(', ')} up to {fmtSize(MAX_DOC_BYTES)}. It shows here as a card, and the designer reads it with everything else.
          </p>
          <button className="cv-btn primary" onClick={onUpload} disabled={busy}>
            {busy ? 'Reading…' : 'Choose files'}
          </button>
        </div>
      ) : (
        <>
          <NoteFields kind={kind} setKind={setKind} title={title} setTitle={setTitle} topic={topic} setTopic={setTopic} body={body} setBody={setBody} topics={topics} tenantId={tenantId} autoMic={how === 'speak'} />
          <div className="kn-actions">
            <span className="kn-gap" />
            <button className="cv-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="cv-btn primary" disabled={!ready} onClick={() => onSave({ kind, title: title.trim(), topic: kind === 'note' ? topic.trim() || 'Your notes' : k.topic, body: body.trim() })}>
              Add {k.label.toLowerCase()}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function EntryEditor({ e, mine, original, topics, tenantId, onSave, onRestore, onDelete, onClose }: {
  e: KnowledgeEntry; mine: boolean; original: string | null; topics: string[]; tenantId: string;
  onSave: (p: Partial<Pick<KnowledgeEntry, 'label' | 'category' | 'value' | 'kind'>>) => void; onRestore: () => void; onDelete: () => void; onClose: () => void;
}) {
  const [kind, setKind] = useState<Kind>(e.kind ?? 'note');
  const [title, setTitle] = useState(mine ? e.label : titleOf(e));
  const [topic, setTopic] = useState(e.category);
  const [body, setBody] = useState(e.value);
  const [confirm, setConfirm] = useState(false);
  const k = KINDS.find((x) => x.key === kind)!;
  const changedFromShipped = !mine && original !== null && original !== e.value;
  return (
    <Modal title={mine ? 'Edit note' : titleOf(e)} onClose={onClose}>
      <NoteFields
        kind={kind}
        setKind={mine ? setKind : undefined}
        title={title}
        setTitle={mine ? setTitle : undefined}
        topic={topic}
        setTopic={mine ? setTopic : undefined}
        body={body}
        setBody={setBody}
        topics={topics}
        tenantId={tenantId}
        lockKind={!mine}
        lockTitle={!mine}
      />

      {changedFromShipped && (
        <p className="kn-meta">
          You changed this.{' '}
          <button className="cd-link" onClick={onRestore}>
            Restore the original
          </button>
        </p>
      )}
      <div className="kn-actions">
        {(confirm ? (
            <span className="kn-confirm">
              Delete this note?
              <button className="cv-btn danger" onClick={onDelete}>
                Delete
              </button>
              <button className="cv-btn" onClick={() => setConfirm(false)}>
                Keep
              </button>
            </span>
          ) : (
            <button className="cd-link danger" onClick={() => setConfirm(true)}>
              Delete note
            </button>
          ))}
        <span className="kn-gap" />
        <button className="cv-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="cv-btn primary"
          disabled={!title.trim() || !body.trim()}
          onClick={() => onSave(mine ? { label: title.trim(), category: kind === 'note' ? topic.trim() || 'Your notes' : k.topic, value: body.trim(), kind: kind === 'note' ? undefined : kind } : { value: body.trim() })}
        >
          Save
        </button>
      </div>
    </Modal>
  );
}
