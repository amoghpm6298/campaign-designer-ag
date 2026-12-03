// The designer's campaign strategy (its working plan: buckets, levers, money
// and budget), read-only, rendered from its markdown note, full page.
import { FullPageModal } from './FullPageModal';
import { Markdown } from './Markdown';

export interface StrategyNote {
  text: string;
  at: string;
  /** Older campaigns: the separate notes the strategy replaced. */
  legacy?: boolean;
}

const when = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function StrategyPanel({ note, onClose, noun = 'campaign' }: { note: StrategyNote; onClose: () => void; noun?: string }) {
  return (
    <FullPageModal title={noun === 'journey' ? 'Journey strategy' : 'Campaign strategy'} kicker={`The designer's working plan · updated ${when(note.at)}`} onClose={onClose}>
      {note.legacy && <p className="cv-muted">This campaign was designed before the strategy was kept as one note; these are its earlier notes.</p>}
      <Markdown text={note.text} />
      <p className="cv-muted cv-drawer-hint">To change the strategy, ask in the chat. The designer keeps this note in step with the campaign.</p>
    </FullPageModal>
  );
}

/** The Strategy tab (2026-12-03): the same note, in the page, at a reading width. */
export function StrategyView({ note, noun = 'campaign' }: { note: StrategyNote; noun?: string }) {
  return (
    <div className="pg-body">
      {/* The note as it is, nothing around it but where to change it (Nimit, 2026-12-03). */}
      <article className="pg-card pg-prose">
        <Markdown text={note.text} />
      </article>
      <p className="pg-foot">To change the strategy, ask in the chat. The designer keeps this note in step with the {noun}.</p>
    </div>
  );
}
