import crypto from 'node:crypto';
import type { Ctx } from '../types.js';
import { JusgoError } from './jusgo.js';
import { cancelBooking } from './bookings.js';
import { priceParts } from './bookingDescription.js';
import { refreshCourtBusy } from './jusgoBookings.js';
import { HttpError, conflict } from '../errors.js';

/*
 * PlaynX -> JusGo by the API (Partner API R13-R18). On a court paired with JusGo the slot is held on JusGo before the customer pays, confirmed
 * once they have paid, and cancelled when they do not pay or the booking is cancelled; a moved booking is cancelled and made again.
 * jusgo_sent_bookings remembers each one. Checkout only waits for the hold; everything else is done by sendToJusgo every few seconds, again and
 * again with a growing wait until JusGo has it. A booking here (any state but 'off') is left out of the booking feed, so JusGo never gets it
 * twice; one JusGo would not take by the API is 'off' and goes by the feed as before.
 */

const TAKEN = new Set(['SLOT_TAKEN', 'AREA_UNAVAILABLE']);
const transient = (e: any) => !(e instanceof JusgoError) || e.status === 429 || e.status >= 500;
const keyTrouble = (e: any) => e instanceof JusgoError && [401, 402, 403].includes(e.status);
const why = (e: any) => `${e?.code ?? ''} ${e?.message ?? e}`.trim().slice(0, 300);
const iso = (d: any) => new Date(d).toISOString();

const LIVE = `(b.id IS NOT NULL AND b.deleted_at IS NULL AND b.status IN ('pending','confirmed','completed','no_show'))`;
const ROW = `SELECT s.*, b.status, b.reference, b.area_id AS b_area, b.venue_id, lower(b.during) AS b_start, upper(b.during) AS b_end, b.total::float8 AS total, b.cancel_reason,
      b.subtotal::float8 AS subtotal, b.discount::float8 AS discount, b.venue_discount::float8 AS venue_discount, c.code AS coupon_code,
      COALESCE(b.walkin_name, u.full_name) AS who, COALESCE(b.walkin_phone, u.phone) AS mobile, b.walkin_city AS city, COALESCE(b.walkin_email, u.email) AS email,
      b.notes, v.owner_id, EXISTS (SELECT 1 FROM owner_sync_keys k WHERE k.owner_id=v.owner_id) AS feed, ${LIVE} AS live,
      p.razorpay_payment_id, p.method AS pay_method, p.paid_at, p.amount::float8 AS paid_amount, p.status AS pay_status, b.series_id, COALESCE(b.wallet_amount,0)::float8 AS wallet
      FROM jusgo_sent_bookings s LEFT JOIN bookings b ON b.id=s.booking_id LEFT JOIN venues v ON v.id=b.venue_id LEFT JOIN users u ON u.id=b.customer_id LEFT JOIN coupons c ON c.id=b.coupon_id
      LEFT JOIN LATERAL (SELECT * FROM payments x WHERE x.booking_id=COALESCE(b.pay_booking_id, b.id) AND x.razorpay_payment_id IS NOT NULL ORDER BY x.paid_at DESC NULLS LAST LIMIT 1) p ON true`;
const load = async (ctx: Ctx, id: string) => (await ctx.db.query(`${ROW} WHERE s.booking_id=$1`, [id])).rows[0];

const set = (ctx: Ctx, id: string, patch: Record<string, unknown>) => {
  const cols = Object.keys(patch);
  return ctx.db.query(`UPDATE jusgo_sent_bookings SET ${cols.map((c, i) => `${c}=$${i + 2}`).join(', ')}, updated_at=now() WHERE booking_id=$1`, [id, ...cols.map((c) => patch[c])]);
};
const later = (ctx: Ctx, seconds: number) => new Date(ctx.now().getTime() + seconds * 1000).toISOString();
const done = { attempts: 0, last_error: null };
const stateOf = (b: any) => (String(b?.status).toUpperCase() === 'HELD' ? 'held' : 'confirmed');

