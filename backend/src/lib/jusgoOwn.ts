import type { Ctx } from '../types.js';
import type { JusgoChange } from './jusgo.js';

/*
 * What the venue owner changed on JusGo on a booking made on PlaynX (the last kinds in JusGo's "Booking changes"): moved to another time or
 * court, customer details, price, payment, played or no-show. (A cancellation, its undoing and a deletion are in jusgoBookings.ts.) Money is
 * never moved by itself: a new price is kept, and the owner and the customer are told to settle the difference at the venue.
 */
const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** The PlaynX booking a JusGo booking is: by the JusGo id, or by our id (or reference) that JusGo was given with it. */
export async function findOwn(ctx: Ctx, b: any): Promise<any | null> {
  const ref = String(b?.external_reference ?? b?.external_id ?? '').trim();
  return (await ctx.db.query(
    `SELECT b.*, lower(b.during) AS s, upper(b.during) AS e, v.owner_id, v.timezone FROM bookings b JOIN venues v ON v.id=b.venue_id
      WHERE b.block_kind IS NULL AND (b.id IN (SELECT booking_id FROM jusgo_sent_bookings WHERE jusgo_booking_id=$1) OR b.id IN (SELECT booking_id FROM jusgo_booking_details WHERE jusgo_booking_id=$1)
         OR ($2 <> '' AND (b.id::text=$2 OR b.reference=$2))) LIMIT 1`, [String(b?.id ?? ''), ref])).rows[0] ?? null;
}

/** An older JusGo copy of a PlaynX booking (its hold ran out, or it was moved): what happens to it changes nothing here. */
export const isOldCopy = async (ctx: Ctx, jusgoId: unknown) =>
  !!(await ctx.db.query('SELECT 1 FROM jusgo_sent_bookings WHERE $1 = ANY(old_ids) LIMIT 1', [String(jusgoId ?? '')])).rows[0];

async function keepDetails(ctx: Ctx, bookingId: string, jusgoId: string, patch: Record<string, unknown>) {
  const cols = Object.keys(patch);
  await ctx.db.query(`INSERT INTO jusgo_booking_details (booking_id, jusgo_booking_id${cols.map((c) => `, ${c}`).join('')}) VALUES ($1,$2${cols.map((_, i) => `,$${i + 3}`).join('')})
     ON CONFLICT (booking_id) DO UPDATE SET jusgo_booking_id=EXCLUDED.jusgo_booking_id, updated_at=now()${cols.map((c) => `, ${c}=EXCLUDED.${c}`).join('')}`,
    [bookingId, jusgoId, ...cols.map((c) => patch[c])]);
  await ctx.db.query('UPDATE bookings SET sync_updated_at=now() WHERE id=$1', [bookingId]); // the feed sends it again, as JusGo now has it
}

