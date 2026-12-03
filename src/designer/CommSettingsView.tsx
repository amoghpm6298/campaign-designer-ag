// Operations › Communication settings (Nimit, 2026-12-03): every rule the designer must obey when it messages
// customers, as controls rather than text. Each control reads and writes the same Knowledge Base entry the designer
// has always read (same id, same wording format), so nothing downstream changes: the knowledge is still applied on
// every turn through knowledgeForPrompt. Delivery rates and the SMS fallback are the bank settings they always were.
import { ArrowDown, ArrowUp, Lock } from 'lucide-react';
import { DeliverySetting } from './DeliverySetting';
import { revertEntry, setEntryValue, type KnowledgeOverrides } from './knowledgeStore';
import type { KnowledgeBase, Tenant } from './types';
import './designer.css';
import './knowledge.css';

interface Props {
  knowledge: KnowledgeBase;
  seed: KnowledgeBase | null;
  overrides: KnowledgeOverrides;
  onOverrides: (o: KnowledgeOverrides) => void;
  tenant: Tenant | null;
}

const ID = {
  channel: (k: string) => `channel-costs-availability-${k.toLowerCase()}`,
  quiet: 'operational-constraints-quiet-hours',
  gap: 'preferences-minimum-hours-between-messages',
  order: 'preferences-channel-order',
  control: 'preferences-preferred-control-group-',
  risk: 'preferences-risk-appetite',
  dnc: 'operational-constraints-dnc-required',
  npa: 'operational-constraints-npa-exclusion-required',
};
const CHANNELS: [string, string][] = [
  ['WHATSAPP', 'WhatsApp'],
  ['SMS', 'SMS'],
  ['EMAIL', 'Email'],
  ['RCS', 'RCS'],
];
const NAME = Object.fromEntries(CHANNELS);
const RISK: { key: 'cautious' | 'balanced' | 'bold'; label: string; hint: string; value: string }[] = [
  { key: 'cautious', label: 'Cautious', hint: 'Fewer messages and smaller offers. A control group on anything new.', value: 'cautious. Send fewer messages and smaller offers. Put a control group on anything new. Prefer proven paths over new ideas.' },
  { key: 'balanced', label: 'Balanced', hint: 'Enough messages to work, with a test where it helps.', value: 'balanced. Send enough messages for the plan to work and include a test where it helps. Do not thin the plan to be safe.' },
  { key: 'bold', label: 'Bold', hint: 'More messages and bigger offers where the data backs them.', value: 'bold. Send more messages and bigger offers where the data backs them. Test new ideas freely.' },
];

const parseChannel = (v: string) => ({ cost: Number(/relativeCost\s*(\d+)/i.exec(v)?.[1] ?? 2), on: !/available:\s*false/i.test(v) });
const ORDER_PREFIX = /^Preferred order: [^.]*\.\s*/;
const parseOrder = (v: string): string[] => {
  const m = /^Preferred order: ([^.]*)\./.exec(v);
  const named = m ? m[1].split('→').map((x) => x.trim()) : [];
  const keys = named.map((n) => CHANNELS.find(([, label]) => label === n)?.[0]).filter((k): k is string => !!k);
  return [...keys, ...CHANNELS.map(([k]) => k).filter((k) => !keys.includes(k))];
};

