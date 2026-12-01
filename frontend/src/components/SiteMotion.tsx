import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Site-wide motion that sits on top of every page and never changes what a page does:
 *  - a thin brand bar runs across the top each time the page changes
 *  - a hairline under it fills as a long page is scrolled
 *  - a "back to top" button appears once the page is scrolled well down
 *  - a picture that finishes loading eases from soft to sharp (it is never hidden while it loads)
 * Reduced motion: the bar and the picture effect are off; the button still works, without the animation.
 */
export function SiteMotion() {
  const loc = useLocation();
  const bar = useRef<HTMLDivElement>(null);
  const [showTop, setShowTop] = useState(false);

  // scroll progress (rAF-throttled, transform only) and the back-to-top button
  useEffect(() => {
    let raf = 0;
    const on = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const max = document.documentElement.scrollHeight - window.innerHeight;
        const p = max > 240 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
        if (bar.current) bar.current.style.transform = `scaleX(${p})`;
        setShowTop(window.scrollY > 700);
      });
    };
    on();
    window.addEventListener('scroll', on, { passive: true }); window.addEventListener('resize', on);
    return () => { window.removeEventListener('scroll', on); window.removeEventListener('resize', on); if (raf) cancelAnimationFrame(raf); };
  }, [loc.pathname]);

  // a lazy picture that has just loaded gets a one-off soften-to-sharp
  useEffect(() => {
    if (reducedMotion()) return;
    const h = (e: Event) => { const t = e.target as HTMLElement | null; if (t && t.tagName === 'IMG' && t.getAttribute('loading') === 'lazy') t.classList.add('img-in'); };
    document.addEventListener('load', h, true);
    return () => document.removeEventListener('load', h, true);
  }, []);

  const toTop = () => { try { window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' }); } catch { /* jsdom */ } };
  return (
    <>
      <div aria-hidden="true" className="site-progress-track"><div ref={bar} className="site-progress" /></div>
      <div key={loc.pathname} aria-hidden="true" className="route-progress" />
      {showTop && (
        <button type="button" onClick={toTop} aria-label="Back to top" className="to-top fixed right-4 z-30 grid h-11 w-11 place-items-center rounded-full border border-line bg-surface text-ink shadow-lg hover:border-brand">
          <svg className="to-top-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>)}
    </>
  );
}