type Out = 'updated' | 'ignored' | 'conflict' | 'unmapped';
export async function applyOwnChange(ctx: Ctx, c: JusgoChange, resolve: (external: unknown, courtId: unknown) => Promise<string | null>): Promise<Out> {
  const b: any = c.booking; const nv: Record<string, any> = c.newValues ?? {}; const f = new Set(c.changedFields ?? []);
  const own = await findOwn(ctx, b);
  if (!own) return 'ignored';
  const jusgoId = String(b.id); let out: Out = 'ignored';
  const when = (d: any) => new Date(d).toLocaleString('en-IN', { timeZone: own.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

  if (c.type === 'booking.completed' || c.type === 'booking.no_show') { // kept for the records; the venue's share is worked out from PlaynX's own status
    await keepDetails(ctx, own.id, jusgoId, { status: c.type === 'booking.completed' ? 'COMPLETED' : 'NO_SHOW' });
    return 'updated';
  }

  if ((f.has('start') || f.has('end') || f.has('playing_area_id')) && ['pending', 'confirmed'].includes(own.status)) {
    const areaId = f.has('playing_area_id') ? await resolve(c.externalPlayingAreaId ?? b.external_playing_area_id, b.playing_area_id ?? nv.playing_area_id ?? c.playingAreaId) : own.area_id;
    const area = isUuid(areaId) ? (await ctx.db.query('SELECT a.id, a.name, a.venue_id, v.name AS venue_name FROM playing_areas a JOIN venues v ON v.id=a.venue_id WHERE a.id=$1 AND v.owner_id=$2', [areaId, own.owner_id])).rows[0] : null;
    if (!area) return 'unmapped';
    const start = new Date(b.start ?? nv.start ?? own.s), end = new Date(b.end ?? nv.end ?? own.e);
    if (area.id !== own.area_id || +start !== +new Date(own.s) || +end !== +new Date(own.e)) {
      const range = [area.id, start.toISOString(), end.toISOString()];
      try {
        await ctx.db.tx(async (q) => {
          // the busy-time check may have closed the new time for this very booking: that block goes
          await q.query(`DELETE FROM bookings x USING jusgo_slot_blocks j WHERE j.booking_id=x.id AND j.jusgo_booking_id LIKE 'avail:%' AND x.area_id=$1 AND x.during && tstzrange($2::timestamptz,$3::timestamptz,'[)')`, range);
          await q.query(`UPDATE bookings SET area_id=$2, during=tstzrange($3::timestamptz,$4::timestamptz,'[)'), venue_id=$5, rescheduled_at=$6, previous_starts_at=$7, reminder_24h_at=NULL, reminder_2h_at=NULL WHERE id=$1`,
            [own.id, ...range, area.venue_id, ctx.now().toISOString(), own.s]);
          // JusGo already has it at the new time: nothing to send
          await q.query('UPDATE jusgo_sent_bookings SET area_id=$2, starts_at=$3, ends_at=$4, jusgo_court_id=COALESCE($5, jusgo_court_id), updated_at=now() WHERE booking_id=$1', [own.id, ...range, b.playing_area_id ?? null]);
        });
      } catch (e: any) {
        if (e?.code !== '23P01') throw e;
        await ctx.notifier.notify(own.owner_id, { title: 'A booking moved on JusGo could not be moved here', type: 'owner_booking_rescheduled', email: true, data: { bookingId: own.id },
          body: `Booking ${own.reference} was moved on JusGo to ${area.name}, ${when(start)}, but that time is already taken on PlaynX. Please sort it out with the customer.` });
        return 'conflict';
      }
      ctx.realtime.toVenue(own.venue_id, 'slots:changed', { areaId: own.area_id });
      ctx.realtime.toVenue(area.venue_id, 'slots:changed', { areaId: area.id });
      if (own.customer_id) await ctx.notifier.notify(own.customer_id, { title: 'The venue moved your booking', type: 'booking_rescheduled', email: true, data: { link: `/bookings/${own.id}`, bookingId: own.id },
        body: `${area.venue_name} · ${area.name}: now ${when(start)} (was ${own.area_name ? `${own.area_name}, ` : ''}${when(own.s)}). Booking ${own.reference}; the reference is unchanged.` });
    }
    out = 'updated';
  }

  const patch: Record<string, unknown> = {};
  for (const k of ['customer_name', 'customer_mobile', 'customer_city']) if (f.has(k)) patch[k] = nv[k] ?? null;
  if (own.source === 'offline') { // the owner's own customer: PlaynX shows the correction too (a name and mobile cannot be emptied)
    if (patch.customer_name) await ctx.db.query('UPDATE bookings SET walkin_name=$2 WHERE id=$1', [own.id, patch.customer_name]);
    if (patch.customer_mobile) await ctx.db.query('UPDATE bookings SET walkin_phone=$2 WHERE id=$1', [own.id, patch.customer_mobile]);
    if ('customer_city' in patch) await ctx.db.query('UPDATE bookings SET walkin_city=$2 WHERE id=$1', [own.id, patch.customer_city]);
  }
  const price = f.has('total_price') && typeof nv.total_price === 'number' && nv.total_price >= 0 ? nv.total_price : null;
  if (price !== null) {
    const before = Number((await ctx.db.query('SELECT total_price FROM jusgo_booking_details WHERE booking_id=$1', [own.id])).rows[0]?.total_price ?? own.total);
    patch.total_price = price;
    if (own.source === 'offline') await ctx.db.query('UPDATE bookings SET subtotal=$2, total=$2, owner_amount=$2, discount=0, amount_paid=LEAST(COALESCE(amount_paid,0), $2) WHERE id=$1', [own.id, price]);
    else if (price !== before) {
      const diff = Math.abs(price - before); const up = price > before;
      await ctx.notifier.notify(own.owner_id, { title: 'Booking price changed on JusGo', type: 'owner_booking_price', email: true, data: { bookingId: own.id },
        body: `Booking ${own.reference} is now ${inr(price)} on JusGo (it was ${inr(before)}). PlaynX did not charge or refund anything: ${up ? `collect ${inr(diff)} from the customer` : `give ${inr(diff)} back to the customer`} at the venue.` });
      if (own.customer_id) await ctx.notifier.notify(own.customer_id, { title: 'The venue changed the price of your booking', type: 'booking_price', email: true, data: { link: `/bookings/${own.id}`, bookingId: own.id },
        body: `Booking ${own.reference} is now ${inr(price)} (it was ${inr(before)}). ${up ? `Please pay the extra ${inr(diff)} at the venue.` : `The venue will give you back ${inr(diff)}.`}` });
    }
  }
  if (f.has('payment')) patch.payment = nv.payment == null ? null : JSON.stringify(nv.payment);
  if (Object.keys(patch).length) { await keepDetails(ctx, own.id, jusgoId, patch); out = 'updated'; }
  return out;
}
