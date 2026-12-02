// Starting a CVP or offer: pick its type (the Hyperface dashboard's own list), say CVP or offer, describe it,
// then the offer agent takes it from there. Transaction, Milestone, Balance Builder (savings) and Single Event offers
// can be made (bank-wide since 2026-12-02); the other types are shown so the bank sees the whole range, marked coming soon.
import { useEffect, useRef, useState } from 'react';
import { MicButton } from '../voice/MicButton';
import { ArrowLeftRight, BarChart3, CalendarClock, Gamepad2, Image, Mountain, PiggyBank, Trophy, X, Zap, type LucideIcon } from 'lucide-react';

type Source = 'Transaction Data' | 'Account Balance' | 'Display Only' | 'Custom Event' | 'EMI Creation';
interface OfferType {
  key: string;
  label: string;
  hint: string;
  source: Source;
  Icon: LucideIcon;
  ready: boolean;
  example: string;
}
const TYPES: OfferType[] = [
  { key: 'TRANSACTION', label: 'Transaction Offers', hint: 'Earned through eligible transactions, on credit or debit cards', source: 'Transaction Data', Icon: ArrowLeftRight, ready: true, example: 'e.g. 5X reward points on dining for KLICK cardholders, December to February; or 5% back on debit card shopping for 30 days' },
  { key: 'MILESTONE', label: 'Milestone Offers', hint: 'Earned by meeting spending thresholds', source: 'Transaction Data', Icon: Mountain, ready: true, example: 'e.g. ₹500 cashback when ACE cardholders spend ₹20,000 in a month, for 3 months' },
  { key: 'GAMIFIED', label: 'Gamified Offers', hint: 'Earned by meeting milestones at multiple levels', source: 'Transaction Data', Icon: Gamepad2, ready: false, example: '' },
  { key: 'BALANCE_BUILDER', label: 'Balance Builder', hint: 'Earned by keeping or growing money in a savings account', source: 'Account Balance', Icon: PiggyBank, ready: true, example: 'e.g. ₹500 cashback for growing the average balance by ₹50,000 this quarter, on all savings accounts' },
  { key: 'GAMIFIED_BALANCE', label: 'Gamified Balance Builder', hint: 'Earned by meeting balance milestones at multiple levels', source: 'Account Balance', Icon: Trophy, ready: false, example: '' },
  { key: 'DISPLAY_ONLY', label: 'Display Only', hint: 'Presented for visibility only', source: 'Display Only', Icon: Image, ready: false, example: '' },
  { key: 'SINGLE_EVENT', label: 'Single Event Offers', hint: 'Earned on one customer event: salary credit, autopay set up, debit card activation', source: 'Custom Event', Icon: Zap, ready: true, example: 'e.g. ₹100 cashback for setting up autopay within 30 days of getting the offer, on all savings accounts' },
  { key: 'EVENT_MILESTONE', label: 'Event Based Milestone Offers', hint: 'Earned on reaching an event count in a cycle', source: 'Custom Event', Icon: BarChart3, ready: false, example: '' },
  { key: 'EMI_CONVERSION', label: 'EMI Conversion', hint: 'Earned by converting spends to EMI', source: 'EMI Creation', Icon: CalendarClock, ready: false, example: '' },
];
const SOURCES: Source[] = ['Transaction Data', 'Account Balance', 'Display Only', 'Custom Event', 'EMI Creation'];

/** The Benefits tab: the types a standing benefit takes, in the product team's words. */
const BENEFIT_TYPES: OfferType[] = [
  { ...TYPES[0], label: 'Earn rates', hint: 'Points or cashback on spend categories, for every holder of the card', example: 'e.g. 5X reward points on dining for KLICK cardholders; or 1% back on debit card shopping, up to ₹500 a month' },
  { ...TYPES[1], label: 'Spend milestones', hint: 'Bonus points, fee waivers or lounge visits on reaching a spend threshold', example: 'e.g. Annual fee waived on ₹1 lakh spend in the card year, for ACE; or a lounge visit for ₹10,000 debit spend a quarter' },
  { ...TYPES[3], label: 'Balance rewards', hint: 'A reward for keeping an average balance, for every holder of the account', example: 'e.g. 100 points a quarter for keeping a ₹1 lakh average balance, on Pro Max accounts' },
  { ...TYPES[2] },
  { ...TYPES[5], hint: 'A card feature shown to customers, with nothing credited' },
];
const TONE: Record<Source, string> = { 'Transaction Data': 'violet', 'Account Balance': 'orange', 'Display Only': 'teal', 'Custom Event': 'blue', 'EMI Creation': 'amber' };

