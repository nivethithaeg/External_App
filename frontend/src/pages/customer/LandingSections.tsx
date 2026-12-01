import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Reveal, CountUp } from '../../components/Motion';
import { cx } from '../../lib/utils';

/*
 * Landing page sections taken from the PlaynX marketing site: a section bar (Venue owners, How it works, Sports, FAQ),
 * For turf owners, How PlaynX works, and Every sport. One app. The dashboard is an illustration with made-up numbers.
 */

const Kicker = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cx('lp-eyebrow mb-3 text-xs font-bold uppercase tracking-[.25em] text-[#7200FF] dark:text-[#C9A6FF]', className)}>{children}</p>;
const Grad = ({ children }: { children: ReactNode }) => <span className="lp-grad bg-gradient-to-r from-[#7200FF] via-[#A100FF] to-[#FF8C00] bg-clip-text text-transparent">{children}</span>;

/** the section bar under the hero; the links jump to the sections on this page */
export const SECTION_LINKS: [string, string][] = [['venue-owners', 'Venue owners'], ['how', 'How it works'], ['sports', 'Sports'], ['faq', 'FAQ']];
export function SectionBar() {
  const [on, setOn] = useState('');
  useEffect(() => { // the section on screen is highlighted
    if (typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { es.forEach((e) => { if (e.isIntersecting) setOn(e.target.id); }); }, { rootMargin: '-40% 0px -55% 0px' });
    SECTION_LINKS.forEach(([id]) => { const el = document.getElementById(id); if (el) io.observe(el); });
    return () => io.disconnect();
  }, []);
  return (
    <nav aria-label="On this page" className="sticky top-[80px] z-30 mx-auto w-fit max-w-full">
      <div className="lp-secbar flex gap-1 overflow-x-auto rounded-full bg-gradient-to-r from-[#101B5C] via-[#1D1A86] to-[#4B0FD6] p-1.5 shadow-[0_14px_30px_-14px_rgb(16_27_92/.8)]">
        {SECTION_LINKS.map(([id, label]) => (
          <a key={id} href={`#${id}`} aria-current={on === id ? 'true' : undefined}
            className={cx('whitespace-nowrap rounded-full px-4 py-2 text-sm font-semibold transition-colors duration-200 sm:px-5', on === id ? 'bg-white text-[#101B5C]' : 'text-white/85 hover:bg-white/10 hover:text-white')}>{label}</a>))}
      </div>
    </nav>
  );
}

/* ------------------------------------------------------------------ For turf owners */
const OWNER_POINTS: [string, string][] = [
  ['📝', 'Online venue registration, verified by our team before going live'],
  ['🗓️', 'Slot, booking and pricing management for every playing area'],
  ['🏦', 'Automatic payouts 48 hours after each game'],
  ['📈', 'Revenue tracking and downloadable reports'],
];
const BARS: [string, number][] = [['Mon', 45], ['Tue', 38], ['Wed', 55], ['Thu', 50], ['Fri', 72], ['Sat', 96], ['Sun', 88]];
const CAL = ['bb.bxbb', 'bbbbbbb', '.bb.bbb'];
const inr = (n: number) => Math.round(n).toLocaleString('en-IN');

