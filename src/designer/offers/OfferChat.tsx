// Creating or changing a CVP or offer by chatting with the offer creation agent (server/offerAgent).
// The page's Create button opens the type wizard, then a full-page conversation: the chat on the left, the offer
// filling in on the right. The agent can only save a Draft: the manager makes it live by opening
// the offer and approving it.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Square, X } from 'lucide-react';
import { AgentStar } from '../analyst/AgentStar';
import { apiUrl } from '../api';
import { useRotating } from '../useRotating';
import { Markdown } from '../v2/Markdown';
import { MicButton } from '../voice/MicButton';
import { capFirst } from '../capFirst';

export interface ChatOfferView {
  key: string;
  name: string;
  lane: string | null;
  supported: boolean;
  outcome: string | null;
  label: 'cvp' | 'offer' | null;
  cards: string | null;
  summary: string;
  customerLine: string | null;
  missing: string[];
  errors: string[];
  ready: boolean;
  incentiveId: string | null;
  replaces: string | null;
  started: boolean;
}
interface ChatView {
  chatId: string;
  turns: { role: 'user' | 'assistant'; text: string }[];
  offers: ChatOfferView[];
  activeOffer: string;
}

/** What the agent is doing, in the manager's words. */
const DOING: Record<string, string> = {
  list_programs: 'Checking your products',
  list_card_logos: 'Checking your products',
  list_reward_currencies: 'Checking your reward points',
  list_funding_accounts: 'Checking your cashback account',
  list_existing_offers: 'Looking at your current offers',
  base_on_existing: 'Opening the offer to change',
  start_offer: 'Setting up the offer',
  update_offer_spec: 'Filling in the offer',
  set_offer_details: 'Writing the customer line and terms',
  find_mcc_codes: 'Finding the merchant categories',
  find_mids: 'Finding the merchants',
  read_playbook: 'Reading the rules for this offer type',
  save_draft: 'Saving the draft',
};

