// The page's agent, in a chat down the right-hand side of Benefits / CVP, Offers, Flows and Campaigns. It analyses
// the page's items, shows charts, builds dashboards and drafts new items (drafts only: a person approves). Collapsed
// to a slim rail when you're done; whether it's open is remembered per browser.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, FileText, History, LayoutDashboard, Loader2, Maximize2, Minimize2, PanelRightClose, Plus, Square, Trash2, TriangleAlert } from 'lucide-react';
import { Markdown } from '../v2/Markdown';
import { ChartCard } from '../v2/AnalyticsView';
import { agentMadeSomething, deleteChat, fetchChat, fetchChats, undoChange, runAnalystTurn, TAB_NOUN, TAB_TITLE, type AnalystChat, type ChangeCard, type ChatMessage, type DraftRecord, type QueryRecord, type Tab } from './api';
import '../v2/v2.css';
import './analyst.css';
import { AgentStar } from './AgentStar';
import { MicButton } from '../voice/MicButton';
import { capFirst } from '../capFirst';
import { apiUrl } from '../api';
import { useRotating } from '../useRotating';

const OPEN_KEY = 'se.agentSidebar.open';
/** The Ops tabs: their agents change things live, and have no dashboards. */
/** A drafted item's kind in the manager's words: an always-on flow is a journey (2026-12-02). */
const kindWord = (k: string) => (k === 'flow' ? 'journey' : k);
const OPS_TABS = new Set<Tab>(['offerings', 'links', 'knowledge', 'catalogue', 'events', 'cohorts', 'budgets']);
const lastChatKey = (tenantId: string, tab: Tab, focusId = '') => `se.agentSidebar.chat.${tenantId}.${tab}${focusId ? `.${focusId}` : ''}`;
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string | null) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* private window: not remembered */
  }
};