function payment(r: any) {
  if (!r.razorpay_payment_id && !(r.wallet > 0)) return undefined;
  const METHOD: Record<string, string> = { upi: 'UPI', card: 'CARD', emi: 'CARD', netbanking: 'NET_BANKING', wallet: 'WALLET' };
  // a weekly series is paid in one go on its first booking, so a week's own share is its price
  const paid = r.series_id ? r.total : Math.round(((r.paid_amount ?? 0) + r.wallet) * 100) / 100;
  return { status: paid + 0.005 < r.total ? 'PARTIALLY_PAID' : 'PAID', method: r.razorpay_payment_id ? METHOD[String(r.pay_method)] ?? 'OTHER' : 'WALLET', amountPaid: paid,
    ...(r.razorpay_payment_id ? { transactionId: String(r.razorpay_payment_id).slice(0, 100) } : {}), ...(r.paid_at ? { paidAt: iso(r.paid_at) } : {}) };
}

/** With a coupon or a venue discount, the price breakdown too. Nothing about payment: the slot is held before the customer pays. */
const describe = (r: any) => [`Booked on PlaynX ${r.reference}`, ...(r.discount > 0 ? priceParts(r) : [])].join(' · ');

/** POST /v1/bookings for a row, and remember JusGo's id. Throws JusgoError. */
async function post(ctx: Ctx, r: any, hold: boolean, quick = false) {
  const pd = hold ? undefined : payment(r);
  const res = await ctx.jusgo!.createBooking({
    playingAreaId: r.jusgo_court_id, start: iso(r.starts_at), end: iso(r.ends_at), requestId: r.request_id, ...(hold ? { hold: true } : {}), externalReference: r.booking_id,
    ...(r.who ? { customerName: r.who } : {}), ...(r.mobile ? { customerMobile: r.mobile } : {}), ...(r.city ? { customerCity: r.city } : {}), ...(r.email ? { customerEmail: r.email } : {}),
    totalPrice: r.total, currency: 'INR', description: describe(r), ...(r.notes ? { note: String(r.notes).slice(0, 200) } : {}), ...(pd ? { paymentDetails: pd } : {}),
  }, quick ? 8000 : undefined);
  // a sandbox key: checked only, nothing is saved on JusGo
  if (res.sandbox || !res.booking?.id) await set(ctx, r.booking_id, { ...done, state: 'off' });
  else await set(ctx, r.booking_id, { ...done, jusgo_booking_id: res.booking.id, state: stateOf(res.booking), next_try_at: later(ctx, 0) });
}

/** Cancel on JusGo. Fine when there is nothing left there to cancel. */
async function cancelThere(ctx: Ctx, id: string, r: any) {
  const refunded = r.pay_status === 'refunded' ? { paymentDetails: { status: 'REFUNDED', amountPaid: r.paid_amount ?? 0 } } : {};
  try { await ctx.jusgo!.cancelBooking(id, { reason: String(r.cancel_reason ?? 'Cancelled on PlaynX').slice(0, 200), ...refunded }); }
  catch (e) {
    if (e instanceof JusgoError && ['BOOKING_NOT_FOUND', 'BOOKING_NOT_CANCELLABLE', 'TOO_LATE_TO_CANCEL', 'BOOKING_CHANGED'].includes(e.code)) return;
    throw e;
  }
}

/** PlaynX's own bookings on JusGo over this time on this court that still hold it. */
async function ownCopies(ctx: Ctx, r: any): Promise<any[]> {
  const { bookings } = await ctx.jusgo!.bookings(iso(r.starts_at), iso(r.ends_at));
  return (bookings ?? []).filter((x: any) => x.playingAreaId === r.jusgo_court_id && ['HELD', 'CONFIRMED'].includes(String(x.status).toUpperCase())
    && new Date(x.start) < new Date(r.ends_at) && new Date(x.end) > new Date(r.starts_at));
}

