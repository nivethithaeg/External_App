import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { cx, themeClass } from '../lib/utils';

const W = 288, H = 348, EDGE = 8, GAP = 6;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const iso = (y: number, m: number, d: number) => { const x = new Date(Date.UTC(y, m, d)); return x.toISOString().slice(0, 10); };
const today = () => { const d = new Date(); return iso(d.getFullYear(), d.getMonth(), d.getDate()); };

/**
 * A normal date box whose calendar always opens inside the screen, instead of the browser's own calendar, which can run off a small one.
 * The real <input type="date"> stays: typing, labels, min, max, value and onChange work as usual. The calendar button opens this one; on a
 * touch screen, so does the whole box.
 */
export function PopDate({ wrapClassName, ...p }: InputHTMLAttributes<HTMLInputElement> & { wrapClassName?: string }) {
  const input = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState<{ y: number; m: number; years: boolean; top: number; left: number } | null>(null);
  const isOpen = !!pop, min = p.min ? String(p.min) : '', max = p.max ? String(p.max) : '';
  const out = (d: string) => (!!min && d < min) || (!!max && d > max);
  const open = () => {
    const el = input.current; if (!el || el.matches(':disabled') || el.readOnly) return;
    let at = el.value || today(); if (min && at < min) at = min; if (max && at > max) at = max;
    const r = el.getBoundingClientRect(), vh = window.innerHeight;
    const top = r.bottom + GAP + H + EDGE <= vh ? r.bottom + GAP : r.top - GAP - H >= EDGE ? r.top - GAP - H : Math.max(EDGE, vh - H - EDGE);
    setPop({ y: +at.slice(0, 4), m: +at.slice(5, 7) - 1, years: false, top, left: Math.max(EDGE, Math.min(r.left, window.innerWidth - W - EDGE)) });
  };
  const close = (refocus = false) => { setPop(null); if (refocus && window.matchMedia?.('(pointer: fine)').matches) input.current?.focus({ preventScroll: true }); };
  const pick = (v: string) => {
    const el = input.current;
    if (el && el.value !== v) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }
    close(true);
  };
  useEffect(() => {
    const el = box.current; if (!isOpen || !el) return;
    (el.querySelector<HTMLElement>('[aria-pressed="true"]') ?? el).focus({ preventScroll: true });
    const away = (e: Event) => { if (!el.contains(e.target as Node)) setPop(null); };
    const gone = () => setPop(null);
    window.addEventListener('scroll', away, true); window.addEventListener('resize', gone);
    return () => { window.removeEventListener('scroll', away, true); window.removeEventListener('resize', gone); };
  }, [isOpen]);
  const years = pop?.years;
  useEffect(() => { if (years) box.current?.querySelector<HTMLElement>('[data-year-now]')?.scrollIntoView?.({ block: 'center' }); }, [years]);
  const move = (by: number) => setPop((x) => { if (!x) return x; const d = new Date(Date.UTC(x.y, x.m + by, 1)); return { ...x, y: d.getUTCFullYear(), m: d.getUTCMonth() }; });
  const nav = 'grid h-9 w-9 place-items-center rounded-lg text-lg text-muted hover:bg-brand/10 hover:text-ink disabled:opacity-30';
  const value = input.current?.value ?? '', now = today(), thisYear = +now.slice(0, 4);
  const y0 = min ? +min.slice(0, 4) : thisYear - 100, y1 = max ? +max.slice(0, 4) : thisYear + 10;
  const first = pop ? new Date(Date.UTC(pop.y, pop.m, 1)).getUTCDay() : 0, count = pop ? new Date(Date.UTC(pop.y, pop.m + 1, 0)).getUTCDate() : 0;
  return (
    <span className={cx('relative block', wrapClassName)}>
      <input ref={input} {...p} type="date" />
      {!p.disabled && !p.readOnly && <span aria-hidden="true" data-pop-date="" className="absolute inset-y-0 right-0 w-11 cursor-pointer [@media(pointer:coarse)]:w-full" onClick={(e) => { e.preventDefault(); if (isOpen) close(); else open(); }} />}
      {pop && createPortal(
        <div className={themeClass()}>
          {/* a tap outside closes only this, and does not reach the form or pop-up behind it */}
          <div data-pop-away="" className="fixed inset-0 z-[84]" onClick={() => close()} />
          <div ref={box} role="dialog" aria-label="Choose a date" tabIndex={-1} style={{ top: pop.top, left: pop.left, width: W, maxHeight: `calc(100dvh - ${2 * EDGE}px)` }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); } }}
            className="fixed z-[85] overflow-y-auto rounded-2xl border border-line bg-surface p-3 text-sm text-ink shadow-[0_16px_40px_-12px_rgb(0_0_0/.55)] !outline-none">
            <div className="mb-1 flex items-center justify-between">
              <button type="button" aria-label="Previous month" className={nav} disabled={!!min && iso(pop.y, pop.m, 0) < min} onClick={() => move(-1)}>‹</button>
              <button type="button" aria-label="Choose the year" aria-expanded={pop.years} className="rounded-lg px-3 py-1.5 font-bold hover:bg-brand/10" onClick={() => setPop({ ...pop, years: !pop.years })}>{MONTHS[pop.m]} {pop.y} <span aria-hidden="true" className="text-xs text-muted">▾</span></button>
              <button type="button" aria-label="Next month" className={nav} disabled={!!max && iso(pop.y, pop.m + 1, 1) > max} onClick={() => move(1)}>›</button>
            </div>
            {pop.years
              ? <div className="grid h-[244px] grid-cols-4 gap-1 overflow-y-auto overscroll-contain">{Array.from({ length: Math.max(1, y1 - y0 + 1) }, (_, i) => y0 + i).map((y) => (
                <button key={y} type="button" data-year-now={y === pop.y ? '' : undefined} className={cx('h-10 rounded-lg', y === pop.y ? 'bg-brand font-semibold text-brand-ink' : 'hover:bg-brand/10')} onClick={() => setPop({ ...pop, y, years: false })}>{y}</button>))}</div>
              : <div className="grid grid-cols-7 content-start text-center" style={{ height: 244 }}>
                {DOW.map((d) => <span key={d} aria-hidden="true" className="grid h-7 place-items-center text-xs font-semibold text-muted">{d}</span>)}
                {Array.from({ length: first }, (_, i) => <span key={`b${i}`} />)}
                {Array.from({ length: count }, (_, i) => { const d = iso(pop.y, pop.m, i + 1), on = d === value; return (
                  <button key={d} type="button" aria-label={`${i + 1} ${MONTHS[pop.m]} ${pop.y}`} aria-pressed={on} disabled={out(d)} onClick={() => pick(d)}
                    className={cx('mx-auto grid h-9 w-9 place-items-center rounded-lg disabled:opacity-30', on ? 'bg-brand font-semibold text-brand-ink' : 'enabled:hover:bg-brand/10', !on && d === now && 'font-bold text-[rgb(var(--brand-text))] ring-1 ring-inset ring-brand/50')}>{i + 1}</button>); })}
              </div>}
            <div className="mt-1 flex justify-between font-semibold text-[rgb(var(--brand-text))]">
              {p.required ? <span /> : <button type="button" className="rounded-lg px-2 py-1.5 hover:bg-brand/10" onClick={() => pick('')}>Clear</button>}
              <button type="button" className="rounded-lg px-2 py-1.5 hover:bg-brand/10 disabled:opacity-30" disabled={out(now)} onClick={() => pick(now)}>Today</button>
            </div>
          </div>
        </div>, document.body)}
    </span>
  );
}
