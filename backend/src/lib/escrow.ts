import type { Queryable } from '../db.js';
import { getSetting } from './settings.js';

/** Hours after a game ends before its money can be paid out to the venue owner (admin setting, default 48). */
export const holdHours = (q: Queryable) => getSetting<number>(q, 'payout_hold_hours', 48);

export interface Escrow { released: number; holding: number; disputed: number }

/**
 * What the platform holds for each owner. Customers pay PlaynX first; the owner's share is only released
 *  - after the game is over and the hold period has passed, and
 *  - while the customer has no open complaint (support ticket) on that booking.
 * `released` is what may be paid out, `holding` is waiting out the hold period, `disputed` is frozen by a complaint.
 * Walk-in (offline) bookings never pass through PlaynX, so they are never part of this.
 */
/** The venue's share of a booking, in SQL (alias b): a cancelled booking's is what was kept from the refund (set when it was cancelled). */
export const OWNER_SHARE_SQL = `(CASE WHEN b.status='cancelled' THEN COALESCE(b.owner_amount,0) WHEN b.advance_amount IS NOT NULL THEN GREATEST(0, b.advance_amount - COALESCE(b.commission_amount,0)) ELSE b.owner_amount END)`;
/** Bookings that earn the venue money: played ones, and cancelled ones where part of the payment was not refunded. */
export const EARNS_SQL = `(b.status='completed' OR (b.status='cancelled' AND b.owner_amount > 0))`;

export async function escrowByOwner(q: Queryable, now: Date, ownerId?: string): Promise<Map<string, Escrow>> {
  const hours = await holdHours(q);
  const { rows } = await q.query(
    `SELECT v.owner_id,
       COALESCE(sum(${OWNER_SHARE_SQL}) FILTER (WHERE NOT b.disputed AND upper(b.during) + make_interval(hours => $2::int) <= $1::timestamptz), 0)::float8 AS released,
       COALESCE(sum(${OWNER_SHARE_SQL}) FILTER (WHERE NOT b.disputed AND upper(b.during) + make_interval(hours => $2::int) >  $1::timestamptz), 0)::float8 AS holding,
       COALESCE(sum(${OWNER_SHARE_SQL}) FILTER (WHERE b.disputed), 0)::float8 AS disputed
     FROM (SELECT b.*, EXISTS (SELECT 1 FROM support_tickets t WHERE t.booking_id=b.id AND t.user_id=b.customer_id AND t.status IN ('open','in_progress')) AS disputed
             FROM bookings b WHERE ${EARNS_SQL} AND b.source='online') b
     JOIN venues v ON v.id=b.venue_id
     WHERE ($3::uuid IS NULL OR v.owner_id=$3::uuid)
     GROUP BY v.owner_id`, [now.toISOString(), hours, ownerId ?? null]);
  return new Map(rows.map((r: any) => [r.owner_id, { released: r.released, holding: r.holding, disputed: r.disputed }]));
}

export const emptyEscrow: Escrow = { released: 0, holding: 0, disputed: 0 };

export type ReleaseState = 'released' | 'holding' | 'complaint' | 'none';
/** When a booking's money reaches the owner and where it stands now; `none` for bookings that never earn (fully refunded, unpaid). A cancelled
 * booking earns only when part of its payment was kept (ownerAmount > 0). */
export function releaseOf(endsAt: string | Date, now: Date, hours: number, status: string, disputed: boolean, ownerAmount?: number): { releaseAt: string | null; state: ReleaseState } {
  const earns = ['confirmed', 'completed'].includes(status) || (status === 'cancelled' && Number(ownerAmount ?? 0) > 0);
  if (!earns) return { releaseAt: null, state: 'none' };
  const at = new Date(new Date(endsAt).getTime() + hours * 3600000);
  if (disputed) return { releaseAt: at.toISOString(), state: 'complaint' };
  return { releaseAt: at.toISOString(), state: at <= now ? 'released' : 'holding' };
}
