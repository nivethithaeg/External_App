import { CopyCode } from './Motion';

/** A booking's id (UUID) for admins, small, with a button that copies it (for Manual refund and support). */
export function BookingId({ id }: { id?: string | null }) {
  if (!id) return <span className="text-xs text-muted">—</span>;
  return (
    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <code className="break-all font-mono text-[10px] leading-tight text-muted" title={id}>{id}</code>
      <CopyCode code={id} />
    </div>
  );
}
