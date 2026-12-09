import crypto from 'node:crypto';
import type { Ctx } from '../types.js';
import type { JusgoChange } from './jusgo.js';
import { applyJusgoCatalog, applyJusgoDetailChange, resolveArea } from './jusgoDetails.js';
import { cancelBooking } from './bookings.js';
import { HttpError } from '../errors.js';
import { applyOwnChange, findOwn, isOldCopy } from './jusgoOwn.js';
import { takeJusgoChange } from './jusgoChanges.js';
import { jusgoState, pushJusgoCatalog } from './jusgoSend.js';

/*
 * JusGo -> PlaynX: a booking made anywhere else on JusGo (walk-in, phone, another app) closes the same slot on PlaynX, so it is never sold twice.
 * Each JusGo booking that holds a slot (HELD or CONFIRMED) becomes a PlaynX block on the paired playing area; when it is cancelled, expires or
 * is deleted, the block goes. A PlaynX booking the venue cancels on JusGo is cancelled here too, with a full refund (cancelOurs). Changes arrive from GET /v1/changes (polled every few seconds) or the webhook, in the same shape.
 * Venue, court and price changes are applied by jusgoDetails.ts; blocked times on a court (blocks, weekly_blocks) close slots here too.
 * The blocks are plain blocks, so the booking feed PlaynX gives JusGo never sends them back.
 */

const HOLDS_SLOT = new Set(['HELD', 'CONFIRMED']);
const FREES_SLOT = new Set(['CANCELLED', 'EXPIRED']);
const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export type ApplyResult = 'blocked' | 'moved' | 'freed' | 'duplicate' | 'ignored' | 'unmapped' | 'conflict' | 'updated';

async function removeBlock(ctx: Ctx, jusgoId: string): Promise<ApplyResult> {
  const m = (await ctx.db.query(
    `DELETE FROM bookings b USING jusgo_slot_blocks j WHERE j.jusgo_booking_id=$1 AND b.id=j.booking_id RETURNING b.venue_id, b.area_id`, [jusgoId])).rows[0];
  if (!m) return 'ignored';
  ctx.realtime.toVenue(m.venue_id, 'slots:changed', { areaId: m.area_id });
  return 'freed';
}

