import crypto from 'node:crypto';
import type { Ctx } from '../types.js';
import type { JusgoChange } from './jusgo.js';
import { applyJusgoCatalog, applyJusgoDetailChange, resolveArea } from './jusgoDetails.js';
import { advanceDaysOf } from './slots.js';

/*
 * JusGo -> PlaynX: a booking made anywhere else on JusGo (walk-in, phone, another app) closes the same slot on PlaynX, so it is never sold twice.
 * Each JusGo booking that holds a slot (HELD or CONFIRMED) becomes a PlaynX block on the paired playing area; when it is cancelled, expires or
 * is deleted, the block goes. Changes arrive from GET /v1/changes (polled every few seconds) or the webhook, in the same shape.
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
  if (b?.is_yours) return 'ignored'; // a PlaynX booking JusGo took from our feed: it is already on PlaynX
  if (c.type === 'booking.deleted') return removeBlock(ctx, jusgoId);
  const status = String(b?.status ?? nv.status ?? '').toUpperCase();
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

/** A webhook body (snake_case) in the GET /v1/changes shape, as JusGo's own docs do it. */
export function changeFromWebhook(event: any): JusgoChange {
  const d = event?.data ?? {};
  const ids = d.booking ?? d;
  return {
    eventId: String(event?.id ?? ''), type: String(event?.type ?? ''), entityType: event?.entity_type ?? null, entityId: event?.entity_id ?? null,
    venueId: ids.venue_id ?? null, playingAreaId: ids.playing_area_id ?? null, externalVenueId: ids.external_venue_id ?? null,
    externalPlayingAreaId: ids.external_playing_area_id ?? null, createdAt: event?.created_at ?? null,
    changedFields: d.changed_fields ?? [], previousValues: d.previous_values ?? {}, newValues: d.new_values ?? {}, booking: d.booking ?? null,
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
export const jusgoInboundStatus = { lastPollAt: null as string | null, lastChanges: 0, lastReconcileAt: null as string | null, lastError: null as string | null, lastErrorAt: null as string | null };
const failed = (e: any) => { jusgoInboundStatus.lastError = `${e?.code ?? ''} ${e?.message ?? e}`.trim(); jusgoInboundStatus.lastErrorAt = new Date().toISOString(); };

/** Read every change JusGo has for us and apply it. Returns how many changes came. Safe to call often: one run at a time. */
let running = false;
export async function pollJusgoChanges(ctx: Ctx): Promise<number> {
  if (running || !ctx.jusgo?.configured) return 0;
  running = true;
  let n = 0;
  try {
    for (let page = 0; page < 20; page++) { // at most 4000 changes a run
      const res = await ctx.jusgo.changes(200);
      for (const c of res.changes ?? []) {
        await logJusgoChange(ctx, 'poll', String(c?.type ?? ''), c);
        try { await applyJusgoChange(ctx, c); } catch (e) { console.error('[jusgo] change failed', c?.eventId, e); }
        n++;
      }
      if (!res.hasMore) break;
    }
    jusgoInboundStatus.lastPollAt = new Date().toISOString(); jusgoInboundStatus.lastChanges = n;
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
    for (const v of venues ?? []) for (const court of v.playingAreas ?? []) {
      const areaId = await resolveArea(ctx.db, court.externalId, court.id);
      if (!isUuid(areaId)) continue; // not paired with a PlaynX playing area
      const { busy } = await ctx.jusgo.availability(court.id, from, to);
      const want = new Map((busy ?? []).map((b) => [`${AVAIL}${court.id}:${new Date(b.start).toISOString()}:${new Date(b.end).toISOString()}`, b]));
      // what this safety net blocked before on this court and JusGo no longer shows: free it
      const mine = (await ctx.db.query(`SELECT j.jusgo_booking_id AS id FROM jusgo_slot_blocks j JOIN bookings b ON b.id=j.booking_id
          WHERE j.jusgo_booking_id LIKE $1 AND b.area_id=$2 AND upper(b.during) > $3::timestamptz`, [`${AVAIL}${court.id}:%`, areaId, from])).rows.map((r: any) => r.id as string);
      for (const id of mine) if (!want.has(id)) await removeBlock(ctx, id);
      for (const [id, b] of want) {
        if (mine.includes(id)) continue;
        // already closed on PlaynX (its own booking, a block, or a block from a change): nothing to add
        const taken = (await ctx.db.query(`SELECT 1 FROM bookings WHERE area_id=$1 AND status IN ('pending','confirmed','completed','blocked')
            AND during && tstzrange($2::timestamptz,$3::timestamptz,'[)') LIMIT 1`, [areaId, b.start, b.end])).rows[0];
        if (taken) continue;
        if ((await holdSlot(ctx, id, areaId, b.start, b.end, undefined)) === 'blocked') added++;
      }
    }
    jusgoInboundStatus.lastReconcileAt = new Date().toISOString();
  } catch (e) { failed(e); throw e; } finally { reconciling = false; }
  return added;
}

/*
 * Blocked times set in JusGo (playing_area.updated with "blocks" and/or "weekly_blocks"). Each change carries the whole list: it replaces what
 * came before. A one-date block becomes one PlaynX block; a weekly block becomes one PlaynX block per matching day from today up to the
 * furthest day a customer can book on that court (its advance booking days), made again every day from the kept list
 * (extendJusgoWeeklyBlocks), so a block with no end date never runs out. A block gone from the list opens its time again; a block already over is left as it was.
 */
export async function replaceCourtBlocks(ctx: Ctx, areaId: string, courtKey: string, nv: Record<string, any>) {
  const at = (await ctx.db.query('SELECT v.timezone, a.advance_booking_days FROM playing_areas a JOIN venues v ON v.id=a.venue_id WHERE a.id=$1', [areaId])).rows[0];
  const tz = at?.timezone ?? 'Asia/Kolkata'; const aheadDays = advanceDaysOf({ advance_booking_days: at?.advance_booking_days ?? null });
  const want = new Map<string, { start: string; end: string; reason: string }>();
  const replaceOnce = Array.isArray(nv.blocks); const replaceWeekly = Array.isArray(nv.weekly_blocks);
  if (replaceOnce) for (const b of nv.blocks) if (b?.start && b?.end) want.set(`blk:${courtKey}:${b.id ?? `${b.start}`}`, { start: b.start, end: b.end, reason: b.reason });
  if (replaceWeekly) {
    const today = new Date(ctx.now().getTime());
    const ahead = aheadDays + 1; // + today
    for (const w of nv.weekly_blocks) {
      const days: number[] = Array.isArray(w?.days_of_week) ? w.days_of_week.map(Number) : [];
      const s = String(w?.start_time ?? '').slice(0, 5); const e = String(w?.end_time ?? '').slice(0, 5);
      if (!days.length || !/^\d{2}:\d{2}$/.test(s) || !/^\d{2}:\d{2}$/.test(e)) continue;
      for (let i = 0; i < ahead; i++) {
        const date = new Date(today.getTime() + i * 86400_000).toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD in the venue's time
        const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
        if (!days.includes(dow) || (w.valid_from && date < w.valid_from) || (w.valid_until && date > w.valid_until)) continue;
        const r = (await ctx.db.query(`SELECT (($1::date + $2::time) AT TIME ZONE $4) AS s, (($1::date + $3::time) AT TIME ZONE $4) AS e`, [date, s, e, tz])).rows[0];
        if (new Date(r.e) <= ctx.now()) continue;
        want.set(`wblk:${courtKey}:${w.id ?? `${days.join('')}${s}`}:${date}`, { start: new Date(r.s).toISOString(), end: new Date(r.e).toISOString(), reason: w.reason });
      }
    }
  }
  if (replaceWeekly) { // kept, so the blocks can be made again further ahead every day (extendJusgoWeeklyBlocks)
    if (nv.weekly_blocks.length) await ctx.db.query(`INSERT INTO jusgo_weekly_blocks (area_id, court_key, weekly_blocks, extended_on, ahead_days) VALUES ($1,$2,$3,$4::date,$5)
        ON CONFLICT (area_id) DO UPDATE SET court_key=EXCLUDED.court_key, weekly_blocks=EXCLUDED.weekly_blocks, extended_on=EXCLUDED.extended_on, ahead_days=EXCLUDED.ahead_days, updated_at=now()`,
      [areaId, courtKey, JSON.stringify(nv.weekly_blocks), ctx.now().toLocaleDateString('en-CA', { timeZone: tz }), aheadDays]);
    else await ctx.db.query('DELETE FROM jusgo_weekly_blocks WHERE area_id=$1', [areaId]);
  }
  const prefixes = [...(replaceOnce ? [`blk:${courtKey}:%`] : []), ...(replaceWeekly ? [`wblk:${courtKey}:%`] : [])];
  // only blocks still to come: one already over stays as it was
  const have = (await ctx.db.query(`SELECT j.jusgo_booking_id AS id FROM jusgo_slot_blocks j JOIN bookings b ON b.id=j.booking_id
      WHERE j.jusgo_booking_id LIKE ANY($1) AND upper(b.during) > $2`, [prefixes, ctx.now()])).rows.map((r: any) => r.id as string);
  for (const id of have) if (!want.has(id)) await removeBlock(ctx, id);
  for (const [id, b] of want) {
    const r = await holdSlot(ctx, id, areaId, b.start, b.end, undefined);
    if (r === 'blocked' && b.reason) await ctx.db.query(`UPDATE bookings SET notes=$2 FROM jusgo_slot_blocks j WHERE j.jusgo_booking_id=$1 AND bookings.id=j.booking_id`, [id, `Blocked in JusGo: ${String(b.reason).slice(0, 150)}`]);
    else if (r === 'blocked') await ctx.db.query(`UPDATE bookings SET notes='Blocked in JusGo' FROM jusgo_slot_blocks j WHERE j.jusgo_booking_id=$1 AND bookings.id=j.booking_id`, [id]);
  }
}

/**
 * Once a day for each court, and at once when the court's advance booking days change (by its owner or from JusGo), the weekly blocks JusGo
 * last sent are made again from today, so they keep reaching the furthest day a customer can book (JusGo sends the list only when it
 * changes, and its busy times do not show blocks). Returns how many courts were extended.
 */
export async function extendJusgoWeeklyBlocks(ctx: Ctx): Promise<number> {
  const rows = (await ctx.db.query(`SELECT w.area_id, w.court_key, w.weekly_blocks FROM jusgo_weekly_blocks w
      JOIN playing_areas a ON a.id=w.area_id JOIN venues v ON v.id=a.venue_id
      WHERE w.extended_on < ($1::timestamptz AT TIME ZONE COALESCE(v.timezone, 'Asia/Kolkata'))::date
         OR w.ahead_days IS DISTINCT FROM COALESCE(a.advance_booking_days, $2)`, [ctx.now(), advanceDaysOf({ advance_booking_days: null })])).rows;
  for (const r of rows) await replaceCourtBlocks(ctx, r.area_id, r.court_key, { weekly_blocks: r.weekly_blocks });
  return rows.length;
}
