// "What do you want this campaign to do?": the first step of a new campaign.
// The choice points the designer at the right goal, data and levers. For
// product sign-ups, the product is picked from the bank's Products list.
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpCircle, Banknote, BriefcaseBusiness, Building2, Calculator, CalendarClock, CreditCard, FileCheck, FlaskConical, Gift, HandCoins, KeyRound, Landmark, Package, PartyPopper, Rocket, RotateCcw, Store, PiggyBank, RefreshCw, ShieldCheck, ShoppingBag, Smartphone, Timer, Trophy, TrendingUp, UserCheck, UserMinus, Wallet, Wrench, X, Zap, type LucideIcon } from 'lucide-react';
import { AgentStar } from '../analyst/AgentStar';
import { apiUrl } from '../api';
import { MicButton } from '../voice/MicButton';
import { BRIEF_SUGGESTIONS, PICKER, intentHint, intentLabel, type CampaignIntent, type IntentChoice, type PickerSection } from './intent';
import type { CampaignKind } from './kind';

interface ProductLite {
  product_id: string;
  product_name: string;
  product_type: string;
  description: string;
  status: string;
}

/** One icon and colour per intent, so the tiles read at a glance. */
export const LOOK: Record<CampaignIntent, { Icon: LucideIcon; tone: string }> = {
  usage: { Icon: TrendingUp, tone: 'blue' },
  activation: { Icon: Zap, tone: 'blue' },
  adoption: { Icon: ShoppingBag, tone: 'blue' },
  churn: { Icon: UserCheck, tone: 'blue' },
  other: { Icon: Wrench, tone: 'blue' },
  deposits: { Icon: PiggyBank, tone: 'blue' },
  salary: { Icon: BriefcaseBusiness, tone: 'blue' },
  reactivate: { Icon: RefreshCw, tone: 'blue' },
  autopay: { Icon: CalendarClock, tone: 'blue' },
  term_deposit: { Icon: Landmark, tone: 'blue' },
  debit_activation: { Icon: KeyRound, tone: 'blue' },
  debit_usage: { Icon: Store, tone: 'blue' },
  reactivate_card: { Icon: RotateCcw, tone: 'blue' },
  emi: { Icon: Calculator, tone: 'blue' },
  rewards: { Icon: Gift, tone: 'blue' },
  first_funding: { Icon: HandCoins, tone: 'blue' },
  savings_churn: { Icon: UserMinus, tone: 'blue' },
  debit_reactivate: { Icon: RotateCcw, tone: 'blue' },
  upgrade: { Icon: ArrowUpCircle, tone: 'blue' },
  digital: { Icon: Smartphone, tone: 'blue' },
  service: { Icon: FileCheck, tone: 'blue' },
  festive: { Icon: PartyPopper, tone: 'blue' },
  limited_offer: { Icon: Timer, tone: 'blue' },
  event: { Icon: Trophy, tone: 'blue' },
  launch: { Icon: Rocket, tone: 'blue' },
  test_idea: { Icon: FlaskConical, tone: 'blue' },
  custom_savings: { Icon: Wrench, tone: 'blue' },
  custom_debit: { Icon: Wrench, tone: 'blue' },
  custom_bank: { Icon: Wrench, tone: 'blue' },
};

/** Each picker section's icon (the sections and their order live in intent.ts, per kind). */
const SECTION_ICON: Record<PickerSection['title'], LucideIcon> = { Occasions: PartyPopper, 'Credit cards': CreditCard, 'Savings accounts': PiggyBank, 'Debit cards': Wallet, 'Across the bank': Building2 };

/** One icon and colour per product type. */
const PRODUCT_LOOK: Record<string, { Icon: LucideIcon; tone: string }> = {
  card: { Icon: CreditCard, tone: 'blue' },
  loan: { Icon: Banknote, tone: 'blue' },
  fd: { Icon: Landmark, tone: 'blue' },
  rd: { Icon: PiggyBank, tone: 'blue' },
  sweep: { Icon: RefreshCw, tone: 'blue' },
  account: { Icon: Wallet, tone: 'blue' },
  insurance: { Icon: ShieldCheck, tone: 'blue' },
  other: { Icon: Package, tone: 'blue' },
};

