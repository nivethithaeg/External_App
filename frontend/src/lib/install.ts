import { useEffect, useState } from 'react';

interface InstallEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }
let saved: InstallEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); saved = e as InstallEvent; listeners.forEach((l) => l()); });
  window.addEventListener('appinstalled', () => { saved = null; listeners.forEach((l) => l()); });
}

/** inside the PlaynX mobile app (a WebView) */
export const inMobileApp = () => typeof window !== 'undefined' && !!(window as unknown as { ReactNativeWebView?: unknown }).ReactNativeWebView;

/**
 * An iPhone or iPad browser that has not added PlaynX to the Home Screen. Safari never offers to install a site,
 * so there it is added by hand: Share, then "Add to Home Screen". (iPadOS reports itself as a Mac with a touch screen.)
 */
function iosNotInstalled() {
  if (typeof navigator === 'undefined' || inMobileApp()) return false;
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = (navigator as unknown as { standalone?: boolean }).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
  return ios && !standalone;
}

/**
 * `canInstall` is true when the browser is offering to install PlaynX (Chrome, Edge and Android): `install()` shows its own prompt.
 * `iosSteps` is true on an iPhone or iPad, where the person adds it to the Home Screen themselves: show them how.
 */
export function useInstallApp() {
  const [, tick] = useState(0);
  useEffect(() => { const l = () => tick((n) => n + 1); listeners.add(l); return () => { listeners.delete(l); }; }, []);
  return { canInstall: !!saved, iosSteps: !saved && iosNotInstalled(), install: async () => { const e = saved; if (!e) return; await e.prompt(); await e.userChoice; saved = null; listeners.forEach((l) => l()); } };
}
