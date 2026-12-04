import { io, type Socket } from 'socket.io-client';
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getToken } from './api';

let socket: Socket | null = null;
let tokenUsed: string | null = null;

export function getSocket(): Socket {
  const t = getToken();
  if (!socket || tokenUsed !== t) {
    socket?.disconnect();
    tokenUsed = t;
    socket = io(import.meta.env.VITE_API_URL || undefined, { auth: t ? { token: t } : {}, transports: ['websocket', 'polling'] });
  }
  return socket;
}

/** Calls onChange whenever slots for the venue change (booking, hold, block, cancellation). */
export function useVenueRealtime(venueId: string | undefined, onChange: () => void) {
  const cb = useRef(onChange); cb.current = onChange;
  useEffect(() => {
    if (!venueId) return;
    const s = getSocket();
    const join = () => s.emit('venue:watch', venueId);
    const handler = () => cb.current();
    join(); s.on('connect', join); s.on('slots:changed', handler);
    return () => { s.emit('venue:unwatch', venueId); s.off('connect', join); s.off('slots:changed', handler); };
  }, [venueId]);
}

export function useNotificationSocket(enabled: boolean, onNotification: (n: any) => void) {
  const cb = useRef(onNotification); cb.current = onNotification;
  useEffect(() => {
    if (!enabled) return;
    const s = getSocket(); const h = (n: any) => cb.current(n);
    s.on('notification', h);
    return () => { s.off('notification', h); };
  }, [enabled]);
}

/**
 * Live pages: when anything changes on the server (a booking, a price, venue details, a JusGo sync...), the data on
 * screen is read again, so nobody has to reload. Only the queries in use are fetched; the rest are fetched when opened.
 * A short random wait spreads the reads of many open pages; changes close together become one read.
 */
export function useLiveData(userKey?: string | null) {
  const qc = useQueryClient();
  useEffect(() => {
    const s = getSocket();
    let t: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (t) return;
      t = setTimeout(() => { t = null; qc.invalidateQueries(); }, 300 + Math.random() * 1200);
    };
    let wasConnected = s.connected;
    const onConnect = () => { if (wasConnected) refresh(); wasConnected = true; }; // back online: catch up on what was missed
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    s.on('data:changed', refresh); s.on('slots:changed', refresh); s.on('connect', onConnect);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      if (t) clearTimeout(t);
      s.off('data:changed', refresh); s.off('slots:changed', refresh); s.off('connect', onConnect);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [qc, userKey]); // a sign-in or sign-out makes a new socket: listen on that one
}