/** Bring one booking on JusGo in line with PlaynX. Throws when JusGo does not take it; sendToJusgo decides what follows. */
async function settle(ctx: Ctx, bookingId: string): Promise<void> {
  let r = await load(ctx, bookingId);
  if (!r || r.state === 'off') return;
  if (r.retire_id) { await cancelThere(ctx, r.retire_id, r); await set(ctx, bookingId, { retire_id: null, ...done }); }
  if (!r.live) {
    if (r.state === 'closed') return;
    // no id: the call that made it never got an answer, so JusGo may have it all the same
    const id = r.jusgo_booking_id ?? (await ownCopies(ctx, r)).find((x) => x.externalReference === bookingId)?.id;
    if (id) await cancelThere(ctx, id, r);
    await set(ctx, bookingId, { state: 'closed', ...done });
    return;
  }
  const moved = r.b_area !== r.area_id || iso(r.b_start) !== iso(r.starts_at) || iso(r.b_end) !== iso(r.ends_at);
  if (moved || r.state === 'closed') { // moved (or restored after a cancellation): cancel the old one, book again
    const court = (await ctx.db.query('SELECT jusgo_court_id FROM jusgo_area_links WHERE area_id=$1', [r.b_area])).rows[0]?.jusgo_court_id ?? null;
    const old = r.state === 'closed' ? null : r.jusgo_booking_id;
    await ctx.db.query(`UPDATE jusgo_sent_bookings SET retire_id=$2::text, old_ids = CASE WHEN $2::text IS NULL THEN old_ids ELSE array_append(old_ids, $2::text) END, jusgo_booking_id=NULL, request_id=$3,
        state=$4, area_id=$5, starts_at=$6, ends_at=$7, jusgo_court_id=COALESCE($8, jusgo_court_id), updated_at=now() WHERE booking_id=$1`,
      [bookingId, old, crypto.randomUUID(), court ? 'new' : 'off', r.b_area, r.b_start, r.b_end, court]);
    if (old) { await cancelThere(ctx, old, r); await set(ctx, bookingId, { retire_id: null }); }
    if (!court) return;
    r = await load(ctx, bookingId);
  }
  if (r.state === 'held' && r.status !== 'pending') {
    try { await ctx.jusgo!.confirmBooking(r.jusgo_booking_id); await set(ctx, bookingId, { state: 'confirmed', ...done }); return; }
    catch (e) {
      if (!(e instanceof JusgoError)) throw e;
      if (e.code === 'BOOKING_NOT_HELD' || e.code === 'BOOKING_CHANGED') {
        const { booking } = await ctx.jusgo!.booking(r.jusgo_booking_id);
        const st = String(booking?.status).toUpperCase();
        if (['CONFIRMED', 'COMPLETED', 'NO_SHOW'].includes(st)) { await set(ctx, bookingId, { state: 'confirmed', ...done }); return; }
      } else if (!['HOLD_EXPIRED', 'BOOKING_NOT_FOUND'].includes(e.code)) throw e;
      // the hold ran out: book the slot again, as a new booking
      await ctx.db.query(`UPDATE jusgo_sent_bookings SET request_id=$2, old_ids=array_append(old_ids, jusgo_booking_id), jusgo_booking_id=NULL, state='new', updated_at=now() WHERE booking_id=$1`, [bookingId, crypto.randomUUID()]);
      r = await load(ctx, bookingId);
    }
  }
  if (r.state === 'new') await post(ctx, r, r.status === 'pending');
}

