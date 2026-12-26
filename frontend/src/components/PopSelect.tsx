import { useEffect, useRef, useState, type CSSProperties, type SelectHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { cx, themeClass } from '../lib/utils';

const GAP = 6, EDGE = 8, MAX_H = 224;
interface Row { value: string; label: string; disabled: boolean }

/**
 * A normal <select> whose list opens as a short scrolling list right by the field, instead of the browser's own list, which on a small
 * screen covers the page. The real <select> stays (keyboard, labels, value and onChange work as usual); a layer over it takes the taps.
 */
export function PopSelect({ wrapClassName, children, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { wrapClassName?: string }) {
  const sel = useRef<HTMLSelectElement>(null), list = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState<{ rows: Row[]; style: CSSProperties } | null>(null);
  const open = () => {
    const s = sel.current; if (!s || s.matches(':disabled')) return;
    const rows = Array.from(s.options, (o) => ({ value: o.value, label: o.text, disabled: o.disabled }));
    const r = s.getBoundingClientRect(), below = window.innerHeight - r.bottom - GAP - EDGE, above = r.top - GAP - EDGE;
    const up = below < Math.min(MAX_H, rows.length * 40 + 10) && above > below;
    const width = Math.min(Math.max(r.width, 76), window.innerWidth - 2 * EDGE);
    setPop({ rows, style: { width, left: Math.max(EDGE, Math.min(r.left, window.innerWidth - width - EDGE)), maxHeight: Math.max(120, Math.min(MAX_H, up ? above : below)),
      ...(up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }) } });
  };
  // back to the field only with a mouse: on a phone, focusing a <select> can bring up the phone's own list
  const close = (refocus = false) => { setPop(null); if (refocus && window.matchMedia?.('(pointer: fine)').matches) sel.current?.focus({ preventScroll: true }); };
  const pick = (v: string) => {
    const s = sel.current;
    if (s && s.value !== v) { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }
    close(true);
  };
  const isOpen = !!pop;
  useEffect(() => {
    const el = list.current; if (!isOpen || !el) return;
    const cur = el.querySelector<HTMLElement>('[aria-selected="true"]') ?? el.querySelector<HTMLElement>('[role="option"]');
    if (cur) { el.scrollTop = cur.offsetTop - (el.clientHeight - cur.offsetHeight) / 2; cur.focus({ preventScroll: true }); }
    const away = (e: Event) => { if (!el.contains(e.target as Node)) setPop(null); };
    const gone = () => setPop(null);
    window.addEventListener('scroll', away, true); window.addEventListener('resize', gone);
    return () => { window.removeEventListener('scroll', away, true); window.removeEventListener('resize', gone); };
  }, [isOpen]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    const all = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? []), i = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
    if (to !== null) { e.preventDefault(); all[Math.max(0, Math.min(all.length - 1, to))]?.focus(); return; }
    // typing a letter goes to the next choice that starts with it, as in a normal list
    if (e.key.length === 1 && e.key !== ' ') [...all.slice(i + 1), ...all.slice(0, i + 1)].find((b) => b.textContent?.toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
  };
  return (
    <span className={cx('relative block', wrapClassName)}>
      <select ref={sel} {...p}>{children}</select>
      {!p.disabled && <span aria-hidden="true" data-pop-select="" className="absolute inset-0 cursor-pointer" onClick={(e) => { e.preventDefault(); if (isOpen) close(); else open(); }} />}
      {pop && createPortal(
        <div className={themeClass()}>
          {/* a tap outside closes only this, and does not reach the form or pop-up behind it */}
          <div data-pop-away="" className="fixed inset-0 z-[84]" onClick={() => close()} />
          <div ref={list} role="listbox" aria-label={p['aria-label']} onKeyDown={key} style={pop.style}
            className="fixed z-[85] overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1 text-ink shadow-[0_16px_40px_-12px_rgb(0_0_0/.55)]">
            {pop.rows.map((o, i) => { const on = o.value === sel.current?.value; return (
              <button key={i} type="button" role="option" aria-selected={on} disabled={o.disabled} onClick={() => pick(o.value)}
                className={cx('block w-full rounded-lg px-3 py-2.5 text-left text-sm outline-none transition-colors disabled:opacity-50', on ? 'bg-brand font-semibold text-brand-ink' : 'hover:bg-brand/10 focus-visible:bg-brand/15')}>{o.label}</button>); })}
          </div>
        </div>, document.body)}
    </span>
  );
}