export function IntentModal({ tenantId, kind = 'campaign', initialBrief, onPick, onClose }: { tenantId: string; kind?: CampaignKind; initialBrief?: string; onPick: (c: IntentChoice) => void; onClose: () => void }) {
  const noun = kind === 'flow' ? 'journey' : 'campaign';
  const [intent, setIntent] = useState<CampaignIntent | null>(null);
  const [products, setProducts] = useState<ProductLite[] | null>(null);
  const [productId, setProductId] = useState('');
  // What the campaign is for, then (for product sign-ups) which product, then the brief.
  const [step, setStep] = useState<'intent' | 'product' | 'brief'>('intent');
  const [brief, setBrief] = useState(initialBrief ?? '');
  const productName = products?.find((p) => p.product_id === productId)?.product_name ?? 'the product';
  const steps = intent === 'adoption' ? 3 : 2;
  const stepNo = step === 'intent' ? 1 : step === 'product' ? 2 : steps;
  const intentText = intent ? intentLabel(intent, kind) : '';
  const box = useRef<HTMLDivElement>(null);
  const briefBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (intent !== 'adoption' || products) return;
    fetch(apiUrl(`/api/products?tenantId=${encodeURIComponent(tenantId)}`))
      .then((r) => r.json())
      .then((d: { products?: ProductLite[] }) => setProducts((d.products ?? []).filter((p) => p.status === 'live')))
      .catch(() => setProducts([]));
  }, [intent, products, tenantId]);
  const finish = () => intent && brief.trim() && onPick({ intent, kind, ...(intent === 'adoption' ? { productId } : {}), brief: brief.trim() });
  const next = () => {
    if (step === 'intent') return setStep(intent === 'adoption' ? 'product' : 'brief');
    if (step === 'product') return setStep('brief');
    finish();
  };
  // A brief written for one intent doesn't carry over to another.
  // (What was typed in the ask bar stays: it was written before any intent was picked.)
  useEffect(() => setBrief(initialBrief ?? ''), [intent, initialBrief]);
  const back = () => setStep(step === 'brief' && intent === 'adoption' ? 'product' : 'intent');
  return (
    <div className="im-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="im" role="dialog" aria-modal="true" aria-labelledby="im-title" tabIndex={-1}>
        <header className="im-head">
          <div>
            {step !== 'intent' && (
              <div className="im-step">
                Step {stepNo} of {steps} · {intentText}
                {step === 'brief' && intent === 'adoption' ? ` · ${productName}` : ''}
              </div>
            )}
            <h2 id="im-title">{step === 'intent' ? `What do you want this ${noun} to do?` : step === 'product' ? 'Which product do you want to sell?' : `Describe your ${noun}`}</h2>
          </div>
          <button className="fpm-x" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="im-body">
        {step === 'intent' ? (
          <>
          {initialBrief && (
            <p className="im-idea">
              <b>Your idea:</b> “{initialBrief}”. Pick what it is for; you can edit the words on the next step.
            </p>
          )}
          {PICKER[kind].map((sec, n) => {
            const SecIcon = SECTION_ICON[sec.title];
            return (
            <div key={sec.title} className="im-section">
              <div className={`im-group${n ? ' divided' : ''}`}>
                <SecIcon size={16} aria-hidden="true" /> {sec.title}
              </div>
              <div className="im-grid" role="radiogroup" aria-label={sec.title}>
                {sec.items.map(({ key: k }, idx) => {
                  const { Icon, tone } = LOOK[k];
                  const wide = sec.items.length % 2 === 1 && idx === sec.items.length - 1;
                  return (
                    <button key={k} role="radio" aria-checked={intent === k} className={`im-tile${intent === k ? ' on' : ''}${wide ? ' wide' : ''}`} onClick={() => setIntent(k)}>
                      <span className={`im-icon ${tone}`} aria-hidden="true">
                        <Icon size={20} />
                      </span>
                      <b>{intentLabel(k, kind)}</b>
                      <span>{intentHint(k, kind)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            );
          })}
          </>
        ) : step === 'brief' ? (
          <div className="im-brief">
            <label className="im-brief-label" htmlFor="im-brief-text">
              {kind === 'flow'
                ? 'Who should join as they become eligible, what they should do within how many days of joining, channels and any offer or monthly budget. A sentence is enough; more detail helps.'
                : 'Who it is for, the dates and any occasion, what counts as success by the end, channels and any offer or budget. A sentence is enough; more detail helps.'}
            </label>
            <div className="vx-field">
            <textarea
              ref={briefBox}
              id="im-brief-text"
              className="im-brief-text"
              rows={5}
              autoFocus
              value={brief}
              placeholder={
                kind === 'flow'
                  ? 'For example: every new cardholder joins on the day the card is issued; success is a first transaction within 30 days.'
                  : 'For example: a 3-week festive push to get light users spending more; success is total extra spend by the end date.'
              }
              onChange={(e) => setBrief(e.target.value)}
            />
            <MicButton value={brief} onChange={setBrief} tenantId={tenantId} target={briefBox} />
            </div>
            <div className="im-sugg-h">
              <AgentStar size={14} /> Start from a suggestion
            </div>
            <div className="im-sugg">
              {(intent ? (BRIEF_SUGGESTIONS[kind][intent] ?? []) : []).map((x) => {
                const text = x.brief.replace(/\{product\}/g, productName);
                return (
                  <button key={x.title} className={`im-sugg-card${brief === text ? ' on' : ''}`} onClick={() => setBrief(text)}>
                    <b>{x.title}</b>
                    <span>{text}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : products === null ? (
          <div className="cv-muted">Loading products…</div>
        ) : products.length === 0 ? (
          <div className="cv-muted">Nothing to cross-sell yet. Add products to the Cross-sell catalogue first.</div>
        ) : (
          <div className="im-grid" role="radiogroup" aria-label="Product">
            {products.map((p) => {
              const { Icon, tone } = PRODUCT_LOOK[p.product_type] ?? PRODUCT_LOOK.other;
              return (
                <button key={p.product_id} role="radio" aria-checked={productId === p.product_id} className={`im-tile${productId === p.product_id ? ' on' : ''}`} onClick={() => setProductId(p.product_id)}>
                  <span className={`im-icon ${tone}`} aria-hidden="true">
                    <Icon size={20} />
                  </span>
                  <b>{p.product_name}</b>
                  <span>{p.description}</span>
                </button>
              );
            })}
          </div>
        )}
        </div>
        <div className="im-actions">
          {step !== 'intent' ? (
            <button className="cv-btn im-back-btn" onClick={back}>
              <ArrowLeft size={15} /> Back
            </button>
          ) : (
            <button className="cv-btn" onClick={onClose}>
              Cancel
            </button>
          )}
          <button
            className="cv-btn primary"
            disabled={step === 'intent' ? !intent : step === 'product' ? !productId : !brief.trim()}
            onClick={next}
          >
            {step === 'brief' ? `Create ${noun}` : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  );
}
