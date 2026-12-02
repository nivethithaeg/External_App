import { useEffect, useState } from 'react';
import { Button, Modal } from './ui';

/** The event the API layer sends when the server says a change must be made in JusGo (code "managed_in_jusgo"). */
export const JUSGO_LOCKED_EVENT = 'playnx:managed-in-jusgo';

/**
 * A venue linked with JusGo is changed in JusGo only (JusGo's rule for partner apps): venue details, playing areas, slots, prices and blocked
 * times. Whatever page tries such a change, this pop-up says where to make it instead.
 */
export function JusgoLockedPopup() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(JUSGO_LOCKED_EVENT, show);
    return () => window.removeEventListener(JUSGO_LOCKED_EVENT, show);
  }, []);
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="This can be changed only in JusGo">
      <div className="space-y-3 text-sm">
        <p><b>Only changes made in JusGo are accepted. You cannot make this change from your app.</b></p>
        <p>The venue owner manages slots, prices, blocked times, playing areas (courts) and venue details in the JusGo owner portal.</p>
        <p className="text-muted">Ask the venue owner to make this change in the JusGo owner portal.</p>
        <div className="flex justify-end"><Button onClick={() => setOpen(false)}>OK</Button></div>
      </div>
    </Modal>
  );
}
