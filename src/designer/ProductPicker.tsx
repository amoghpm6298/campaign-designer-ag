// The Product filter on Benefits, Offers, Journeys and Campaigns (Nimit, 2026-12-02). A dropdown drawn by the page
// itself, not the browser's own: a native <select> list is drawn by the operating system, outside the page, so it
// doesn't show when the screen is shared in a call. Products grouped by type; keyboard: arrows, Enter, Escape.
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface PickerGroup {
  title: string;
  /** "All credit cards", when the page filters by a whole type (Benefits and Offers). */
  all?: { id: string; label: string; count?: number };
  items: { id: string; label: string; count?: number }[];
}

export function ProductPicker({ value, groups, onChange, allLabel = 'All products', allCount }: { value: string; groups: PickerGroup[]; onChange: (id: string) => void; allLabel?: string; allCount?: number }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const flat: { id: string; label: string; count?: number }[] = [{ id: 'all', label: allLabel, count: allCount }, ...groups.flatMap((g) => [...(g.all ? [g.all] : []), ...g.items])];
  const label = flat.find((o) => o.id === value)?.label ?? allLabel;

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, flat.findIndex((o) => o.id === value)));
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') return setOpen(false);
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) return (e.preventDefault(), setOpen(true));
    if (!open) return;
    if (e.key === 'ArrowDown') return (e.preventDefault(), setActive((i) => Math.min(flat.length - 1, i + 1)));
    if (e.key === 'ArrowUp') return (e.preventDefault(), setActive((i) => Math.max(0, i - 1)));
    if (e.key === 'Enter') return (e.preventDefault(), pick(flat[active].id));
  };

  let i = 0;
  const row = (o: { id: string; label: string; count?: number }, sub = false) => {
    const n = i++;
    return (
      <button
        key={o.id}
        type="button"
        role="option"
        aria-selected={o.id === value}
        data-i={n}
        className={`pp-opt${sub ? ' sub' : ''}${n === active ? ' active' : ''}${o.id === value ? ' on' : ''}`}
        onMouseEnter={() => setActive(n)}
        onClick={() => pick(o.id)}
      >
        <span className="pp-check">{o.id === value && <Check size={13} aria-hidden="true" />}</span>
        {o.label}
        {o.count !== undefined && <span className="pp-count">({o.count})</span>}
      </button>
    );
  };

  return (
    <div className="pp" ref={box} onKeyDown={onKey}>
      <button type="button" className={`pp-btn${value !== 'all' ? ' set' : ''}`} aria-haspopup="listbox" aria-expanded={open} aria-label={`Product: ${label}`} onClick={() => setOpen((v) => !v)}>
        <span className="pp-label">{label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="pp-menu" role="listbox" aria-label="Product">
          {row(flat[0])}
          {groups.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <div className="pp-group">{g.title}</div>
              {g.all && row(g.all, true)}
              {g.items.map((o) => row(o, true))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