/** JusGo sold the slot elsewhere before PlaynX's paid booking reached it (R16): the customer gets all their money back. */
async function soldElsewhere(ctx: Ctx, bookingId: string, e: JusgoError): Promise<void> {
  const r = await load(ctx, bookingId);
  if (!r?.live) return;
  const again = (seconds: number) => set(ctx, bookingId, { attempts: r.attempts + 1, next_try_at: later(ctx, seconds), last_error: why(e) });
  if (r.status === 'pending') { await again(30); return; } // not paid yet; once it is, this is tried again
  // never because of PlaynX's own copy: JusGo may already have this booking, or an older one of ours about to be cancelled there
  const own = await ownCopies(ctx, r);
  const same = own.find((x) => x.externalReference === bookingId || x.externalReference === r.reference);
  if (same) { await set(ctx, bookingId, { jusgo_booking_id: same.id, state: stateOf(same), ...done }); return; }
  if (own.length && r.attempts < 8) { await again(15); return; }
  await set(ctx, bookingId, { state: 'off', last_error: why(e) });
  if (r.status !== 'confirmed' || new Date(r.b_start) <= ctx.now()) return; // already being played
  const owner = (await ctx.db.query('SELECT id, email, full_name FROM users WHERE id=$1', [r.owner_id])).rows[0];
  if (!owner) return;
  try { await cancelBooking(ctx, { id: owner.id, email: owner.email, role: 'owner', adminRole: null, fullName: owner.full_name }, bookingId, 'The slot was already booked elsewhere'); }
  catch (x) { if (!(x instanceof HttpError)) throw x; console.warn(`[jusgo] booking ${bookingId} is sold on JusGo too and could not be cancelled: ${x.message}`); return; }
  await ctx.notifier.notify(owner.id, { title: 'A booking was cancelled: the slot was already taken', type: 'booking_cancelled', email: true, data: { bookingId },
    body: `Booking ${r.reference} was cancelled on PlaynX because the same slot had already been booked on JusGo. The customer gets a full refund.` });
}

/** A call failed for another reason: try again later (growing wait, at most 5 minutes), or leave the booking to the feed. */
async function notTaken(ctx: Ctx, bookingId: string, e: unknown): Promise<void> {
  const r = await load(ctx, bookingId);
  if (!r) return;
  // trouble with the key: a new booking of an owner whose JusGo reads our feed goes by the feed; anything else waits for the key to work again
  const giveUp = !transient(e) && (keyTrouble(e) ? r.feed && r.live && r.state === 'new' && !r.retire_id : true);
  if (giveUp) await set(ctx, bookingId, { state: 'off', last_error: why(e) });
  else await set(ctx, bookingId, { attempts: r.attempts + 1, last_error: why(e), next_try_at: later(ctx, Math.min(300, 5 * 2 ** Math.min(r.attempts, 8))) });
}

/**
 * Checkout, before payment: hold the slot of each booking on JusGo for 10 minutes. Throws 409 when JusGo says it is taken (nothing may be
 * charged: the caller lets the bookings go). JusGo not answering never stops a sale: it is tried again in the background.
 */