export function AgentSidebar({ tenantId, tab, onOpenItem, focus = null, compose = null, onComposed }: { tenantId: string; tab: Tab; onOpenItem: (d: DraftRecord) => void; focus?: { id: string; label: string } | null; compose?: string | null; onComposed?: () => void }) {
  // On an open benefit or offer, the agent is that item's agent: it answers about the one item (Nimit, 2026-12-04).
  const one = focus ? (tab === 'benefits' ? 'benefit' : 'offer') : null;
  // What you can ask, in turn (2026-12-04).
  const hint = useRotating(focus ? [`Ask about this ${one}…`, 'Ask for a change…', 'Discuss new ideas…', 'Ask who it suits best…'] : [`Ask about your ${TAB_NOUN[tab]}…`, 'Ask for a change…', 'Discuss new ideas…', 'Build a dashboard…']);
  const focusId = focus?.id ?? '';
  const [open, setOpen] = useState(() => read(OPEN_KEY) !== '0');
  // Open on every page (Nimit, 2026-12-03): collapsing hides it on this page only; moving to another page opens it again.
  useEffect(() => {
    setOpen(true);
  }, [tab]);
  /** Expanded to a full page, for a longer look; collapse (or Esc) brings it back to the side. */
  const [full, setFull] = useState(false);
  const [chat, setChat] = useState<AnalystChat | null>(null);
  const [chats, setChats] = useState<{ id: string; title: string; updatedAt: string }[]>([]);
  const [starters, setStarters] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<ChatMessage | null>(null);
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // One line to start; it grows with what is typed, up to the CSS max-height, then scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);
  const noun = TAB_NOUN[tab];
  // Sent here from a benefit or offer ("Use in a journey"): full page, a new chat, the ask in the box (2026-12-04).
  const composing = useRef(false);
  useEffect(() => {
    if (!compose) return;
    composing.current = true;
    setOpen(true);
    setFull(true);
    setChat(null);
    setLive(null);
    setText(compose);
    onComposed?.();
    setTimeout(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 80);
  }, [compose]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusStarters = focus
    ? [`How is ${focus.label} doing this month?`, `What has this ${one} cost us, by card?`, `Who uses it most, and who doesn't?`]
    : [];

  const setOpenSaved = (v: boolean) => {
    setOpen(v);
    write(OPEN_KEY, v ? '1' : '0');
  };

  // Each page has its own agent: its latest chat comes back when you return to the page.
  useEffect(() => {
    let alive = true;
    setChat(null);
    setLive(null);
    setError('');
    setShowHistory(false);
    fetchChats(tenantId, tab)
      .then((r) => {
        if (!alive) return;
        setChats(r.chats);
        setStarters(r.starters);
        const last = read(lastChatKey(tenantId, tab, focusId));
        // Opened to start something new (compose): a fresh chat, not the last one.
        if (composing.current) return;
        if (last && r.chats.some((c) => c.id === last)) fetchChat(tenantId, tab, last).then((c) => alive && setChat(c)).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [tenantId, tab]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [chat, live?.text, live?.charts?.length, step]);

  // The turn in progress, so Stop can cancel it: its request, its chat (once the server has named it), and what was asked.
  const turn = useRef<{ ctrl: AbortController; chatId: string; question: string; hadChat: boolean; stopped: boolean } | null>(null);
  /** Stop (Nimit, 2026-12-04): cancel the turn and put the question back in the box, to change and send again. */
  const stopTurn = () => {
    const t = turn.current;
    if (!t) return;
    t.stopped = true;
    if (t.chatId) void fetch(apiUrl('/api/analyst/stop'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: t.chatId }) }).catch(() => undefined);
    t.ctrl.abort();
    setChat((c) => (!c ? c : !t.hadChat ? null : { ...c, messages: c.messages.slice(0, -1) }));
    setLive(null);
    setBusy(false);
    setStep('');
    setText(t.question);
    turn.current = null;
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const send = async (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    const me = { ctrl: new AbortController(), chatId: chat?.id ?? '', question, hadChat: !!chat?.id, stopped: false };
    turn.current = me;
    setText('');
    setError('');
    setBusy(true);
    setStep('Thinking');
    const mine: ChatMessage = { role: 'user', text: question, at: new Date().toISOString() };
    const answer: ChatMessage = { role: 'assistant', text: '', at: '', queries: [], charts: [], drafts: [], dashboards: [], changes: [] };
    setChat((c) => (c ? { ...c, messages: [...c.messages, mine] } : { id: '', tab, title: question, updatedAt: '', messages: [mine] }));
    setLive({ ...answer });
    const update = (fn: (a: ChatMessage) => void) => {
      fn(answer);
      setLive({ ...answer, queries: [...answer.queries!], charts: [...answer.charts!], drafts: [...answer.drafts!], dashboards: [...answer.dashboards!], changes: [...answer.changes!] });
    };
    try {
      const done = await runAnalystTurn(tenantId, tab, chat?.id || null, question, {
        chat: (id) => {
          me.chatId = id;
          write(lastChatKey(tenantId, tab, focusId), id);
        },
        text: (t) => update((a) => (a.text += t)),
        // A tool is running: anything said before it was thinking aloud, not the answer.
        step: (label) => {
          setStep(label);
          update((a) => (a.text = ''));
        },
        query: (qr) => update((a) => a.queries!.push(qr)),
        chart: (c) => update((a) => a.charts!.push(c)),
        draft: (d) => {
          update((a) => a.drafts!.push(d));
          agentMadeSomething(tab);
        },
        dashboard: (d) => {
          update((a) => a.dashboards!.push(d));
          agentMadeSomething(tab);
        },
        change: (c) => {
          update((a) => a.changes!.push(c));
          agentMadeSomething(tab);
        },
      }, me.ctrl.signal, focus);
      if (me.stopped) return;
      setChat(done);
      write(lastChatKey(tenantId, tab, focusId), done.id);
      fetchChats(tenantId, tab)
        .then((r) => setChats(r.chats))
        .catch(() => undefined);
    } catch (e) {
      if (!me.stopped) setError((e as Error).message);
    } finally {
      if (!me.stopped) {
        turn.current = null;
        setLive(null);
        setBusy(false);
        setStep('');
        input.current?.focus();
      }
    }
  };

  // "Ask the agent" from elsewhere on the page (e.g. the dashboards' empty state).
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ tab: Tab; text: string; send?: boolean }>).detail;
      if (d.tab !== tab) return;
      setOpenSaved(true);
      if (d.send) void send(d.text);
      else {
        setText(d.text);
        setTimeout(() => input.current?.focus(), 50);
      }
    };
    window.addEventListener('agent:ask', on);
    return () => window.removeEventListener('agent:ask', on);
  });

  useEffect(() => {
    if (!full) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [full]);
  // Opening something from the chat (a dashboard, a draft) goes back to the side, so it shows on the page.
  useEffect(() => {
    const back = () => setFull(false);
    window.addEventListener('agent:openDashboard', back);
    return () => window.removeEventListener('agent:openDashboard', back);
  }, []);

  const openItem = (d: DraftRecord) => {
    setFull(false);
    onOpenItem(d);
  };

  /** Picks up an earlier chat where it left off. */
  const resume = (id: string) => {
    if (busy) return;
    setShowHistory(false);
    setError('');
    write(lastChatKey(tenantId, tab, focusId), id);
    fetchChat(tenantId, tab, id)
      .then(setChat)
      .catch((e) => setError((e as Error).message));
  };
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const remove = (id: string) => {
    setConfirmDelete(null);
    deleteChat(tenantId, tab, id)
      .then(() => {
        setChats((cs) => cs.filter((c) => c.id !== id));
        if (chat?.id === id) {
          setChat(null);
          write(lastChatKey(tenantId, tab, focusId), null);
        }
      })
      .catch((e) => setError((e as Error).message));
  };

  const newChat = () => {
    if (busy) return;
    setChat(null);
    setError('');
    setShowHistory(false);
    write(lastChatKey(tenantId, tab, focusId), null);
    setTimeout(() => input.current?.focus(), 50);
  };

  if (!open) {
    return (
      <aside className="ag-rail" aria-label={`${TAB_TITLE[tab]} agent`}>
        <button className="ag-rail-btn" onClick={() => setOpenSaved(true)} title={`Ask about your ${noun}`} aria-label={`Open the ${TAB_TITLE[tab]} agent`}>
          <AgentStar size={18} />
        </button>
        <span className="ag-rail-label">Ask about your {noun}</span>
      </aside>
    );
  }

  const messages = chat?.messages ?? [];
  return (
    <aside className={`ag-panel${full ? ' full' : ''}`} aria-label={`${TAB_TITLE[tab]} agent`}>
      <header className="ag-head">
        <span className="ag-title" key={`${tab}:${focusId}`}>
          <span className="ag-star-in"><AgentStar size={16} /></span> <Typed text={one ? `${capFirst(one)} agent` : `${TAB_TITLE[tab]} agent`} />
        </span>
        <span className="ag-head-btns">
          {full && (
            <button className="ag-back" onClick={() => setFull(false)} title="Back to the page (Esc)">
              Back to {TAB_TITLE[tab]}
            </button>
          )}
          {!full && (
            <button className="ag-icon" onClick={() => setShowHistory((v) => !v)} aria-expanded={showHistory} title="Earlier chats" aria-label="Earlier chats" disabled={!chats.length}>
              <History size={16} />
            </button>
          )}
          <button className="ag-icon" onClick={newChat} title="New chat" aria-label="New chat" disabled={busy}>
            <Plus size={16} />
          </button>
          <button className="ag-icon" onClick={() => setFull((v) => !v)} title={full ? 'Back to the side panel' : 'Full page'} aria-label={full ? 'Back to the side panel' : 'Open as a full page'} aria-pressed={full}>
            {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          {!full && (
            <button className="ag-icon" onClick={() => setOpenSaved(false)} title="Collapse" aria-label="Collapse the agent">
              <PanelRightClose size={16} />
            </button>
          )}
        </span>
      </header>

      <div className="ag-main">
      {/* Full page: this agent's chats down the side. Tap one to pick it up; hover to delete it. */}
      {full && (
        <nav className="ag-threads" aria-label="Chats">
          <button className="ag-thread-new" onClick={newChat} disabled={busy}>
            <Plus size={15} aria-hidden="true" /> New chat
          </button>
          {!chats.length && <p className="ag-threads-empty">Your chats with the {TAB_TITLE[tab]} agent show here.</p>}
          <ul>
            {chats.map((c) => (
              <li key={c.id} className={`ag-thread${c.id === chat?.id ? ' on' : ''}`}>
                {confirmDelete === c.id ? (
                  <span className="ag-thread-confirm" role="alert">
                    Delete this chat? It can't be undone.
                    <span>
                      <button className="danger" onClick={() => remove(c.id)}>
                        Delete
                      </button>
                      <button onClick={() => setConfirmDelete(null)}>Keep</button>
                    </span>
                  </span>
                ) : (
                  <>
                    <button className="ag-thread-open" onClick={() => resume(c.id)} disabled={busy} aria-current={c.id === chat?.id ? 'true' : undefined}>
                      <span>{c.title}</span>
                      <time>{new Date(c.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</time>
                    </button>
                    <button className="ag-thread-del" onClick={() => setConfirmDelete(c.id)} disabled={busy && c.id === chat?.id} aria-label={`Delete the chat "${c.title}"`} title="Delete chat">
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </nav>
      )}
      <div className="ag-convo">
      {showHistory && !full && (
        <div className="ag-history" role="list">
          {chats.map((c) => (
            <button key={c.id} role="listitem" className={c.id === chat?.id ? 'on' : ''} disabled={busy} onClick={() => resume(c.id)}>
              <span>{c.title}</span>
              <time>{new Date(c.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</time>
            </button>
          ))}
        </div>
      )}

      <div className="ag-body" ref={scroller}>
        {!messages.length && !busy && (
          <div className="ag-empty">
            <b>{focus ? `Ask anything about ${focus.label}.` : `Ask anything about your ${noun}.`}</b>
            <p>{focus ? `How this ${one} is doing, what it costs, who uses it, and which journeys and campaigns give it. It can also draft a change for you to approve.` : tab === 'budgets' ? 'Ask why a budget is where it is, what to cut when one is at risk, or to add a budget from a sentence. A person approves budgets on this page.' : tab === 'cohorts' ? 'Ask it to add a cohort from a description, check its size or trend, or send one for approval. A person approves cohorts on this page.' : tab === 'catalogue' ? 'Ask it to add a product or change one. Changes go live at once, and every one can be undone. Deactivating a product is done on the page, from its ⋯ menu.' : OPS_TABS.has(tab) ? 'Ask it to add, change or retire anything here. Changes go live at once, and every one can be undone.' : "How they're doing, what they cost, who uses them, what to try next. It can also build a dashboard, or draft a new one for you to approve."}</p>
            <div className="ag-starters">
              {(focus ? focusStarters : starters).map((s) => (
                <button key={s} onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <Message key={i} m={m} onOpenItem={openItem} tenantId={tenantId} tab={tab} />
        ))}
        {live && (
          <>
            {(live.text || live.charts?.length || live.drafts?.length || live.dashboards?.length || live.changes?.length) ? <Message m={live} onOpenItem={openItem} tenantId={tenantId} tab={tab} streaming /> : null}
            <div className="ag-step" role="status">
              <Loader2 size={14} className="ag-spin" aria-hidden="true" /> {step || 'Thinking'}…
              {!!live.queries?.length && <span className="ag-step-n">{live.queries.length} look{live.queries.length === 1 ? '' : 's'} at the data</span>}
            </div>
          </>
        )}
        {error && (
          <div className="ag-error" role="alert">
            <TriangleAlert size={14} aria-hidden="true" /> {error}
          </div>
        )}
      </div>

      <form
        className="ag-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          ref={input}
          rows={1}
          value={text}
          placeholder={hint}
          aria-label={`Ask the ${TAB_TITLE[tab]} agent`}
          onChange={(e) => setText(capFirst(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send(text);
            }
          }}
        />
        <MicButton value={text} onChange={(v) => setText(capFirst(v))} onDone={(v) => void send(capFirst(v))} tenantId={tenantId} target={input} disabled={busy} />
        {busy ? (
          <button key="stop" type="button" className="ag-send ag-stop" onClick={(e) => { e.preventDefault(); stopTurn(); }} aria-label="Stop" title="Stop, and edit your message">
            <Square size={12} fill="currentColor" />
          </button>
        ) : (
          <button key="send" type="submit" className="ag-send" disabled={!text.trim()} aria-label="Send">
            <ArrowUp size={16} />
          </button>
        )}
      </form>
      </div>
      </div>
    </aside>
  );
}

function Message({ m, onOpenItem, tenantId, tab, streaming = false }: { m: ChatMessage; onOpenItem: (d: DraftRecord) => void; tenantId: string; tab: Tab; streaming?: boolean }) {
  if (m.role === 'user') return <div className="ag-user">{m.text}</div>;
  return (
    <div className={`ag-answer${m.failed ? ' failed' : ''}`}>
      {m.text && <Markdown text={m.text} />}
      {m.charts?.map((c, i) => (
        <div key={i} className="ag-chart">
          <ChartCard spec={c.chart} res={c.result} />
        </div>
      ))}
      {m.drafts?.map((d, i) => (
        <div key={i} className={`ag-made ${d.state}`}>
          <FileText size={15} aria-hidden="true" />
          <span>
            <b>{d.state === 'failed' ? 'Not drafted' : d.copyOf ? `Designing a changed copy (draft ${kindWord(d.kind)})` : d.state === 'building' ? `Designing a draft ${kindWord(d.kind)}` : d.replaces ? `Draft change saved` : `Draft ${kindWord(d.kind)} saved`}</b>
            <span>{d.state === 'failed' ? d.note : d.replaces ? `${d.name}: replaces the live one when approved` : d.copyOf ? `${d.name}: submit it, then stop the old one` : d.name}</span>
          </span>
          {d.state !== 'failed' && d.id && (
            <button onClick={() => onOpenItem(d)}>Open</button>
          )}
        </div>
      ))}
      {m.changes?.map((c) => (
        <ChangeCardView key={c.id} c={c} tenantId={tenantId} tab={tab} />
      ))}
      {m.dashboards?.map((d, i) => (
        <div key={i} className="ag-made">
          <LayoutDashboard size={15} aria-hidden="true" />
          <span>
            <b>Dashboard {d.action}</b>
            <span>{d.title}</span>
          </span>
          <button onClick={() => window.dispatchEvent(new CustomEvent('agent:openDashboard', { detail: { id: d.id } }))}>Open</button>
        </div>
      ))}
      {!streaming && !!m.queries?.length && <HowWeGotThis queries={m.queries} />}
    </div>
  );
}

/** The data looked at for an answer, behind one small toggle. */
function HowWeGotThis({ queries }: { queries: QueryRecord[] }) {
  const [open, setOpen] = useState(false);
  const [sql, setSql] = useState<string | null>(null);
  const ok = queries.filter((q) => !q.error);
  if (!ok.length) return null;
  return (
    <div className="ag-how">
      <button className="ag-how-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        How we got this <ChevronDown size={13} className={open ? 'up' : ''} aria-hidden="true" />
      </button>
      {open && (
        <ol>
          {ok.map((q) => (
            <li key={q.id}>
              <span>{q.purpose || 'A look at the data'}</span>
              <button className="cv-tool-btn" onClick={() => setSql(sql === q.id ? null : q.id)}>
                SQL
              </button>
              {sql === q.id && <pre className="cv-sql-code">{q.sql.trim()}</pre>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** A change made live on an Ops tab: what changed (before → after), what uses it, and Undo. */
function ChangeCardView({ c, tenantId, tab }: { c: ChangeCard; tenantId: string; tab: Tab }) {
  const [state, setState] = useState<'done' | 'undoing' | 'undone'>('done');
  const [err, setErr] = useState('');
  const fields = diffFields(c.before, c.after);
  return (
    <div className={`ag-change ${state}`}>
      <div className="ag-change-head">
        <b>{state === 'undone' ? 'Undone' : c.summary}</b>
        <span>{c.itemName}</span>
        {c.summary.startsWith('Undid') || c.summary.startsWith('Restored') ? null : (
          <button
            disabled={state !== 'done'}
            onClick={() => {
              setState('undoing');
              setErr('');
              undoChange(tenantId, tab, c.id)
                .then(() => {
                  setState('undone');
                  agentMadeSomething(tab);
                })
                .catch((e) => {
                  setErr((e as Error).message);
                  setState('done');
                });
            }}
          >
            {state === 'undoing' ? 'Undoing…' : state === 'undone' ? 'Undone' : 'Undo'}
          </button>
        )}
      </div>
      {fields.length > 0 && (
        <dl className="ag-change-diff">
          {fields.map((f) => (
            <div key={f.key}>
              <dt>{f.key}</dt>
              <dd>
                {f.before !== undefined && <del>{f.before || '—'}</del>}
                {f.before !== undefined && ' → '}
                <ins>{f.after || '—'}</ins>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {c.usedBy?.length ? <p className="ag-change-used">Still used by: {c.usedBy.join(', ')}</p> : null}
      {err && <p className="ag-change-err">{err}</p>}
    </div>
  );
}

const SKIP = new Set(['updatedAt', 'updatedBy', 'editedAt', 'source', 'id', 'mock']);
const show = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(show).filter(Boolean).join('; ') : typeof v === 'object' ? Object.values(v as object).map(show).filter(Boolean).join(' ') : String(v));
/** The fields that differ between two versions, in words (a create shows what it was created with). */
function diffFields(before: unknown, after: unknown): { key: string; before?: string; after: string }[] {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !SKIP.has(k));
  return keys
    .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .slice(0, 8)
    .map((k) => ({ key: k.replace(/_/g, ' '), ...(before ? { before: show(b[k]).slice(0, 160) } : {}), after: show(a[k]).slice(0, 160) }));
}

/**
 * The agent's name, typed in when a page opens (Nimit, 2026-12-04): a quick nod towards the agent, about half a
 * second, once per page. Shown whole at once when the system asks for reduced motion.
 */
function Typed({ text }: { text: string }) {
  const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const [n, setN] = useState(still ? text.length : 0);
  useEffect(() => {
    if (still) return;
    const step = Math.max(18, Math.round(480 / Math.max(1, text.length)));
    const t = setInterval(() => setN((k) => (k >= text.length ? (clearInterval(t), k) : k + 1)), step);
    return () => clearInterval(t);
  }, [text, still]);
  return (
    <span className="ag-typed" aria-label={text}>
      <span aria-hidden="true">{text.slice(0, n)}</span>
      {n < text.length && <span className="ag-caret" aria-hidden="true" />}
      {/* Keeps the title its full width while it types, so the buttons beside it don't move. */}
      <span className="ag-typed-ghost" aria-hidden="true">{text.slice(n)}</span>
    </span>
  );
}
