import type { Queryable } from '../db.js';
import { round2 } from './pricing.js';

/**
 * A customer's account with a venue owner, as a ledger: every booking charged (debit), every payment received, discount and
 * cancellation (credit), and every refund given back (debit), in time order. Balance = credits − debits: below zero the customer
 * still owes the venue; above zero the venue holds money of theirs.
 *
 * A cancellation credits back what was charged, less what the venue keeps (what was paid less what was refunded), so a cancelled
 * booking always settles to zero once its refunds are out. Unpaid online holds and lapsed bookings never reach the venue and are left out.
 */
export interface LedgerEntry { at: string; bookingId: string; reference: string; kind: 'booked' | 'received' | 'discount' | 'cancelled' | 'refund'; label: string; detail: string; debit: number; credit: number }

const MODE: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online', offline: 'At the venue', unpaid: 'At the venue', wallet: 'Wallet' };
const modeName = (m: string | null | undefined) => (m ? MODE[m] ?? m.charAt(0).toUpperCase() + m.slice(1) : 'At the venue');

export async function customerLedger(q: Queryable, bookingIds: string[]): Promise<LedgerEntry[]> {
  if (!bookingIds.length) return [];
  const books = (await q.query(
    `SELECT b.id, b.reference, b.status, b.source, b.total::float8 AS total, b.created_at, b.cancelled_at, b.series_id, COALESCE(b.pay_booking_id, b.id) AS pay_id,
            COALESCE(b.amount_paid, 0)::float8 AS amount_paid, COALESCE(b.payment_discount, 0)::float8 AS payment_discount, b.payment_method,
            COALESCE(b.refund_amount, 0)::float8 AS refund_amount, b.refund_mode, lower(b.during) AS starts_at, a.name AS area
       FROM bookings b JOIN playing_areas a ON a.id = b.area_id
      WHERE b.id = ANY($1::uuid[]) AND b.status NOT IN ('pending', 'expired')`, [bookingIds])).rows;
  if (!books.length) return [];
  const ids = books.map((b: any) => b.id); const payIds = [...new Set(books.map((b: any) => b.pay_id))];
  const [pays, wallet, recorded, refunds] = await Promise.all([
    q.query(`SELECT booking_id, amount::float8 AS amount, method, COALESCE(paid_at, created_at) AS at FROM payments
              WHERE booking_id = ANY($1::uuid[]) AND razorpay_payment_id IS NOT NULL AND status IN ('captured', 'refunded', 'partially_refunded')`, [payIds]),
    q.query(`SELECT booking_id, delta::float8 AS delta, kind, created_at AS at FROM wallet_ledger WHERE booking_id = ANY($1::uuid[]) AND kind IN ('booking_payment', 'booking_release', 'refund')`, [ids]),
    q.query(`SELECT booking_id, amount::float8 AS amount, COALESCE(discount, 0)::float8 AS discount, mode, note, created_at AS at FROM booking_payments WHERE booking_id = ANY($1::uuid[])`, [ids]),
    q.query(`SELECT booking_id, amount::float8 AS amount, status, COALESCE(processed_at, created_at) AS at FROM refunds WHERE booking_id = ANY($1::uuid[]) AND status <> 'failed'`, [ids]),
  ]);
  const iso = (d: any) => new Date(d).toISOString();
  const out: LedgerEntry[] = [];
  const add = (b: any, e: Omit<LedgerEntry, 'bookingId' | 'reference'>) => { if (e.debit > 0.004 || e.credit > 0.004 || e.kind === 'cancelled') out.push({ bookingId: b.id, reference: b.reference, ...e, debit: round2(e.debit), credit: round2(e.credit) }); };
  const byBooking = <T extends { booking_id: string }>(rows: T[], id: string) => rows.filter((r) => r.booking_id === id);
  const sum = (rows: any[], k: string) => round2(rows.reduce((n, r) => n + Number(r[k] || 0), 0));
  const capturedOn = new Set((pays.rows as any[]).map((p) => p.booking_id));

  for (const b of books as any[]) {
    const game = `${b.area} · game on ${new Date(b.starts_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`;
    add(b, { at: iso(b.created_at), kind: 'booked', label: b.status === 'blocked' ? `Event ${b.reference}` : `Booking ${b.reference}`, detail: game, debit: b.total, credit: 0 });

    // what was received for this booking, and what was given back
    let paid = 0; let disc = 0; let back = 0;
    const cardPays = byBooking(pays.rows as any[], b.id); // a series is paid once, on its first booking: the payment is shown there
    for (const p of cardPays) add(b, { at: iso(p.at), kind: 'received', label: 'Payment received', detail: `${modeName(p.method ?? 'online')} · ${b.reference}${b.series_id ? ' (for all its games)' : ''}`, debit: 0, credit: p.amount });
    const w = byBooking(wallet.rows as any[], b.id);
    const walletPaid = round2(-sum(w.filter((x) => x.kind === 'booking_payment'), 'delta'));
    for (const x of w) {
      if (x.kind === 'booking_payment') add(b, { at: iso(x.at), kind: 'received', label: 'Payment received', detail: `From wallet · ${b.reference}`, debit: 0, credit: -x.delta });
      else add(b, { at: iso(x.at), kind: 'refund', label: 'Refund given', detail: `${x.kind === 'refund' ? 'To wallet' : 'Wallet money returned'} · ${b.reference}`, debit: x.delta, credit: 0 });
    }
    back += sum(w.filter((x) => x.kind !== 'booking_payment'), 'delta');
    if (b.series_id) paid += (capturedOn.has(b.pay_id) ? round2(b.total - walletPaid) : 0) + walletPaid; // this game's share of the one payment
    else paid += sum(cardPays, 'amount') + walletPaid;

    const rec = byBooking(recorded.rows as any[], b.id);
    for (const r of rec) {
      add(b, { at: iso(r.at), kind: 'received', label: 'Payment received', detail: `${modeName(r.mode)} · ${b.reference}${r.note ? ` · ${r.note}` : ''}`, debit: 0, credit: r.amount });
      add(b, { at: iso(r.at), kind: 'discount', label: 'Discount given', detail: b.reference, debit: 0, credit: r.discount });
    }
    paid += sum(rec, 'amount'); disc += sum(rec, 'discount');
    if (b.source === 'offline') { // paid when the booking was made (before payments were recorded one by one)
      const atBooking = round2(b.amount_paid - sum(rec, 'amount')), discAtBooking = round2(b.payment_discount - sum(rec, 'discount'));
      add(b, { at: iso(b.created_at), kind: 'received', label: 'Payment received', detail: `${modeName(b.payment_method)} · ${b.reference}`, debit: 0, credit: Math.max(0, atBooking) });
      add(b, { at: iso(b.created_at), kind: 'discount', label: 'Discount given', detail: b.reference, debit: 0, credit: Math.max(0, discAtBooking) });
      paid += Math.max(0, atBooking); disc += Math.max(0, discAtBooking);
    }

    const rf = byBooking(refunds.rows as any[], b.id);
    for (const r of rf) add(b, { at: iso(r.at), kind: 'refund', label: 'Refund given', detail: `${r.status === 'pending' ? 'Online, in progress' : 'Online'} · ${b.reference}`, debit: r.amount, credit: 0 });
    back += sum(rf, 'amount');
    if (b.refund_amount > 0) { // given back at the venue
      add(b, { at: iso(b.cancelled_at ?? b.created_at), kind: 'refund', label: 'Refund given', detail: `${b.refund_mode === 'online' ? 'Online' : 'At the venue'} · ${b.reference}`, debit: b.refund_amount, credit: 0 });
      back += b.refund_amount;
    }

    if (b.status === 'cancelled') {
      const kept = round2(Math.max(0, paid + disc - back));
      add(b, { at: iso(b.cancelled_at ?? b.created_at), kind: 'cancelled', label: 'Booking cancelled', detail: kept > 0 ? `${b.reference} · ₹${kept} kept as cancellation charge` : b.reference, debit: 0, credit: Math.max(0, b.total - kept) });
    }
  }
  const order: Record<LedgerEntry['kind'], number> = { booked: 0, discount: 1, received: 2, cancelled: 3, refund: 4 };
  return out.sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || order[x.kind] - order[y.kind]);
}