export async function holdOnJusgo(ctx: Ctx, bookingIds: string[]): Promise<void> {
  if (!ctx.jusgo?.configured) return;
  for (const id of bookingIds) {
    const b = (await ctx.db.query(`SELECT b.area_id, lower(b.during) AS s, upper(b.during) AS e, l.jusgo_court_id FROM bookings b JOIN jusgo_area_links l ON l.area_id=b.area_id WHERE b.id=$1`, [id])).rows[0];
    if (!b) return; // not a court paired with JusGo
    // an unpaid try of ours that is over may still hold the slot on JusGo: let it go first
    const stale = (await ctx.db.query(`SELECT s.booking_id FROM jusgo_sent_bookings s LEFT JOIN bookings b ON b.id=s.booking_id
        WHERE s.area_id=$1 AND s.starts_at < $3 AND s.ends_at > $2 AND s.booking_id <> $4 AND s.state IN ('new','held','confirmed') AND NOT ${LIVE}`, [b.area_id, b.s, b.e, id])).rows;
    for (const x of stale) await settle(ctx, x.booking_id).catch(() => {});
    await ctx.db.query(`INSERT INTO jusgo_sent_bookings (booking_id, request_id, jusgo_court_id, area_id, starts_at, ends_at, next_try_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [id, crypto.randomUUID(), b.jusgo_court_id, b.area_id, b.s, b.e, later(ctx, 30)]);
    try { await post(ctx, await load(ctx, id), true, true); }
    catch (e) {
      if (!(e instanceof JusgoError)) throw e;
      if (TAKEN.has(e.code)) {
        await set(ctx, id, { state: 'off', last_error: why(e) });
        void refreshCourtBusy(ctx, b.area_id, true).catch(() => {}); // so it shows as taken here too
        throw conflict('That slot has just been taken', 'slot_unavailable');
      }
      console.warn('[jusgo] could not hold a slot:', why(e));
      await notTaken(ctx, id, e);
    }
  }
}

/** Every few seconds: confirm what was paid, cancel what was let go, move what was moved. Returns how many bookings were looked at. */
let sending = false;
export async function sendToJusgo(ctx: Ctx): Promise<number> {
  if (sending || !ctx.jusgo?.configured) return 0;
  sending = true;
  try {
    const rows = (await ctx.db.query(
      `SELECT s.booking_id FROM jusgo_sent_bookings s LEFT JOIN bookings b ON b.id=s.booking_id
        WHERE s.state <> 'off' AND s.next_try_at <= $1::timestamptz AND s.ends_at > $1::timestamptz - interval '1 day'
          AND (s.retire_id IS NOT NULL
            OR (s.state IN ('new','held','confirmed') AND NOT ${LIVE})
            OR (s.state = 'new' AND ${LIVE})
            OR (s.state = 'held' AND ${LIVE} AND b.status <> 'pending')
            OR (s.state IN ('held','confirmed') AND ${LIVE} AND (b.area_id <> s.area_id OR lower(b.during) <> s.starts_at OR upper(b.during) <> s.ends_at))
            OR (s.state = 'closed' AND b.status = 'confirmed' AND b.deleted_at IS NULL AND lower(b.during) > $1::timestamptz))
        ORDER BY s.next_try_at LIMIT 50`, [ctx.now().toISOString()])).rows;
    for (const x of rows) {
      const id = x.booking_id as string;
      try { await settle(ctx, id); }
      catch (e) {
        try { if (e instanceof JusgoError && TAKEN.has(e.code)) await soldElsewhere(ctx, id, e); else { if (!(e instanceof JusgoError)) console.error('[jusgo] sending a booking failed', e); await notTaken(ctx, id, e); } }
        catch (y) { console.error('[jusgo] sending a booking failed', y); await notTaken(ctx, id, new Error(why(y))); }
      }
    }
    return rows.length;
  } finally { sending = false; }
}

export const jusgoState = {
  get: async (ctx: Ctx, key: string) => (await ctx.db.query('SELECT value FROM jusgo_state WHERE key=$1', [key])).rows[0]?.value as string | undefined,
  set: (ctx: Ctx, key: string, value: string) => ctx.db.query('INSERT INTO jusgo_state (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [key, value]),
};

/** PUT /v1/catalog: the venues and playing areas of the owners connected with JusGo, so JusGo pairs the ids. Sent only when the list changed. */
export async function pushJusgoCatalog(ctx: Ctx): Promise<boolean> {
  if (!ctx.jusgo?.configured) return false;
  const venues = (await ctx.db.query(
    `SELECT v.id, v.name, v.city, v.pincode AS "postalCode",
            COALESCE((SELECT json_agg(json_build_object('id', a.id, 'name', a.name, 'sportTypes',
               (SELECT COALESCE(json_agg(sp.name ORDER BY sp.name), '[]') FROM playing_area_sports s JOIN sports sp ON sp.id=s.sport_id WHERE s.playing_area_id=a.id)) ORDER BY a.name, a.id)
               FROM playing_areas a WHERE a.venue_id=v.id AND a.deletion_status IS NULL), '[]') AS "playingAreas"
       FROM venues v JOIN users u ON u.id=v.owner_id
      WHERE v.status IN ('ready','approved') AND v.deletion_status IS NULL AND (u.jusgo_user_id IS NOT NULL OR EXISTS (SELECT 1 FROM owner_sync_keys k WHERE k.owner_id=v.owner_id)
         OR EXISTS (SELECT 1 FROM jusgo_area_links l JOIN playing_areas a ON a.id=l.area_id WHERE a.venue_id=v.id))
      ORDER BY v.id`)).rows;
  const hash = crypto.createHash('sha256').update(JSON.stringify(venues)).digest('hex');
  const last = await jusgoState.get(ctx, 'catalog');
  if (hash === last || (!venues.length && !last)) return false;
  await ctx.jusgo.putCatalog(venues);
  await jusgoState.set(ctx, 'catalog', hash);
  return true;
}