async function runTurn(tenantId: string, kind: 'cvp' | 'offer', chatId: string | null, text: string, on: { tool: (name: string) => void; chat: (id: string) => void; saved: () => void }, signal?: AbortSignal): Promise<ChatView> {
  const res = await fetch(apiUrl('/api/offer-agent/turn'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId, chatId, text, kind }), signal });
  if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status}).`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = frame.split('\n').find((l) => l.startsWith('event:'))?.slice(6).trim();
      const data = frame.split('\n').find((l) => l.startsWith('data:'));
      if (!data) continue;
      const p = JSON.parse(data.slice(5));
      if (ev === 'event') {
        if (p.type === 'tool') on.tool(p.name);
        if (p.type === 'chat') on.chat(p.id);
        if (p.type === 'saved') on.saved();
      } else if (ev === 'result') return p as ChatView;
      else if (ev === 'error') throw new Error(p.error);
    }
  }
  throw new Error('The connection closed before the agent answered. Try again.');
}

export function OfferChatModal(props: { tenantId: string; kind: 'cvp' | 'offer'; first?: string; chatId?: string; onClose: () => void; onSaved: () => void; onOpenOffer: (id: string) => void }) {
  const [view, setView] = useState<ChatView | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [doing, setDoing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const replyBox = useRef<HTMLTextAreaElement>(null);
  const chatId = useRef<string | null>(props.chatId ?? null);
  const endRef = useRef<HTMLDivElement>(null);
  const busy = pending != null;
  const hint = useRotating(['Reply, or say “yes” to accept its suggestions', 'Ask for a change…', 'Discuss new ideas…']);

  // The turn in progress, so Stop can cancel it.
  const turn = useRef<{ ctrl: AbortController; text: string; stopped: boolean } | null>(null);
  /** Stop (Nimit, 2026-12-04): cancel the turn; the chat goes back to before it and the message returns to the box. */
  const stopTurn = () => {
    const t = turn.current;
    if (!t) return;
    t.stopped = true;
    if (chatId.current) void fetch(apiUrl('/api/offer-agent/stop'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: chatId.current }) }).catch(() => undefined);
    t.ctrl.abort();
    turn.current = null;
    setPending(null);
    setDoing(null);
    setText(t.text);
    requestAnimationFrame(() => {
      const el = replyBox.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };
  const send = async (t: string) => {
    const me = { ctrl: new AbortController(), text: t, stopped: false };
    turn.current = me;
    setPending(t);
    setError(null);
    setDoing('Reading your request');
    try {
      const v = await runTurn(props.tenantId, props.kind, chatId.current, t, {
        tool: (n) => setDoing(DOING[n] ?? 'Working on it'),
        chat: (id) => (chatId.current = id),
        saved: props.onSaved,
      }, me.ctrl.signal);
      if (me.stopped) return;
      chatId.current = v.chatId;
      setView(v);
    } catch (e) {
      if (!me.stopped) setError((e as Error).message);
    } finally {
      if (!me.stopped) {
        turn.current = null;
        setPending(null);
        setDoing(null);
      }
    }
  };

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // once, even when React runs effects twice in development
    started.current = true;
    if (props.chatId) {
      fetch(apiUrl(`/api/offer-agent/chat?tenantId=${encodeURIComponent(props.tenantId)}&chatId=${encodeURIComponent(props.chatId)}`))
        .then((r) => r.json())
        .then((v) => (v.error ? setError(v.error) : setView(v)))
        .catch(() => setError('Could not open the conversation.'));
    }
    if (props.first) send(props.first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [view, pending]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !busy && props.onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, props]);

  const turns = view?.turns ?? [];
  const offers = (view?.offers ?? []).filter((o) => o.started || o.incentiveId);
  const saved = offers.filter((o) => o.incentiveId);

  // On document.body: the page container would otherwise clip a fixed overlay to itself.
  return createPortal(
    <div className="im-back oa-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && props.onClose()}>
      <div className="oa-modal" role="dialog" aria-modal="true" aria-label="Create with the offer agent">
        <header className="oa-head">
          <div>
            <h2>
              <AgentStar size={16} /> {props.kind === 'cvp' ? 'Benefits agent' : 'Offer agent'}
            </h2>
            <p>The agent saves it as a draft; you make it live from its page.</p>
          </div>
          <button className="fpm-x" aria-label="Close" disabled={busy} onClick={props.onClose}>
            <X />
          </button>
        </header>
        <div className="oa-split">
          <section className="oa-chat" aria-label="Conversation">
            <div className="oa-turns" aria-live="polite">
              {turns.map((t, i) => (
                <div key={i} className={`oa-turn ${t.role}`}>
                  {t.role === 'assistant' ? <Markdown text={t.text} /> : <p>{t.text}</p>}
                </div>
              ))}
              {pending && (
                <div className="oa-turn user">
                  <p>{pending}</p>
                </div>
              )}
              {busy && (
                <div className="oa-doing">
                  <span className="oa-dot" aria-hidden="true" /> {doing}…
                </div>
              )}
              {error && <div className="oa-error">{error}</div>}
              <div ref={endRef} />
            </div>
            <form
              className="oa-compose"
              onSubmit={(e) => {
                e.preventDefault();
                const v = text.trim();
                if (!v || busy) return;
                setText('');
                send(v);
              }}
            >
              <textarea
                ref={replyBox}
                aria-label="Reply to the offer agent"
                rows={2}
                value={text}
                placeholder={busy ? 'The agent is working…' : hint}
                onChange={(e) => setText(capFirst(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    (e.currentTarget.form as HTMLFormElement).requestSubmit();
                  }
                }}
              />
              <MicButton
                value={text}
                onChange={(v) => setText(capFirst(v))}
                onDone={(v) => {
                  setText('');
                  void send(capFirst(v).trim());
                }}
                tenantId={props.tenantId}
                target={replyBox}
                disabled={busy}
              />
              {busy ? (
                <button key="stop" type="button" className="oa-send oa-stop" aria-label="Stop" title="Stop, and edit your message" onClick={(e) => { e.preventDefault(); stopTurn(); }}>
                  <Square aria-hidden="true" fill="currentColor" />
                </button>
              ) : (
                <button key="send" type="submit" className="oa-send" aria-label="Send" disabled={!text.trim()}>
                  <ArrowUp aria-hidden="true" />
                </button>
              )}
            </form>
          </section>
          <aside className="oa-preview" aria-label="The offer so far">
            {!offers.length && <p className="oa-empty">The offer appears here as the agent fills it in.</p>}
            {offers.map((o) => (
              <article key={o.key} className="oa-offer">
                <div className="oa-badges">
                  {o.lane && <span className="of-type">{o.lane}</span>}
                  {o.incentiveId ? <span className="of-status draft">Draft saved</span> : o.ready ? <span className="of-status ready">Ready to save</span> : null}
                </div>
                <h3>{o.name}</h3>
                {o.cards && <div className="oa-cards">For {o.cards}</div>}
                {o.customerLine && <p className="of-line">“{o.customerLine}”</p>}
                <pre className="oa-summary">{o.summary.split('\n').slice(1).join('\n')}</pre>
                {!o.incentiveId && (o.missing.length > 0 || o.errors.length > 0) && (
                  <div className="oa-missing">
                    <b>Still to settle</b>
                    <ul>
                      {[...o.errors, ...o.missing].slice(0, 8).map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {o.incentiveId && (
                  <button className="oa-open" onClick={() => props.onOpenOffer(o.incentiveId!)}>
                    Open the draft to approve
                  </button>
                )}
              </article>
            ))}
          </aside>
        </div>
        <footer className="oa-foot">
          <span>{saved.length ? `${saved.length} draft${saved.length === 1 ? '' : 's'} saved. A draft goes live only when you approve it on its page.` : 'Nothing is saved until the agent saves a draft.'}</span>
          <button className="oa-done" disabled={busy} onClick={props.onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