/** Put the slot on the PlaynX playing area (a new block, or the existing one moved). */
async function holdSlot(ctx: Ctx, jusgoId: string, areaId: string, start: string, end: string, channel: string | undefined): Promise<ApplyResult> {
  const area = (await ctx.db.query('SELECT a.id, a.venue_id FROM playing_areas a WHERE a.id=$1', [areaId])).rows[0];
  if (!area) return 'unmapped';
  const existing = (await ctx.db.query('SELECT booking_id FROM jusgo_slot_blocks WHERE jusgo_booking_id=$1', [jusgoId])).rows[0];
  try {
    if (existing) {
      await ctx.db.query(`UPDATE bookings SET venue_id=$2, area_id=$3, during=tstzrange($4::timestamptz,$5::timestamptz,'[)') WHERE id=$1`, [existing.booking_id, area.venue_id, area.id, start, end]);
      await ctx.db.query('UPDATE jusgo_slot_blocks SET updated_at=now() WHERE jusgo_booking_id=$1', [jusgoId]);
    } else {
      await ctx.db.tx(async (q) => {
        const b = (await q.query(
          `INSERT INTO bookings (reference, venue_id, area_id, during, status, notes, block_kind) VALUES ($1,$2,$3,tstzrange($4::timestamptz,$5::timestamptz,'[)'),'blocked',$6,'blocked') RETURNING id`,
          [`JSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, area.venue_id, area.id, start, end, `Booked on JusGo${channel ? ` (${channel.replace(/_/g, ' ')})` : ''}`])).rows[0];
        await q.query('INSERT INTO jusgo_slot_blocks (jusgo_booking_id, booking_id) VALUES ($1,$2)', [jusgoId, b.id]);
      });
    }
  } catch (e: any) {
    if (e?.code === '23P01') { // the slot is already taken on PlaynX: sold in both places at once
      console.warn(`[jusgo] booking ${jusgoId} overlaps a PlaynX booking on area ${areaId} ${start}..${end}; left for the owner to sort out`);
      return 'conflict';
    }
    throw e;
  }
  ctx.realtime.toVenue(area.venue_id, 'slots:changed', { areaId: area.id });
  return existing ? 'moved' : 'blocked';
}

/** Apply one change from JusGo, once (by its eventId). */
export async function applyJusgoChange(ctx: Ctx, c: JusgoChange): Promise<ApplyResult> {
  const kind = String(c?.type ?? '').split('.')[0];
  if (!c?.eventId || !['booking', 'playing_area', 'venue', 'pricing'].includes(kind)) return 'ignored';
  if ((await ctx.db.query('SELECT 1 FROM jusgo_webhook_deliveries WHERE delivery_id=$1', [c.eventId])).rows[0]) return 'duplicate';
  let out: ApplyResult = kind === 'booking' ? await apply(ctx, c) : (await applyJusgoDetailChange(ctx, c)) ? 'updated' : 'unmapped';
  if (c.type === 'playing_area.updated' && (c.changedFields ?? []).some((f) => f === 'blocks' || f === 'weekly_blocks')) {
    const areaId = await resolveArea(ctx.db, c.externalPlayingAreaId, c.playingAreaId);
    if (isUuid(areaId)) { await replaceCourtBlocks(ctx, areaId, String(c.playingAreaId ?? areaId), c.newValues ?? {}); out = 'updated'; }
  }
  await ctx.db.query('INSERT INTO jusgo_webhook_deliveries (delivery_id, event) VALUES ($1,$2) ON CONFLICT DO NOTHING', [c.eventId, c.type]);
  if (out === 'updated' || out === 'blocked' || out === 'moved' || out === 'freed') ctx.realtime.changed?.(); // a venue, court, price or booking changed on JusGo: open pages show it
  return out;
}

async function apply(ctx: Ctx, c: JusgoChange): Promise<ApplyResult> {
  const nv = c.newValues ?? {};
  const b = c.booking ?? nv.booking ?? null;
  const jusgoId = String(b?.id ?? c.entityId ?? '');
  if (!jusgoId) return 'ignored';
  const status = String(b?.status ?? nv.status ?? '').toUpperCase();
  if (b?.is_yours) { // a PlaynX booking JusGo has from us: what the venue did with it on JusGo
    if (await isOldCopy(ctx, jusgoId)) return 'ignored'; // a hold that ran out, or the time before we moved it
    const resolve = (external: unknown, court: unknown) => resolveArea(ctx.db, external, court);
    if (c.type === 'booking.deleted') return deleteOurs(ctx, b);
    if (c.type === 'booking.cancelled' || status === 'CANCELLED') {
      const freed = await removeBlock(ctx, jusgoId); // only when it was un-cancelled before
      const out = await cancelOurs(ctx, b);
      await applyOwnChange(ctx, c, resolve); // how JusGo now shows its payment
      return out === 'ignored' ? freed : out;
    }
    if (c.type === 'booking.confirmed' && String(c.previousValues?.status ?? '').toUpperCase() === 'CANCELLED') return uncancelOurs(ctx, b);
    return applyOwnChange(ctx, c, resolve);
  }
  if (c.type === 'booking.deleted') return removeBlock(ctx, jusgoId);
  if (FREES_SLOT.has(status) || c.type === 'booking.cancelled' || c.type === 'booking.expired') return removeBlock(ctx, jusgoId);
  if (c.type === 'booking.completed' || c.type === 'booking.no_show') return 'ignored'; // played: the slot is in the past

  // the PlaynX playing area: JusGo sends our own id once the court is paired with ours (Venues -> Your own IDs, or our catalog)
  const areaId = await resolveArea(ctx.db, c.externalPlayingAreaId ?? b?.external_playing_area_id, c.playingAreaId ?? b?.playing_area_id);
  if (!isUuid(areaId)) return 'unmapped';
  const current = (await ctx.db.query(
    `SELECT lower(b.during) AS s, upper(b.during) AS e FROM jusgo_slot_blocks j JOIN bookings b ON b.id=j.booking_id WHERE j.jusgo_booking_id=$1`, [jusgoId])).rows[0];
  const start = b?.start ?? nv.start ?? (current ? new Date(current.s).toISOString() : null);
  const end = b?.end ?? nv.end ?? (current ? new Date(current.e).toISOString() : null);
  if (!start || !end) return 'ignored';
  if (b && !HOLDS_SLOT.has(status) && !current) return 'ignored'; // something we never blocked and that does not hold a slot
  return holdSlot(ctx, jusgoId, areaId, start, end, b?.channel);
}

/**
 * The venue cancelled a PlaynX booking on JusGo: it is cancelled here as a venue cancellation (cancelBooking, by the venue's owner), so the
 * customer gets back all they paid online to where they paid it (wallet part to the wallet), is told in the app and by email, the slot opens
 * on PlaynX too, and the booking feed sends it to JusGo as cancelled. The booking is found by the id our feed gave JusGo (external_reference),
 * else by being the only PlaynX booking at that time on that court.
 */
async function cancelOurs(ctx: Ctx, b: any): Promise<ApplyResult> {
  let row = await findOwn(ctx, b);
  if (!row && b?.start && b?.end) {
    const areaId = await resolveArea(ctx.db, b.external_playing_area_id, b.playing_area_id);
    if (isUuid(areaId)) {
      const found = (await ctx.db.query(`SELECT b.id, b.status, v.owner_id FROM bookings b JOIN venues v ON v.id=b.venue_id
          WHERE b.area_id=$1 AND b.during = tstzrange($2::timestamptz,$3::timestamptz,'[)') AND b.status IN ('pending','confirmed') AND b.block_kind IS NULL`, [areaId, b.start, b.end])).rows;
      if (found.length === 1) row = found[0];
    }
  }
  if (!row || !['pending', 'confirmed'].includes(row.status)) return 'ignored'; // not ours, or already cancelled
  const owner = (await ctx.db.query('SELECT id, email, full_name FROM users WHERE id=$1', [row.owner_id])).rows[0];
  if (!owner) return 'ignored';
  let done: Awaited<ReturnType<typeof cancelBooking>>;
  try {
    done = await cancelBooking(ctx, { id: owner.id, email: owner.email, role: 'owner', adminRole: null, fullName: owner.full_name }, row.id, 'Cancelled by the venue');
  } catch (e) {
    if (e instanceof HttpError) { console.warn(`[jusgo] PlaynX booking ${row.id} cancelled on JusGo could not be cancelled here: ${e.message}`); return 'conflict'; }
    throw e;
  }
  // the owner did it on JusGo, so PlaynX tells them what happened here (the customer is told by cancelBooking when they booked online)
  const d = (await ctx.db.query(`SELECT b.reference, b.venue_name, b.area_name, COALESCE(b.walkin_name, b.customer_name, u.full_name) AS who,
      to_char(lower(b.during) AT TIME ZONE v.timezone, 'Dy DD Mon YYYY, HH12:MI AM') AS at
      FROM bookings b JOIN venues v ON v.id=b.venue_id LEFT JOIN users u ON u.id=b.customer_id WHERE b.id=$1`, [row.id])).rows[0];
  const refund = Number(done?.refundAmount ?? 0);
  await ctx.notifier.notify(owner.id, {
    title: 'Booking cancelled on JusGo', type: 'booking_cancelled', email: true, data: { bookingId: row.id },
    body: `Booking ${d.reference}${d.who ? ` (${d.who})` : ''} at ${d.venue_name}${d.area_name ? `, ${d.area_name}` : ''} on ${d.at} was cancelled on JusGo, so it is cancelled on PlaynX too and the slot is open again.`
      + (refund > 0 ? ` The customer gets a full refund of ₹${refund.toLocaleString('en-IN')}.` : ''),
  });
  return 'freed';
}

/** The venue removed a PlaynX booking on JusGo (it cancelled it there first): it goes from the owner's lists here too. */
async function deleteOurs(ctx: Ctx, b: any): Promise<ApplyResult> {
  await removeBlock(ctx, String(b.id));
  await cancelOurs(ctx, b); // in case the cancellation itself never came
  const own = await findOwn(ctx, b);
  if (!own || own.deleted_at || own.status !== 'cancelled') return 'ignored';
  await ctx.db.query(`UPDATE bookings SET deleted_at=now(), delete_reason='Deleted on JusGo', prev_status=status WHERE id=$1`, [own.id]);
  return 'updated';
}

/**
 * The venue took a cancellation of a PlaynX booking back on JusGo. A booking without money on PlaynX is simply on again; one the customer was
 * refunded for cannot be (PlaynX does not charge again), so its slot stays closed for it and the owner is told.
 */
async function uncancelOurs(ctx: Ctx, b: any): Promise<ApplyResult> {
  const own = await findOwn(ctx, b);
  if (!own || own.status !== 'cancelled' || own.deleted_at || new Date(own.s) <= ctx.now()) return 'ignored';
  if (own.source === 'offline' || Number(own.total) === 0) {
    try { await ctx.db.query(`UPDATE bookings SET status='confirmed', cancelled_at=NULL, cancel_reason=NULL, cancelled_by=NULL, refund_amount=0, refund_mode=NULL WHERE id=$1`, [own.id]); }
    catch (e: any) { if (e?.code === '23P01') return 'conflict'; throw e; }
    await ctx.db.query(`UPDATE jusgo_sent_bookings SET state='confirmed', jusgo_booking_id=$2, updated_at=now() WHERE booking_id=$1`, [own.id, String(b.id)]); // JusGo already has it
    ctx.realtime.toVenue(own.venue_id, 'slots:changed', { areaId: own.area_id });
    return 'updated';
  }
  const out = await holdSlot(ctx, String(b.id), own.area_id, b.start ?? new Date(own.s).toISOString(), b.end ?? new Date(own.e).toISOString(), undefined);
  await ctx.notifier.notify(own.owner_id, { title: 'Cancellation undone on JusGo', type: 'booking_cancelled', email: true, data: { bookingId: own.id },
    body: `You took back the cancellation of booking ${own.reference} on JusGo. ${out === 'conflict' ? 'The slot is already booked again on PlaynX.' : 'The slot is closed on PlaynX.'} The customer was already refunded, so ask them to book again or pay at the venue.` });
  return out;
}

/** A webhook body (snake_case) in the GET /v1/changes shape, as JusGo's own docs do it. */
export function changeFromWebhook(event: any): JusgoChange {
  const d = event?.data ?? {};
  const ids = d.booking ?? d;
  return {
    eventId: String(event?.id ?? ''), type: String(event?.type ?? ''), entityType: event?.entity_type ?? null, entityId: event?.entity_id ?? null,
    venueId: ids.venue_id ?? null, playingAreaId: ids.playing_area_id ?? null, externalVenueId: ids.external_venue_id ?? null,
    externalPlayingAreaId: ids.external_playing_area_id ?? null, createdAt: event?.created_at ?? null,
    changedFields: d.changed_fields ?? null, previousValues: d.previous_values ?? {}, newValues: d.new_values ?? {}, booking: d.booking ?? null,
  };
}

/** Keep what JusGo sent for 7 days (jusgo_change_log), so a change that does not show on PlaynX can be checked. Never fails the change. */
export async function logJusgoChange(ctx: Ctx, source: 'webhook' | 'poll', type: string, body: unknown) {
  try {
    await ctx.db.query('INSERT INTO jusgo_change_log (source, type, body) VALUES ($1,$2,$3)', [source, type || null, JSON.stringify(body ?? null)]);
    if (Math.random() < 0.02) await ctx.db.query(`DELETE FROM jusgo_change_log WHERE received_at < now() - interval '7 days'`);
  } catch (e) { console.error('[jusgo] could not log a change', e); }
}

/** What the owner's JusGo sync page shows: is the JusGo -> PlaynX side running, and when did it last work. */
export const jusgoInboundStatus = { lastPollAt: null as string | null, lastChanges: 0, lastReconcileAt: null as string | null, lastError: null as string | null, lastErrorAt: null as string | null,
  /** what JusGo shares with this key at the last minute check, and how much of it is a PlaynX venue or playing area: counts only */
  shared: null as null | { venues: number; venuesPaired: number; courts: number; courtsPaired: number; courtsWithUnknownId: number; courtsPriced: number },
  lastChange: null as null | { at: string; type: string; result: string } };
const failed = (e: any) => { failures++; jusgoInboundStatus.lastError = `${e?.code ?? ''} ${e?.message ?? e}`.trim(); jusgoInboundStatus.lastErrorAt = new Date().toISOString(); };

/** Read every change JusGo has for us and apply it. Returns how many changes came. Safe to call often: one run at a time. */
let running = false; let failures = 0; let caughtUp = false; let savedAt = 0;
/** How long to wait after the calls keep failing (R10): 4 s, 8 s, 16 s ... at most 5 minutes; 0 when all is well. */
export const jusgoWaitMs = () => (failures ? Math.min(300_000, 2000 * 2 ** Math.min(failures, 8)) : 0);
/** Once after a start: read again what came since the last time changes were read, in case some were handed over and not saved. Repeats are skipped. */
async function catchUp(ctx: Ctx) {
  const last = await jusgoState.get(ctx, 'changes_read_at');
  if (!last) return;
  const since = new Date(Math.max(new Date(last).getTime() - 10 * 60_000, ctx.now().getTime() - 7 * 86400_000)).toISOString();
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    const res: Awaited<ReturnType<NonNullable<Ctx['jusgo']>['changes']>> = await ctx.jusgo!.changes(200, after ? { after } : { since });
    for (const c of res.changes ?? []) await takeJusgoChange(ctx, c);
    if (!res.hasMore || !res.nextAfter || res.nextAfter === after) break;
    after = res.nextAfter;
  }
}
export async function pollJusgoChanges(ctx: Ctx): Promise<number> {
  if (running || !ctx.jusgo?.configured) return 0;
  running = true;
  let n = 0;
  try {
    if (!caughtUp) { try { await catchUp(ctx); caughtUp = true; } catch (e: any) { console.warn('[jusgo] reading missed changes failed:', e?.code ?? '', e?.message); caughtUp = e?.status >= 400 && e?.status < 429; } } // refused: not asked again
    for (let page = 0; page < 20; page++) { // at most 4000 changes a run
      const res = await ctx.jusgo.changes(200);
      for (const c of res.changes ?? []) {
        await logJusgoChange(ctx, 'poll', String(c?.type ?? ''), c);
        await takeJusgoChange(ctx, c); // saved and answered for; one that fails is kept and tried again
        n++;
      }
      if (!res.hasMore) break;
    }
    jusgoInboundStatus.lastPollAt = new Date().toISOString(); jusgoInboundStatus.lastChanges = n; failures = 0;
    if (Date.now() - savedAt > 60_000) { savedAt = Date.now(); await jusgoState.set(ctx, 'changes_read_at', ctx.now().toISOString()); }
  } catch (e) { failed(e); throw e; } finally { running = false; }
  return n;
}

/*
 * The safety net: changes are handed over once, so one that went missing (read by another server with the same key, or made before this
 * was set up) would never arrive. So every minute the busy times of each paired court are read from JusGo's availability, and PlaynX keeps
 * one block for each busy time it does not already cover (a booking or block of its own, or a block from a change). Those blocks go when
 * the time is no longer busy on JusGo.
 */
const AVAIL = 'avail:';
async function reconcileCourt(ctx: Ctx, areaId: string, courtId: string, from: string, to: string): Promise<number> {
  let added = 0;
  const { busy } = await ctx.jusgo!.availability(courtId, from, to);
  const want = new Map((busy ?? []).map((b) => [`${AVAIL}${courtId}:${new Date(b.start).toISOString()}:${new Date(b.end).toISOString()}`, b]));
  // what this safety net blocked before on this court and JusGo no longer shows: free it
  const mine = (await ctx.db.query(`SELECT j.jusgo_booking_id AS id FROM jusgo_slot_blocks j JOIN bookings b ON b.id=j.booking_id
      WHERE j.jusgo_booking_id LIKE $1 AND b.area_id=$2 AND upper(b.during) > $3::timestamptz`, [`${AVAIL}${courtId}:%`, areaId, from])).rows.map((r: any) => r.id as string);
  for (const id of mine) if (!want.has(id)) await removeBlock(ctx, id);
  for (const [id, b] of want) {
    if (mine.includes(id)) continue;
    // already closed on PlaynX (its own booking, a block, or a block from a change): nothing to add
    const taken = (await ctx.db.query(`SELECT 1 FROM bookings WHERE area_id=$1 AND status IN ('pending','confirmed','completed','blocked')
        AND during && tstzrange($2::timestamptz,$3::timestamptz,'[)') LIMIT 1`, [areaId, b.start, b.end])).rows[0];
    if (taken) continue;
    if ((await holdSlot(ctx, id, areaId, b.start, b.end, undefined)) === 'blocked') added++;
  }
  return added;
}

/** Before slots are shown (R26): this court's busy times from JusGo, at most every 15 s a court, and never holding the page up for over 3 s. */
const freshAt = new Map<string, number>();
export async function refreshCourtBusy(ctx: Ctx, areaId: string, now = false): Promise<void> {
  if (!ctx.jusgo?.configured || (!now && Date.now() - (freshAt.get(areaId) ?? 0) < 15_000)) return;
  const court = (await ctx.db.query('SELECT jusgo_court_id FROM jusgo_area_links WHERE area_id=$1', [areaId])).rows[0]?.jusgo_court_id;
  if (!court) return;
  freshAt.set(areaId, Date.now());
  const t = ctx.now().getTime();
  let timer: NodeJS.Timeout | undefined;
  const work = reconcileCourt(ctx, areaId, court, new Date(t - 3600_000).toISOString(), new Date(t + 30 * 86400_000).toISOString()).catch(() => {}); // the minute check tells of trouble
  await Promise.race([work, new Promise((r) => { timer = setTimeout(r, 3000); })]);
  clearTimeout(timer);
}

async function countShared(ctx: Ctx, venues: any[]) {
  const courts = venues.flatMap((v) => v.playingAreas ?? []);
  const ids = async (table: 'venues' | 'playing_areas', list: unknown[]) => new Set((await ctx.db.query(`SELECT id::text AS id FROM ${table} WHERE id::text = ANY($1)`, [list.filter(isUuid)])).rows.map((r: any) => r.id as string));
  const ours = await ids('venues', venues.map((v) => v.externalId));
  // paired by PlaynX by the venue's name (jusgo_venue_links) counts as paired too
  const byName = new Set((await ctx.db.query('SELECT jusgo_venue_id FROM jusgo_venue_links WHERE jusgo_venue_id = ANY($1)', [venues.map((v) => String(v.id))])).rows.map((r: any) => r.jusgo_venue_id as string));
  const resolved = await Promise.all(courts.map((c) => resolveArea(ctx.db, c.externalId, c.id)));
  const areas = await ids('playing_areas', resolved);
  return { venues: venues.length, venuesPaired: venues.filter((v) => ours.has(v.externalId) || byName.has(String(v.id))).length, courts: courts.length, courtsPaired: resolved.filter((id) => id && areas.has(id)).length,
    courtsWithUnknownId: courts.filter((c, i) => c.externalId && !(resolved[i] && areas.has(resolved[i]!))).length, courtsPriced: courts.filter((c) => Number(c.pricing?.pricePerHour) > 0).length };
}

let reconciling = false;
export async function reconcileJusgoAvailability(ctx: Ctx, days = 30): Promise<number> {
  if (reconciling || !ctx.jusgo?.configured) return 0;
  reconciling = true;
  let added = 0;
  try {
    const now = ctx.now(); const from = new Date(now.getTime() - 3600_000).toISOString(); const to = new Date(now.getTime() + days * 86400_000).toISOString();
    try { await extendJusgoWeeklyBlocks(ctx); } catch (e) { console.error('[jusgo] weekly blocks not extended', e); }
    const { venues } = await ctx.jusgo.venues();
    try { await applyJusgoCatalog(ctx, venues ?? []); } catch (e) { console.error('[jusgo] details update failed', e); } // details first, so a court switched on/off is right
    jusgoInboundStatus.shared = await countShared(ctx, venues ?? []);
    try { await pushJusgoCatalog(ctx); } catch (e) { console.error('[jusgo] catalog not sent', e); }
    for (const v of venues ?? []) for (const court of v.playingAreas ?? []) {
      const areaId = await resolveArea(ctx.db, court.externalId, court.id);
      if (!isUuid(areaId)) continue; // not paired with a PlaynX playing area
      added += await reconcileCourt(ctx, areaId, court.id, from, to);
    }
    jusgoInboundStatus.lastReconcileAt = new Date().toISOString();
  } catch (e) { failed(e); throw e; } finally { reconciling = false; }
  return added;
}

/*
 * Blocked times set in JusGo (playing_area.updated with "blocks" and/or "weekly_blocks"). Each change carries the whole list: it replaces what
 * came before. A one-date block becomes one PlaynX block. A weekly block becomes one PlaynX block on every matching day from today for a
 * year (WEEKLY_DAYS: the furthest any court takes bookings), as JusGo shows it, made again every day from the kept list
 * (extendJusgoWeeklyBlocks), so a block with no end date never runs out. A block ending at midnight ends at the end of its day. A block gone
 * from the list opens its time again; a block already over is left as it was.
 */
const WEEKLY_DAYS = 365;
export async function replaceCourtBlocks(ctx: Ctx, areaId: string, courtKey: string, nv: Record<string, any>) {
  const tz = (await ctx.db.query('SELECT v.timezone FROM playing_areas a JOIN venues v ON v.id=a.venue_id WHERE a.id=$1', [areaId])).rows[0]?.timezone ?? 'Asia/Kolkata';
  const today = ctx.now().toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD in the venue's time
  const want = new Map<string, { start: string; end: string; reason: string }>();
  const replaceOnce = Array.isArray(nv.blocks); const replaceWeekly = Array.isArray(nv.weekly_blocks);
  if (replaceOnce) for (const b of nv.blocks) if (b?.start && b?.end) want.set(`blk:${courtKey}:${b.id ?? `${b.start}`}`, { start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString(), reason: b.reason });
  if (replaceWeekly) for (const w of nv.weekly_blocks) {
    const days: number[] = Array.isArray(w?.days_of_week) ? w.days_of_week.map(Number).filter((d: number) => d >= 0 && d <= 6) : [];
    const s = String(w?.start_time ?? '').slice(0, 5); const e = String(w?.end_time ?? '').slice(0, 5);
    if (!days.length || !/^\d{2}:\d{2}$/.test(s) || !/^\d{2}:\d{2}$/.test(e)) continue;
    // every matching day in the year ahead, in the venue's time (an end at or before the start, such as 00:00, is on the next day)
    const dates = (await ctx.db.query(
      `SELECT d::date::text AS date, ((d::date + $2::time) AT TIME ZONE $4) AS s, ((d::date + $3::time + CASE WHEN $3::time <= $2::time THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE $4) AS e
         FROM generate_series($1::date, $1::date + $5::int, interval '1 day') d
        WHERE extract(dow FROM d)::int = ANY($6::int[]) AND ($7::date IS NULL OR d::date >= $7::date) AND ($8::date IS NULL OR d::date <= $8::date)`,
      [today, s, e, tz, WEEKLY_DAYS, days, w.valid_from || null, w.valid_until || null])).rows;
    for (const r of dates) if (new Date(r.e) > ctx.now())
      want.set(`wblk:${courtKey}:${w.id ?? `${days.join('')}${s}`}:${r.date}`, { start: new Date(r.s).toISOString(), end: new Date(r.e).toISOString(), reason: w.reason });
  }
  if (replaceWeekly) { // kept, so the blocks can be made again further ahead every day (extendJusgoWeeklyBlocks)
    if (nv.weekly_blocks.length) await ctx.db.query(`INSERT INTO jusgo_weekly_blocks (area_id, court_key, weekly_blocks, extended_on) VALUES ($1,$2,$3,$4::date)
        ON CONFLICT (area_id) DO UPDATE SET court_key=EXCLUDED.court_key, weekly_blocks=EXCLUDED.weekly_blocks, extended_on=EXCLUDED.extended_on, updated_at=now()`,
      [areaId, courtKey, JSON.stringify(nv.weekly_blocks), today]);
    else await ctx.db.query('DELETE FROM jusgo_weekly_blocks WHERE area_id=$1', [areaId]);
  }
  const prefixes = [...(replaceOnce ? [`blk:${courtKey}:%`] : []), ...(replaceWeekly ? [`wblk:${courtKey}:%`] : [])];
  // only blocks still to come: one already over stays as it was
  const have = new Map<string, string>((await ctx.db.query(`SELECT j.jusgo_booking_id AS id, lower(b.during) AS s, upper(b.during) AS e FROM jusgo_slot_blocks j JOIN bookings b ON b.id=j.booking_id
      WHERE j.jusgo_booking_id LIKE ANY($1) AND upper(b.during) > $2`, [prefixes, ctx.now()])).rows.map((r: any) => [r.id, `${new Date(r.s).toISOString()}|${new Date(r.e).toISOString()}`]));
  for (const id of have.keys()) if (!want.has(id)) await removeBlock(ctx, id);
  for (const [id, b] of want) {
    if (have.get(id) === `${b.start}|${b.end}`) continue; // already there as it should be
    const r = await holdSlot(ctx, id, areaId, b.start, b.end, undefined);
    if (r === 'blocked') await ctx.db.query(`UPDATE bookings SET notes=$2 FROM jusgo_slot_blocks j WHERE j.jusgo_booking_id=$1 AND bookings.id=j.booking_id`,
      [id, b.reason ? `Blocked in JusGo: ${String(b.reason).slice(0, 150)}` : 'Blocked in JusGo']);
  }
}

/**
 * Once a day for each court, the weekly blocks JusGo last sent are made again from today, so they keep reaching a year ahead (JusGo sends
 * the list only when it changes, and its busy times do not show blocks). Returns how many courts were extended.
 */
export async function extendJusgoWeeklyBlocks(ctx: Ctx): Promise<number> {
  const rows = (await ctx.db.query(`SELECT w.area_id, w.court_key, w.weekly_blocks FROM jusgo_weekly_blocks w
      JOIN playing_areas a ON a.id=w.area_id JOIN venues v ON v.id=a.venue_id
      WHERE w.extended_on < ($1::timestamptz AT TIME ZONE COALESCE(v.timezone, 'Asia/Kolkata'))::date`, [ctx.now()])).rows;
  for (const r of rows) await replaceCourtBlocks(ctx, r.area_id, r.court_key, { weekly_blocks: r.weekly_blocks });
  return rows.length;
}
