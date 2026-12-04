// The chat on the right of a campaign or journey: the Campaign agent / Journey agent (Nimit, 2026-12-03). Same look as
// the page agents' sidebar (analyst/analyst.css: header with the star, collapse to a rail, full page, the mic), with
// what this agent did on each turn folded behind "How we got this", and a cue card that points at the canvas.
// No history or new chat: one item has exactly one conversation, which is its design history.
import { useEffect, useRef, useState } from 'react';
import { MicButton } from '../voice/MicButton';
import { capFirst } from '../capFirst';
import { AlertCircle, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, Eraser, Highlighter, LayoutDashboard, Loader2, Maximize2, MessageCircleQuestion, Minimize2, PanelRightClose, Pencil, Square, Wrench, X } from 'lucide-react';
import { AgentStar } from '../analyst/AgentStar';
import { RichText } from '../RichText';
import { buildTrace } from './logic';
import type { AnswerItem, Focus, V2Event, V2Turn } from './types';

export interface Cue {
  icon: 'question' | 'busy' | 'ready' | 'changed';
  title: string;
  text: string;
  action?: { label: string; run: () => void };
  secondary?: { label: string; run: () => void };
}

/** Collapsed or not is a per-viewer convenience: remembered in this browser only, and harmless if storage is unavailable. */
const COLLAPSE_KEY = 'cd.chatCollapsed';
const readCollapsed = () => {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
};
const writeCollapsed = (v: boolean) => {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0');
  } catch {
    /* not remembered; still works */
  }
};

const STARTERS = ['Get new cardholders to activate their card', 'I want to drive spends during Diwali', 'Convert big-ticket purchases to EMI'];

