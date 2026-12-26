import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button, Modal } from './ui';

/*
 * JusGo Partner API, "Show the JusGo notice in your app": a venue linked with JusGo is managed in JusGo. Its details, photos, playing areas,
 * slots, opening hours, prices and blocked times come from JusGo, are shown as JusGo sends them, and can't be changed here (R4, R5).
 *  - "You're connected to JusGo": once per venue, when the owner connects it (remembered in this browser).
 *  - "Managed in JusGo": every time someone tries to edit, delete or reprice anything JusGo sent, instead of the edit form. Nothing is saved.
 * Those parts of the page are read only, with a small JusGo badge. PlaynX's own bookings stay editable.
 */

export const JUSGO_LOGIN = 'https://jusgo.in/login';
export const JUSGO_TERMS = 'https://jusgo.in/terms';
/** The event the API layer sends when the server refuses a change that must be made in JusGo (code "managed_in_jusgo"). */
export const JUSGO_LOCKED_EVENT = 'playnx:managed-in-jusgo';

export const MANAGED_IN_JUSGO = [
  'Venue and playing area details: name, address, photos, sports, surface, opening hours',
  'Slots, blocked times and closed days',
  'Prices set by the venue owner',
  'Bookings made in JusGo or on other connected apps',
];

/** Which of the signed-in owner's (or their staff's) venues are managed in JusGo. */
export function useJusgoManaged() {
  const user = useAuth()?.user; // no sign-in (a page shown on its own): nothing is managed
  const side = user?.role === 'owner' ? 'owner' : user?.role === 'staff' ? 'staff' : null;
  const q = useQuery({ queryKey: ['jusgo-managed', side], enabled: !!side, staleTime: 60_000,
    queryFn: () => get<{ linked: boolean; venueIds: string[]; openAreaIds?: string[] }>(`/${side}/jusgo-managed`) });
  const ids = q.data?.venueIds ?? []; const open = q.data?.openAreaIds ?? []; // open: playing areas added on PlaynX that JusGo has not connected yet
  return { linked: !!q.data?.linked, venueIds: ids, isManaged: (venueId?: string | null, areaId?: string | null) => !!venueId && ids.includes(venueId) && !(areaId && open.includes(areaId)) };
}

/** The small JusGo badge on anything that comes from JusGo. */
export function JusgoBadge({ className = '' }: { className?: string }) {
  return <span className={`inline-flex items-center rounded-full bg-[#b5ea2d]/20 px-2 py-0.5 text-xs font-bold text-[#4d6b00] dark:text-[#b5ea2d] ${className}`}>JusGo</span>;
}

/** Popup 2: shown instead of an edit form when someone tries to change a JusGo detail. `what` names it, e.g. "the price". */
export function ManagedInJusGo({ open, what, onClose }: { open: boolean; what?: string; onClose(): void }) {
  return (
    <Modal open={open} onClose={onClose} title="Managed in JusGo">
      <div className="space-y-3 text-sm">
        <p>You can't change <strong>{what || 'this'}</strong> here. It comes from JusGo, so every app connected to this venue shows the same details.</p>
        <p>To change it, the venue owner updates it in JusGo. This app shows the change as soon as JusGo sends it.</p>
        <div className="flex flex-wrap items-center justify-end gap-4 pt-1">
          <a className="font-semibold text-[rgb(var(--brand-text))] hover:underline" href={JUSGO_LOGIN} target="_blank" rel="noopener noreferrer">Open JusGo</a>
          <Button onClick={onClose}>OK</Button>
        </div>
      </div>
    </Modal>
  );
}

/** When the server refuses a change (code managed_in_jusgo), wherever it came from, the same "Managed in JusGo" pop-up opens. */
export function JusgoLockedPopup() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(JUSGO_LOCKED_EVENT, show);
    return () => window.removeEventListener(JUSGO_LOCKED_EVENT, show);
  }, []);
  return <ManagedInJusGo open={open} onClose={() => setOpen(false)} />;
}