export function OfferTypeModal({ kind, onStart, onClose }: { kind: 'cvp' | 'offer'; onStart: (firstMessage: string) => void; onClose: () => void }) {
  const isBenefit = kind === 'cvp';
  const types = isBenefit ? BENEFIT_TYPES : TYPES;
  const sources = SOURCES.filter((s) => types.some((t) => t.source === s));
  const [source, setSource] = useState<Source | 'all'>('all');
  const [type, setType] = useState<OfferType | null>(null);
  const [step, setStep] = useState<'type' | 'brief'>('type');
  const [brief, setBrief] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const briefBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const shown = types.filter((t) => source === 'all' || t.source === source);
  const lane = type?.key === 'MILESTONE' ? 'Milestone offer' : type?.key === 'BALANCE_BUILDER' ? 'Balance Builder offer' : type?.key === 'SINGLE_EVENT' ? 'Event offer' : 'Transaction offer';
  const start = () => type && brief.trim() && onStart(`A new ${isBenefit ? 'benefit' : 'offer'} (${lane}): ${brief.trim()}`);

  return (
    <div className="im-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="im ot" role="dialog" aria-modal="true" aria-labelledby="ot-title" tabIndex={-1}>
        <header className="im-head">
          <div>
            {step === 'brief' && <div className="im-step">Step 2 of 2 · {type?.label}</div>}
            <h2 id="ot-title">{step === 'type' ? (isBenefit ? 'What kind of benefit is it?' : 'What type of offer are you creating?') : 'Describe it'}</h2>
          </div>
          <button className="fpm-x" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="im-body">
          {step === 'type' ? (
            <>
              <div className="ot-filters" role="group" aria-label="Earned through">
                {(['all', ...sources] as const).map((s) => (
                  <button key={s} aria-pressed={source === s} onClick={() => setSource(s)}>
                    {s === 'all' ? (isBenefit ? 'All' : 'All offers') : s}
                  </button>
                ))}
              </div>
              <div className="ot-grid" role="radiogroup" aria-label="Offer type">
                {shown.map((t) => (
                  <button
                    key={t.key}
                    role="radio"
                    aria-checked={type?.key === t.key}
                    aria-disabled={!t.ready}
                    className={`ot-tile${type?.key === t.key ? ' on' : ''}${t.ready ? '' : ' soon'}`}
                    onClick={() => t.ready && setType(t)}
                    title={t.ready ? undefined : 'Coming soon'}
                  >
                    <span className="ot-radio" aria-hidden="true" />
                    <span className={`ot-icon ${TONE[t.source]}`} aria-hidden="true">
                      <t.Icon size={20} />
                    </span>
                    <b>{t.label}</b>
                    <span className="ot-hint">{t.hint}</span>
                    <span className="ot-tags">
                      <span className={`ot-tag ${TONE[t.source]}`}>{t.source}</span>
                      {!t.ready && <span className="ot-tag soon">Coming soon</span>}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="ot-brief">
              <label htmlFor="ot-text" className="ot-text-label">
                {isBenefit ? 'What should it give? Say which cards or accounts, and what holders get.' : 'What should it do? Say which cards or accounts, what the customer gets and when.'}
              </label>
              <div className="vx-field">
                <textarea ref={briefBox} id="ot-text" rows={4} value={brief} placeholder={type?.example} onChange={(e) => setBrief(e.target.value)} autoFocus />
                <MicButton value={brief} onChange={setBrief} target={briefBox} />
              </div>
              <p className="ot-note">The agent asks for anything missing, then saves it as a draft. It goes live only when you approve it.</p>
            </div>
          )}
        </div>
        <footer className="im-actions ot-actions">
          {step === 'brief' ? (
            <button className="ot-back" onClick={() => setStep('type')}>
              Back
            </button>
          ) : (
            <span />
          )}
          <div>
            <button className="ot-cancel" onClick={onClose}>
              Cancel
            </button>
            {step === 'type' ? (
              <button className="ot-go" disabled={!type} onClick={() => setStep('brief')}>
                Continue
              </button>
            ) : (
              <button className="ot-go" disabled={!brief.trim()} onClick={start}>
                Start with the agent
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