export function OwnersSection() {
  return (
    <section id="venue-owners" aria-labelledby="owners-h" className="scroll-mt-36">
      <div className="grid items-center gap-12 lg:grid-cols-2">
        <div>
          <Reveal><Kicker>For turf owners</Kicker>
            <h2 id="owners-h" className="font-display text-3xl font-extrabold tracking-tight sm:text-5xl">Own a turf? <Grad>Fill every hour.</Grad></h2>
            <p className="mt-4 max-w-xl text-muted">Bring your sports venue online with PlaynX. Manage your venue, slots, pricing, staff and customer bookings from one dashboard, and get paid straight to your bank.</p></Reveal>
          <ul className="mt-6 space-y-3">{OWNER_POINTS.map(([ic, t], k) => (
            <Reveal as="li" key={t} delay={0.1 + k * 0.08} y={14} className="lp-owner-pt flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 shadow-card">
              <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#FFF4E5] text-lg dark:bg-surface2">{ic}</span><span className="text-sm font-medium">{t}</span></Reveal>))}</ul>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link to="/owner/register" className="lp-shine btn rounded-full bg-gradient-to-r from-[#FFB020] to-[#FF8C00] !px-6 !py-3 text-base text-[#101B5C] shadow-[0_12px_28px_-10px_rgb(255_140_0/.7)] hover:-translate-y-0.5">Register your turf</Link>
            <Link to="/owner/login" className="btn rounded-full border-2 border-line !px-6 !py-3 text-base hover:border-brand/50">Owner login</Link>
          </div>
        </div>
        <Reveal delay={0.15}>
          <figure aria-label="Example owner dashboard with made-up numbers" className="lp-owner-dash overflow-hidden rounded-3xl border border-[#E4DEF4] bg-white text-[#11152F] shadow-[0_30px_60px_-25px_rgb(16_27_92/.55)]">
            <div className="flex items-center gap-2 bg-[#101B5C] px-4 py-3 text-white"><span className="flex gap-1.5" aria-hidden="true"><i className="h-2.5 w-2.5 rounded-full bg-[#FF5F57]" /><i className="h-2.5 w-2.5 rounded-full bg-[#FEBC2E]" /><i className="h-2.5 w-2.5 rounded-full bg-[#28C840]" /></span><b className="ml-2 text-xs">Venue Owner Portal</b><small className="ml-auto text-[10px] text-white/60">Example · made-up data</small></div>
            <div className="grid grid-cols-3 gap-2 p-4">
              {([['This week', 48, (n: number) => `${Math.round(n)} bookings`, '▲ busy weekend'], ['Revenue', 62400, (n: number) => `₹${inr(n)}`, '▲ peak hours'], ['Next payout', 18750, (n: number) => `₹${inr(n)}`, 'in 48 hrs']] as [string, number, (n: number) => string, string][]).map(([l, v, f, e]) => (
                <div key={l} className="rounded-xl bg-[#F5F0FF] p-2.5"><small className="block text-[10px] font-bold uppercase text-[#777B90]">{l}</small><b className="block font-display text-sm sm:text-base"><CountUp value={v} format={f} duration={1.4} /></b><em className="text-[10px] not-italic text-[#16A34A]">{e}</em></div>))}
            </div>
            <div className="px-4">
              <div className="flex h-32 items-end gap-2 rounded-xl bg-[#FAFAFE] p-3" aria-hidden="true">{BARS.map(([d, h], i) => (
                <div key={d} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                  <span className={cx('lp-ownbar w-full rounded-t-md', h > 80 ? 'bg-gradient-to-t from-[#FF8C00] to-[#FFB020]' : 'bg-gradient-to-t from-[#7200FF] to-[#A100FF]')} style={{ height: `${h}%`, animationDelay: `${0.2 + i * 0.07}s` }} />
                  <span className="text-[9px] text-[#777B90]">{d}</span></div>))}</div>
            </div>
            <div className="space-y-1.5 p-4" aria-hidden="true">{CAL.map((row, r) => (
              <div key={r} className="flex items-center gap-1.5"><span className="w-9 text-[10px] text-[#777B90]">{6 + r} PM</span>
                {row.split('').map((c, i) => <i key={i} style={{ animationDelay: `${0.3 + (r * 7 + i) * 0.03}s` }} className={cx('lp-pop h-5 flex-1 rounded', c === 'b' ? 'bg-gradient-to-br from-[#7200FF] to-[#A100FF]' : c === 'x' ? 'bg-[#E4DEF4] [background-image:repeating-linear-gradient(45deg,transparent_0_4px,rgb(16_27_92/.15)_4px_6px)]' : 'border border-[#E4DEF4]')} />)}</div>))}</div>
          </figure>
        </Reveal>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ How PlaynX works */
const STEPS: [string, string, string][] = [
  ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4-4', 'Explore', 'Discover sports venues near you.'],
  ['M7 3v3m10-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z', 'Select', 'Choose your sport, date and time.'],
  ['M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Zm-3 9 2 2 4-4', 'Book', 'Pay securely and get your slot confirmed.'],
  ['M8 5v14l11-7L8 5Z', 'Play', 'Enjoy your game, and repeat the experience.'],
];
export function HowSection() {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: '0px 0px -20% 0px' });
    io.observe(ref.current); return () => io.disconnect();
  }, [seen]);
  return (
    <section id="how" aria-labelledby="how-h" className="scroll-mt-36">
      <Reveal className="text-center"><Kicker className="justify-center">How PlaynX works</Kicker>
        <h2 id="how-h" className="font-display text-3xl font-extrabold tracking-tight sm:text-5xl">Book your game in <Grad>4 simple steps</Grad></h2></Reveal>
      <div ref={ref} className={cx('lp-steps relative mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4', seen && 'is-seen')}>
        <span aria-hidden="true" className="lp-steps-line absolute left-[12.5%] right-[12.5%] top-8 hidden h-1 rounded-full lg:block" />
        {STEPS.map(([d, t, s], i) => (
          <div key={t} className="lp-step relative text-center" style={{ '--i': i } as CSSProperties}>
            <div className={cx('lp-step-ico relative z-10 mx-auto grid h-16 w-16 place-items-center rounded-2xl text-white shadow-[0_14px_28px_-12px_rgb(114_0_255/.7)]', i === 3 ? 'bg-gradient-to-br from-[#FFB020] to-[#FF8C00]' : 'bg-gradient-to-br from-[#7200FF] to-[#A100FF]')}>
              <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} pathLength={1} /></svg></div>
            <span className="mt-4 block text-xs font-bold uppercase tracking-[.2em] text-[#7200FF] dark:text-[#C9A6FF]">Step {i + 1}</span>
            <h3 className="mt-1 font-display text-xl font-bold">{t}</h3>
            <p className="mt-1 text-sm text-muted">{s}</p>
          </div>))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ Every sport. One app. */
type Court = { name: string; text: string; tags: string[]; color: string; svg: ReactNode };
const SPORT_CARDS: Court[] = [
  { name: 'Football', text: 'Five-a-side to seven-a-side turfs, floodlit for evening matches.', tags: ['5v5', '7v7', 'Floodlit'], color: '#16A34A',
    svg: <><rect x="10" y="10" width="180" height="100" rx="3" pathLength={1} /><path d="M100 10v100" pathLength={1} /><circle cx="100" cy="60" r="18" pathLength={1} /><path d="M10 32h28v56H10M190 32h-28v56h28" pathLength={1} /><path d="M10 46h10v28H10M190 46h-10v28h10" pathLength={1} /></> },
  { name: 'Cricket', text: 'Net practice and box-cricket turfs for your team.', tags: ['Box cricket', 'Nets'], color: '#FF8C00',
    svg: <><ellipse cx="100" cy="60" rx="88" ry="50" pathLength={1} /><ellipse cx="100" cy="60" rx="46" ry="26" pathLength={1} /><rect x="92" y="38" width="16" height="44" pathLength={1} /><path d="M88 44h24M88 76h24" pathLength={1} /></> },
  { name: 'Badminton', text: 'Indoor courts for singles and doubles.', tags: ['Indoor', 'Singles', 'Doubles'], color: '#7200FF',
    svg: <><rect x="22" y="14" width="156" height="92" pathLength={1} /><path d="M22 22h156M22 98h156" pathLength={1} /><path d="M100 14v92" pathLength={1} /><path d="M80 22v76M120 22v76M30 60h50M120 60h50" pathLength={1} /></> },
  { name: 'Tennis', text: 'Hard and clay courts for rallies and coaching.', tags: ['Hard court', 'Clay'], color: '#84A31A',
    svg: <><rect x="12" y="14" width="176" height="92" pathLength={1} /><path d="M12 26h176M12 94h176" pathLength={1} /><path d="M100 10v100" pathLength={1} /><path d="M56 26v68M144 26v68M56 60h88" pathLength={1} /></> },
  { name: 'Basketball', text: 'Full and half courts for pick-up games.', tags: ['Full court', 'Half court'], color: '#EA580C',
    svg: <><rect x="10" y="10" width="180" height="100" rx="2" pathLength={1} /><path d="M100 10v100" pathLength={1} /><circle cx="100" cy="60" r="14" pathLength={1} /><path d="M10 46h30v28H10M190 46h-30v28h30" pathLength={1} /><path d="M10 18h12a42 42 0 0 1 0 84H10M190 18h-12a42 42 0 0 0 0 84h12" pathLength={1} /></> },
  { name: 'Volleyball', text: 'Sand and hard courts for beach and indoor play.', tags: ['Beach', 'Indoor'], color: '#2563EB',
    svg: <><rect x="20" y="20" width="160" height="80" pathLength={1} /><path d="M100 12v96" pathLength={1} /><path d="M73 20v80M127 20v80" pathLength={1} /></> },
];
export function SportsSection() {
  return (
    <section id="sports" aria-labelledby="sports-h" className="scroll-mt-36">
      <Reveal className="text-center"><Kicker className="justify-center">Choose your game</Kicker>
        <h2 id="sports-h" className="font-display text-3xl font-extrabold tracking-tight sm:text-5xl">Every sport. <Grad>One app.</Grad></h2></Reveal>
      <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {SPORT_CARDS.map((s, i) => (
          <Reveal key={s.name} delay={i * 0.07}>
            <article className="lp-sport group relative h-full overflow-hidden rounded-3xl border border-line bg-surface p-5 shadow-card" style={{ '--a': s.color } as CSSProperties}>
              <div className="rounded-2xl bg-[color-mix(in_srgb,var(--a)_8%,transparent)] p-3">
                <svg viewBox="0 0 200 120" className="lp-court h-32 w-full" fill="none" stroke="var(--a)" strokeWidth="2" aria-hidden="true">{s.svg}<circle className="lp-court-ball" cx="100" cy="60" r="4" fill="var(--a)" stroke="none" /></svg>
              </div>
              <div className="mt-4 flex items-start justify-between gap-3">
                <div><span className="text-xs font-bold text-[var(--a)]">{String(i + 1).padStart(2, '0')}</span>
                  <h3 className="font-display text-2xl font-bold">{s.name}</h3></div>
                <span aria-hidden="true" className="lp-sport-go grid h-10 w-10 place-items-center rounded-full border border-line text-lg">→</span>
              </div>
              <p className="mt-1 text-sm text-muted">{s.text}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">{s.tags.map((t) => <span key={t} className="chip">{t}</span>)}</div>
            </article>
          </Reveal>))}
      </div>
    </section>
  );
}