export function ChatPanel({
  turns,
  live,
  busy,
  cue,
  placeholder,
  onSend,
  locked,
  onShowFocus,
  title = 'Campaign agent',
  noun = 'campaign',
  tenantId = '',
  onClear,
  onStop,
  restore,
}: {
  turns: V2Turn[];
  live: V2Event[];
  busy: boolean;
  cue: Cue | null;
  placeholder: string;
  onSend: (text: string) => void;
  locked?: boolean;
  onShowFocus?: (f: Focus) => void;
  title?: string;
  noun?: string;
  tenantId?: string;
  /** Clear the conversation (archived, never deleted); resolves false when it failed. */
  onClear?: () => Promise<boolean>;
  /** Stop the turn in progress (the Stop button, shown in place of Send while the agent works). */
  onStop?: () => void;
  /** A stopped message, put back in the box to change and send again (n changes each time). */
  restore?: { text: string; n: number } | null;
}) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [full]);
  const [draft, setDraft] = useState('');
  const composeBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!restore) return;
    setDraft(restore.text);
    requestAnimationFrame(() => {
      const el = composeBox.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [restore]);
  const [openAnswers, setOpenAnswers] = useState<AnswerItem[] | null>(null);
  const [collapsed, setCollapsedState] = useState(readCollapsed);
  const [seen, setSeen] = useState(turns.length);
  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    writeCollapsed(v);
    if (!v) setSeen(turns.length);
  };
  // While open, everything is seen; while collapsed, a new reply shows as a dot on the rail.
  useEffect(() => {
    if (!collapsed) setSeen(turns.length);
  }, [collapsed, turns.length]);
  const unread = collapsed && turns.length > seen && turns[turns.length - 1]?.role === 'assistant';
  const endRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, live.length, cue?.title]);
  const submit = () => {
    if (busy || !draft.trim()) return;
    onSend(draft.trim());
    setDraft('');
  };

  // On narrow screens the chat sits under the canvas and is never collapsed.
  const narrow = typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 900px)').matches;
  if (collapsed && !narrow)
    return (
      <aside className="ag-rail cv-agent-rail" aria-label={title}>
        <button className="ag-rail-btn" onClick={() => setCollapsed(false)} aria-label={`Open the ${title}${unread ? ' (new reply)' : ''}`} title={`Open the ${title}`}>
          <AgentStar size={18} />
          {unread && <span className="cv-rail-unread" aria-hidden="true" />}
        </button>
        <span className="ag-rail-label">Ask about this {noun}</span>
      </aside>
    );

  return (
    <aside className={`ag-panel cv-agent${full ? ' full' : ''}`} aria-label={title}>
      <header className="ag-head">
        <span className="ag-title">
          <AgentStar size={16} /> {title}
        </span>
        <span className="ag-head-btns">
          {full && (
            <button className="ag-back" onClick={() => setFull(false)} title="Back (Esc)">
              Back to the {noun}
            </button>
          )}
          {onClear && turns.length > 0 && (
            <button className="ag-icon" onClick={() => setConfirmClear(true)} disabled={busy || clearing} title="Clear chat" aria-label="Clear the chat">
              <Eraser size={16} />
            </button>
          )}
          <button className="ag-icon" onClick={() => setFull((v) => !v)} title={full ? 'Back to the side panel' : 'Full page'} aria-label={full ? 'Back to the side panel' : 'Open as a full page'} aria-pressed={full}>
            {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          {!full && (
            <button className="ag-icon" onClick={() => setCollapsed(true)} title="Collapse" aria-label={`Collapse the ${title}`}>
              <PanelRightClose size={16} />
            </button>
          )}
        </span>
      </header>
      {confirmClear && (
        <div className="cv-agent-clear" role="alertdialog" aria-label="Clear the chat">
          <span>Clear the conversation? The {noun} and its design stay as they are.</span>
          <button
            className="cv-agent-clear-yes"
            disabled={clearing}
            onClick={async () => {
              setClearing(true);
              await onClear?.();
              setClearing(false);
              setConfirmClear(false);
            }}
          >
            {clearing ? 'Clearing…' : 'Clear'}
          </button>
          <button className="cv-agent-clear-no" onClick={() => setConfirmClear(false)}>
            Keep
          </button>
        </div>
      )}
      <div className="ag-body cv-agent-body">
        {!turns.length && (
          <div className="ag-empty">
            <b>What should this {noun} achieve?</b>
            <p>Say it in a sentence. The agent asks a few questions, splits your customers into groups, and builds one {noun} with a path for each. Change anything afterwards by asking here.</p>
            <div className="ag-starters">
              {STARTERS.map((s) => (
                <button key={s} onClick={() => onSend(s)} disabled={busy || locked}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((t, i) =>
          t.role === 'user' ? (
            <div className="cv-msg user" key={i}>
              {t.auto ? (
                <AutoFixNote text={t.content} />
              ) : t.answerSet ? (
                <AnswersBubble items={t.answerSet} onOpen={() => setOpenAnswers(t.answerSet!)} />
              ) : (
                <div className="ag-user cv-agent-user">
                  {t.focus && (
                    <button className="cv-focus-tag" onClick={() => onShowFocus?.(t.focus!)} title="Show this box on the canvas">
                      <Pencil size={11} /> {t.focusLabel ?? 'A box on the workflow'}
                    </button>
                  )}
                  <RichText text={t.content} />
                </div>
              )}
            </div>
          ) : (
            <div className="ag-answer cv-agent-answer" key={i}>
              {(() => {
                const { reply, progress } = splitCommentary(t.content, t.progress);
                return (
                  <>
                    {reply && <RichText text={reply} />}
                    <ToolChips events={t.events ?? []} live={false} finalText={reply} progress={progress} />
                  </>
                );
              })()}
              {t.error && (
                <div className="v2-error">
                  <AlertCircle size={14} /> {t.error}
                </div>
              )}
            </div>
          ),
        )}
        {busy && (
          <div className="ag-answer cv-agent-answer">
            <ToolChips events={live} live finalText="" />
          </div>
        )}
        {cue && (
          <div className={`cv-cue ${cue.icon}`}>
            <div className="cv-cue-top">
              <span className="cv-cue-icon">
                {cue.icon === 'busy' ? (
                  <Loader2 size={15} className="v2-spin" />
                ) : cue.icon === 'question' ? (
                  <MessageCircleQuestion size={15} />
                ) : cue.icon === 'changed' ? (
                  <Highlighter size={15} />
                ) : (
                  <LayoutDashboard size={15} />
                )}
              </span>
              <b>{cue.title}</b>
            </div>
            <p className="cv-cue-text">{cue.text}</p>
            {(cue.action || cue.secondary) && (
              <div className="cv-cue-actions">
                {cue.action && (
                  <button className="cv-cue-btn" onClick={cue.action.run}>
                    {cue.action.label}
                    <ArrowRight size={13} />
                  </button>
                )}
                {cue.secondary && (
                  <button className="cv-cue-link" onClick={cue.secondary.run}>
                    {cue.secondary.label}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>
      {openAnswers && <AnswersModal items={openAnswers} onClose={() => setOpenAnswers(null)} />}
      <form
        className="ag-compose"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          ref={composeBox}
          value={draft}
          placeholder={placeholder}
          onChange={(e) => setDraft(capFirst(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          aria-label={`Ask the ${title}`}
          disabled={busy || locked}
        />
        <MicButton
          value={draft}
          onChange={(v) => setDraft(capFirst(v))}
          onDone={(v) => {
            if (busy || locked || !v.trim()) return;
            onSend(capFirst(v).trim());
            setDraft('');
          }}
          tenantId={tenantId}
          target={composeBox}
          disabled={busy || locked}
        />
        {busy && onStop ? (
          <button key="stop" type="button" className="ag-send ag-stop" onClick={(e) => { e.preventDefault(); onStop(); }} aria-label="Stop" title="Stop, and edit your message">
            <Square size={12} fill="currentColor" />
          </button>
        ) : (
          <button key="send" type="submit" className="ag-send" disabled={busy || locked || !draft.trim()} aria-label="Send">
            {busy ? <Loader2 size={16} className="ag-spin" /> : <ArrowUp size={16} />}
          </button>
        )}
      </form>
    </aside>
  );
}

/**
 * What the agent did on a turn. While it works: one line saying what it is doing now, and its words as they stream.
 * Once done: its steps folded behind "How we got this" (the page agents' pattern), each step openable.
 */
function ToolChips({ events, live, finalText, progress = [] }: { events: V2Event[]; live: boolean; finalText: string; progress?: string[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const items = buildTrace(events);
  const tools = items.filter((it) => it.kind === 'tool');
  const liveText = live ? items.filter((it) => it.kind === 'text').slice(-1)[0] : null;
  if (live) {
    const now = [...tools].reverse().find((t) => t.kind === 'tool' && t.event.status === 'running') ?? tools[tools.length - 1];
    return (
      <>
        {liveText && liveText.kind === 'text' && !finalText && <RichText text={liveText.text} />}
        <div className="ag-step" role="status">
          <Loader2 size={14} className="ag-spin" aria-hidden="true" /> {now && now.kind === 'tool' ? now.event.title : 'Thinking'}…
          {tools.length > 1 && <span className="ag-step-n">{tools.length} steps</span>}
        </div>
      </>
    );
  }
  if (!tools.length && !progress.length) return null;
  const opened = tools.find((t) => t.id === open);
  return (
    <div className="ag-how">
      <button className="ag-how-btn" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
        How we got this <ChevronDown size={13} className={expanded ? 'up' : ''} aria-hidden="true" />
      </button>
      {expanded && (
        <ol className="cv-agent-steps">
          {progress.map((p, i) => (
            <li key={`p${i}`} className="cv-agent-said">
              {p}
            </li>
          ))}
          {tools.map((it) => {
            if (it.kind !== 'tool') return null;
            const e = it.event;
            return (
              <li key={it.id}>
                <button className={`cv-agent-step${open === it.id ? ' on' : ''}${e.status === 'failed' ? ' failed' : ''}`} onClick={() => setOpen(open === it.id ? null : it.id)} title={e.detail ?? e.title}>
                  {e.status === 'failed' ? <AlertCircle size={11} aria-hidden="true" /> : <Check size={11} aria-hidden="true" />} {e.title}
                </button>
                {opened?.id === it.id && <ToolDetail e={e} />}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function ToolDetail({ e }: { e: V2Event }) {
  const [raw, setRaw] = useState(false);
  return (
    <div className="cv-tool-detail">
      {e.detail && <div className="v2-muted">{e.detail}</div>}
      <div className="v2-tool-sec">What it sent</div>
      <Readable value={e.data?.input} />
      {e.data?.result !== undefined && (
        <>
          <div className="v2-tool-sec">What came back</div>
          <Readable value={e.data?.result} />
        </>
      )}
      <button className="v2-link" onClick={() => setRaw((v) => !v)}>
        {raw ? 'Hide raw' : 'Show raw'}
      </button>
      {raw && <pre className="v2-raw">{JSON.stringify(e.data, null, 2)}</pre>}
    </div>
  );
}

/** Renders a tool payload as nested readable lists instead of JSON. */
function Readable({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === undefined || value === null || value === '') return <div className="v2-muted">—</div>;
  if (typeof value !== 'object') return <span>{String(value)}</span>;
  if (depth > 3) return <span className="v2-muted">…</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <div className="v2-muted">none</div>;
    if (value.every((v) => typeof v !== 'object')) return <span>{value.map(String).join(', ')}</span>;
    return (
      <ol className="v2-read">
        {value.slice(0, 30).map((v, i) => (
          <li key={i}>
            <Readable value={v} depth={depth + 1} />
          </li>
        ))}
        {value.length > 30 && <li className="v2-muted">+{value.length - 30} more</li>}
      </ol>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return (
    <dl className="v2-read">
      {entries.slice(0, 30).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            <Readable value={v} depth={depth + 1} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The first 39 characters of a question, then an ellipsis. */
export const shortQuestion = (q: string, max = 39) => {
  const t = q.replace(/\*\*/g, '').trim();
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t;
};

/** Your answers in the chat: one line per question (its start, then your answer). Tap for the full questions. */
function AnswersBubble({ items, onOpen }: { items: AnswerItem[]; onOpen: () => void }) {
  const answered = items.filter((x) => !x.skipped);
  const skipped = items.length - answered.length;
  return (
    <button className="cv-bubble user cv-answers" onClick={onOpen} title="See every question and your answer">
      <span className="cv-answers-head">
        {answered.length ? `Answered ${answered.length}` : 'Skipped the questions'}
        {answered.length && skipped ? ` · skipped ${skipped}` : !answered.length ? ` (${skipped})` : ''}
        <ChevronRight size={14} />
      </span>
      {answered.length > 0 && (
        <span className="cv-answers-rows">
          {items.map((x, i) => (
            <span key={i} className={`cv-answer-row${x.skipped ? ' skipped' : ''}`}>
              <span className="cv-answer-q">{shortQuestion(x.question)}</span>
              <span className="cv-answer-a">{x.skipped ? 'Skipped' : x.answer}</span>
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

function AnswersModal({ items, onClose }: { items: AnswerItem[]; onClose: () => void }) {
  const groups: { aspect: string; items: AnswerItem[] }[] = [];
  for (const it of items) {
    const g = groups.find((x) => x.aspect === it.aspect);
    if (g) g.items.push(it);
    else groups.push({ aspect: it.aspect, items: [it] });
  }
  return (
    <div className="cv-modal-scrim" onClick={onClose}>
      <div className="cv-modal" role="dialog" aria-label="Your answers" onClick={(e) => e.stopPropagation()}>
        <header>
          <b>Your answers</b>
          <button className="cv-icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </header>
        <div className="cv-modal-body">
          {groups.map((g) => (
            <section key={g.aspect}>
              <div className="cv-modal-aspect">{g.aspect}</div>
              {g.items.map((x, i) => (
                <div key={i} className="cv-modal-q">
                  <div className="cv-modal-qtext">{x.question}</div>
                  {x.why && <div className="cv-q-why">{x.why}</div>}
                  {x.skipped ? <div className="cv-modal-skip">Skipped: the agent assumed this and said so</div> : <div className="cv-modal-ans">{x.answer}</div>}
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** An app-written request: shown as what it is, not as the manager speaking. */
function AutoFixNote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const items = text.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  return (
    <button className="cv-autofix" onClick={() => setOpen((v) => !v)}>
      <span className="cv-autofix-head">
        <Wrench size={13} /> Automatic fix · {items.length} problem{items.length === 1 ? '' : 's'} found in the campaign
        <ChevronRight size={13} className={open ? 'rot' : ''} />
      </span>
      {open && (
        <ul>
          {items.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </button>
  );
}

/**
 * The reply and the agent's running commentary, apart (2026-12-03). New turns carry the commentary separately
 * (`progress`, from the server). Turns saved before that had it all in one text: there, leading short paragraphs that
 * read as commentary ("Now let's…", "Clean build.", "All saved…") are folded away, and the rest is the reply.
 */
const COMMENTARY = /^(now\b|let'?s\b|let me\b|next\b|good\b|great\b|clean build|all saved|everything is in place\b(?!.*:)|confirmed\b|done\b|ok\b|okay\b)/i;
export function splitCommentary(content: string, progress?: string[]): { reply: string; progress: string[] } {
  if (progress?.length) return { reply: content, progress };
  const parts = content.split(/\n{2,}|\n(?=[A-Z])/).map((p) => p.trim()).filter(Boolean);
  let k = 0;
  while (k < parts.length - 1 && parts[k].length < 220 && !parts[k].includes('\n') && COMMENTARY.test(parts[k])) k++;
  return k >= 2 ? { reply: parts.slice(k).join('\n\n'), progress: parts.slice(0, k) } : { reply: content, progress: [] };
}