/** Popup 1: once per venue, when the owner has connected it to JusGo. */
export function ConnectedToJusGo() {
  const user = useAuth()?.user;
  const { venueIds } = useJusgoManaged();
  const seen = (id: string) => { try { return localStorage.getItem(`jusgo.connectedSeen.${id}`) === '1'; } catch { return false; } };
  const [closed, setClosed] = useState<string[]>([]);
  const next = user?.role === 'owner' ? venueIds.find((id) => !seen(id) && !closed.includes(id)) : undefined;
  if (!next) return null;
  const close = () => {
    try { for (const id of venueIds) localStorage.setItem(`jusgo.connectedSeen.${id}`, '1'); } catch { /* shows again next time */ }
    setClosed(venueIds);
  };
  return (
    <Modal open onClose={close} title="You're connected to JusGo">
      <div className="space-y-3 text-sm">
        <p><strong>PlaynX</strong> is now live with JusGo. Under the JusGo Terms and Conditions, this app <strong>must not change any details</strong> it gets from JusGo:</p>
        <ul className="list-disc space-y-1 pl-5">{MANAGED_IN_JUSGO.map((item) => <li key={item}>{item}</li>)}</ul>
        <p>They are shown exactly as JusGo sends them. Only the venue owner can change them, in JusGo. This app sends JusGo only its own bookings, holds and cancellations.</p>
        <div className="flex flex-wrap items-center justify-end gap-4 pt-1">
          <a className="font-semibold text-[rgb(var(--brand-text))] hover:underline" href={JUSGO_TERMS} target="_blank" rel="noopener noreferrer">Read the Terms</a>
          <Button onClick={close}>I understand</Button>
        </div>
      </div>
    </Modal>
  );
}

const EDITING = 'button, input, select, [data-pop-select], [data-pop-date], textarea, label, summary, [role="button"], [role="radio"], [role="switch"], [role="checkbox"], [role="tab"], [contenteditable="true"]';

/**
 * Wraps the edit controls of a venue. When the venue is managed in JusGo, they are read only: a "Managed in JusGo" bar with the JusGo badge
 * is shown, and pressing, typing or choosing anything inside opens "Managed in JusGo" instead (nothing is sent). Links still navigate, and
 * anything marked data-jusgo-free (a venue or date picker that only changes what is shown) still works.
 */
export function JusgoGuard({ venueId, areaId, what, children, banner = true }: { venueId?: string | null; areaId?: string | null; what: string; children: ReactNode; banner?: boolean }) {
  const { isManaged } = useJusgoManaged();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  if (!isManaged(venueId, areaId)) return <>{children}</>;
  const stop = (e: SyntheticEvent) => {
    const t = e.target as HTMLElement;
    if (!box.current?.contains(t) || t.closest('[data-jusgo-free]')) return; // a pop-up drawn elsewhere, or a free control
    if (t.closest('a[href]') && !t.closest(EDITING)) return; // a plain link only navigates
    if (!t.closest(EDITING)) return;
    e.preventDefault(); e.stopPropagation();
    if (e.type === 'click' || e.type === 'keydown' || e.type === 'paste') setOpen(true);
  };
  return (
    <div ref={box} data-jusgo-managed="true" onClickCapture={stop} onMouseDownCapture={stop} onKeyDownCapture={(e) => { if (e.key !== 'Tab') stop(e); }} onPasteCapture={stop} onSubmitCapture={stop} onChangeCapture={stop}>
      {banner && <p role="note" className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#b5ea2d]/50 bg-[#b5ea2d]/10 px-3 py-2 text-sm">
        <JusgoBadge /><span><b>Managed in JusGo.</b> These details come from JusGo and are read only here. Change them in JusGo.</span>
        <a className="ml-auto font-semibold text-[rgb(var(--brand-text))] hover:underline" href={JUSGO_LOGIN} target="_blank" rel="noopener noreferrer">Open JusGo</a></p>}
      <div className="jusgo-readonly">{children}</div>
      <ManagedInJusGo open={open} what={what} onClose={() => setOpen(false)} />
    </div>
  );
}