export function CommSettingsView({ knowledge, seed, overrides, onOverrides, tenant }: Props) {
  const val = (id: string) => knowledge.entries.find((e) => e.id === id)?.value ?? '';
  const has = (id: string) => knowledge.entries.some((e) => e.id === id);
  const original = (id: string) => seed?.entries.find((e) => e.id === id)?.value ?? null;
  const set = (id: string, value: string) => onOverrides(setEntryValue(overrides, id, value));
  const changed = (id: string) => original(id) !== null && original(id) !== val(id);
  const Restore = ({ id, show }: { id: string; show?: string }) =>
    changed(id) ? (
      <span className="cs-changed">
        Changed{show ? ` from ${show}` : ''} ·{' '}
        <button className="cd-link" onClick={() => onOverrides(revertEntry(overrides, id))}>
          Restore
        </button>
      </span>
    ) : null;

  const quiet = /^(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})$/.exec(val(ID.quiet).trim());
  const gap = Number(/^(\d+)/.exec(val(ID.gap))?.[1] ?? 0);
  const order = parseOrder(val(ID.order));
  const moveOrder = (i: number, d: number) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    set(ID.order, `Preferred order: ${next.map((k) => NAME[k]).join(' → ')}. ${val(ID.order).replace(ORDER_PREFIX, '')}`.trim());
  };
  const risk = RISK.find((r) => val(ID.risk).toLowerCase().startsWith(r.key))?.key ?? null;

  return (
    <div className="cd-page cs-page">
      <div className="cd-page-head">
        <div>
          <h1>Communication settings</h1>
        </div>
      </div>

      <section className="cs-card">
        <header>
          <h2>Channels</h2>
          <p>Which channels the designer may use, and how they compare on cost.</p>
        </header>
        <div className="cs-rows">
          {CHANNELS.filter(([k]) => has(ID.channel(k))).map(([k, label]) => {
            const id = ID.channel(k);
            const c = parseChannel(val(id));
            const write = (p: Partial<typeof c>) => {
              const n = { ...c, ...p };
              set(id, `relativeCost ${n.cost}; available: ${n.on}`);
            };
            return (
              <div key={k} className={`cs-row${c.on ? '' : ' off'}`}>
                <div className="cs-label">
                  <b>{label}</b>
                  <Restore id={id} />
                </div>
                <div className="cs-ctl">
                  <span className="cs-seg" role="radiogroup" aria-label={`${label} cost`}>
                    {[1, 2, 3].map((n) => (
                      <button key={n} role="radio" aria-checked={c.cost === n} className={c.cost === n ? 'on' : ''} onClick={() => write({ cost: n })} disabled={!c.on}>
                        {'₹'.repeat(n)}
                      </button>
                    ))}
                  </span>
                  <Switch on={c.on} label={`Use ${label}`} onChange={(on) => write({ on })} />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="cs-card">
        <header>
          <h2>Timing</h2>
          <p>When customers may hear from the bank, and how often.</p>
        </header>
        <div className="cs-rows">
          {has(ID.quiet) && (
            <div className="cs-row">
              <div className="cs-label">
                <b>Quiet hours</b>
                <span>No messages in this window.</span>
                <Restore id={ID.quiet} show={original(ID.quiet) ?? undefined} />
              </div>
              <div className="cs-ctl">
                <input type="time" aria-label="Quiet hours start" value={quiet?.[1] ?? '21:00'} onChange={(e) => set(ID.quiet, `${e.target.value}–${quiet?.[2] ?? '09:00'}`)} />
                <span className="cs-to">to</span>
                <input type="time" aria-label="Quiet hours end" value={quiet?.[2] ?? '09:00'} onChange={(e) => set(ID.quiet, `${quiet?.[1] ?? '21:00'}–${e.target.value}`)} />
              </div>
            </div>
          )}
          {has(ID.gap) && (
            <div className="cs-row">
              <div className="cs-label">
                <b>Gap between messages</b>
                <span>The least time between two messages to one customer. Sooner is fine right after they open or click.</span>
                <Restore id={ID.gap} />
              </div>
              <div className="cs-ctl">
                <input
                  type="number"
                  min={0}
                  max={240}
                  aria-label="Minimum hours between messages"
                  value={gap || ''}
                  onChange={(e) => {
                    const n = Math.max(0, Math.min(240, Math.round(Number(e.target.value) || 0)));
                    const v = val(ID.gap);
                    set(ID.gap, /^\d+/.test(v) ? v.replace(/^\d+/, String(n)) : `${n} hours. ${v}`);
                  }}
                />
                <span className="cs-to">hours</span>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="cs-card">
        <header>
          <h2>Approach</h2>
          <p>How the designer plans each campaign.</p>
        </header>
        <div className="cs-rows">
          {has(ID.order) && (
            <div className="cs-row top">
              <div className="cs-label">
                <b>Channel order</b>
                <span>The first touch, then the fallbacks. Cost only breaks a tie.</span>
                <Restore id={ID.order} />
              </div>
              <ol className="cs-order">
                {order.map((k, i) => (
                  <li key={k}>
                    <span className="cs-n">{i + 1}</span> {NAME[k]}
                    <span className="cs-move">
                      <button aria-label={`Move ${NAME[k]} up`} disabled={i === 0} onClick={() => moveOrder(i, -1)}>
                        <ArrowUp size={13} />
                      </button>
                      <button aria-label={`Move ${NAME[k]} down`} disabled={i === order.length - 1} onClick={() => moveOrder(i, 1)}>
                        <ArrowDown size={13} />
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {has(ID.control) && (
            <div className="cs-row">
              <div className="cs-label">
                <b>Control group</b>
                <span>The share held back from messages, to measure the lift.</span>
                <Restore id={ID.control} show={`${original(ID.control)}%`} />
              </div>
              <div className="cs-ctl">
                <input
                  type="number"
                  min={0}
                  max={50}
                  aria-label="Control group percent"
                  value={val(ID.control)}
                  onChange={(e) => set(ID.control, String(Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0)))))}
                />
                <span className="cs-to">%</span>
              </div>
            </div>
          )}
          {has(ID.risk) && (
            <div className="cs-row top">
              <div className="cs-label">
                <b>Risk appetite</b>
                <span>{risk ? RISK.find((r) => r.key === risk)!.hint : 'Not set. The designer plans for results, not restraint.'}</span>
                <Restore id={ID.risk} />
              </div>
              <span className="cs-seg wide" role="radiogroup" aria-label="Risk appetite">
                {RISK.map((r) => (
                  <button key={r.key} role="radio" aria-checked={risk === r.key} className={risk === r.key ? 'on' : ''} onClick={() => set(ID.risk, r.value)}>
                    {r.label}
                  </button>
                ))}
              </span>
            </div>
          )}
        </div>
      </section>

      <section className="cs-card">
        <header>
          <h2>Always applied</h2>
          <p>Rules every campaign follows. They can't be turned off here.</p>
        </header>
        <div className="cs-rows">
          {[
            [ID.dnc, 'Do Not Contact list', 'Customers on the DNC list never get a message.'],
            [ID.npa, 'NPA and fraud exclusion', 'Accounts flagged NPA or fraud are always left out.'],
          ]
            .filter(([id]) => has(id))
            .map(([id, label, hint]) => (
              <div key={id} className="cs-row">
                <div className="cs-label">
                  <b>{label}</b>
                  <span>{hint}</span>
                </div>
                <div className="cs-ctl">
                  <span className="cs-locked">
                    <Lock size={12} aria-hidden="true" /> Always on
                  </span>
                </div>
              </div>
            ))}
        </div>
      </section>

      <div className="cs-delivery">
        <DeliverySetting tenant={tenant} />
      </div>
    </div>
  );
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} className={`cs-switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}
