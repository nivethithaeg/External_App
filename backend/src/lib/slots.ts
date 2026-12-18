import type { Queryable } from '../db.js';
import { HttpError, badRequest, notFound } from '../errors.js';
import { closeMinOf, priceFor, round2, toMin, type PriceRule } from './pricing.js';

export interface AreaContext {
  area: { id: string; venue_id: string; name: string; slot_minutes: number; min_duration_minutes: number; max_duration_minutes: number; is_active: boolean; advance_booking_days: number | null; instant_booking: boolean };
  venue: { id: string; owner_id: string; name: string; timezone: string; status: string; cancellation_hours: number; discount_percent: number };
  rules: PriceRule[];
  /** slot prices the owner set for chosen dates */
  dateSlots: { price_date: string; start_time: string; end_time: string; price_per_hour: number; from_slot_prices?: boolean }[];
  adjustments: { label: string; start_date: string; end_date: string; percent: number }[];
}

/** `forOwner` skips the "is it live" checks, so an owner can price-check an area before it is published. */
export async function loadAreaContext(q: Queryable, areaId: string, sportId: number, forOwner = false): Promise<AreaContext> {
  const a = await q.query(
    `SELECT a.*, v.owner_id, v.name AS venue_name, v.timezone, v.status AS venue_status, v.deletion_status AS venue_deletion_status, v.cancellation_hours, v.discount_percent
       FROM playing_areas a JOIN venues v ON v.id = a.venue_id WHERE a.id = $1`, [areaId]);
  if (!a.rows[0]) throw notFound('Playing area not found');
  const r = a.rows[0];
  if (r.venue_deletion_status) throw new HttpError(409, r.venue_deletion_status === 'deleted' ? 'This venue has been deleted.' : 'This venue is being removed and cannot be booked.', 'venue_deleting'); // owners and staff too
  if (r.deletion_status) throw new HttpError(409, r.deletion_status === 'deleted' ? 'This playing area has been deleted.' : 'This playing area is being removed and cannot be booked.', 'area_deleting'); // owners and staff too
  if (!forOwner && (!r.is_active || r.venue_status !== 'approved' || r.approval_status === 'pending' || r.approval_status === 'rejected')) throw new HttpError(409, 'This area is not open for booking', 'area_unavailable');
  const s = await q.query('SELECT 1 FROM playing_area_sports WHERE playing_area_id=$1 AND sport_id=$2', [areaId, sportId]);
  if (!s.rows[0]) throw badRequest('This sport is not offered on the selected area', 'sport_not_offered');
  const rules = await q.query('SELECT sport_id, day_type, day_of_week, start_time::text, end_time::text, price_per_hour, priority FROM pricing_rules WHERE area_id=$1 AND price_per_hour > 0', [areaId]); // a ₹0 price is a price not set: the slot cannot be booked
  const dateSlots = await q.query(`SELECT price_date::text AS price_date, start_time::text AS start_time, end_time::text AS end_time, price_per_hour::float8 AS price_per_hour, from_slot_prices FROM pricing_date_slots WHERE playing_area_id=$1 AND status='ACTIVE' AND price_per_hour > 0 AND price_date >= (now() - interval '2 days')::date`, [areaId]);
  const adj = await q.query(`SELECT label, start_date::text, end_date::text, percent FROM price_adjustments WHERE venue_id=$1 AND end_date >= (now() - interval '2 days')::date ORDER BY start_date`, [r.venue_id]);
  return {
    area: { id: r.id, venue_id: r.venue_id, name: r.name, slot_minutes: r.slot_minutes, min_duration_minutes: r.min_duration_minutes, max_duration_minutes: r.max_duration_minutes, is_active: r.is_active, advance_booking_days: r.advance_booking_days ?? null, instant_booking: r.instant_booking !== false },
    venue: { id: r.venue_id, owner_id: r.owner_id, name: r.venue_name, timezone: r.timezone, status: r.venue_status, cancellation_hours: r.cancellation_hours, discount_percent: Number(r.discount_percent ?? 0) },
    rules: rules.rows, dateSlots: dateSlots.rows, adjustments: adj.rows,
  };
}

/** A booking is whole slots and at least the area's shortest booking. There is no longest booking: it may run until closing time (quote checks that). */
export function assertDuration(ctx: AreaContext, durationMin: number) {
  const { slot_minutes: step, min_duration_minutes: min } = ctx.area;
  if (durationMin % step !== 0) throw badRequest(`Duration must be a multiple of ${step} minutes`, 'bad_duration');
  if (durationMin < min) throw badRequest(`Book at least ${min} minutes`, 'bad_duration');
}

/** A YYYY-MM-DD date moved by whole days. */
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Local calendar info for an instant in the venue's timezone. */
async function localInfo(q: Queryable, instantIso: string, tz: string) {
  const { rows } = await q.query(
    `SELECT (($1::timestamptz) AT TIME ZONE $2)::date::text AS d,
            to_char(($1::timestamptz) AT TIME ZONE $2, 'HH24:MI') AS t,
            extract(dow FROM ($1::timestamptz) AT TIME ZONE $2)::int AS dow`, [instantIso, tz]);
  return rows[0] as { d: string; t: string; dow: number };
}

async function openingFor(q: Queryable, areaId: string, dow: number, date?: string) {
  if (date) { // date-wise hours (a holiday, an event) are used instead of the day-wise hours on that date
    const ex = (await q.query(`SELECT closed, open_time::text AS open_time, close_time::text AS close_time FROM playing_area_hour_exceptions WHERE playing_area_id=$1 AND exception_date=$2::date`, [areaId, date])).rows[0];
    if (ex) return { open_time: ex.open_time ?? '00:00:00', close_time: ex.close_time ?? '00:00:00', is_closed: !!ex.closed } as { open_time: string; close_time: string; is_closed: boolean };
  }
  const { rows } = await q.query(
    `SELECT open_time::text AS open_time, close_time::text AS close_time, is_closed FROM playing_area_hours WHERE playing_area_id=$1 AND day_of_week=$2`, [areaId, dow]);
  return rows[0] as { open_time: string; close_time: string; is_closed: boolean } | undefined;
}

/** The special-date price change in force on a local date, if any (for example +20% for Diwali). */
export function adjustmentOn(ctx: AreaContext, date: string): { label: string; percent: number } | null {
  const a = ctx.adjustments.find((x) => x.start_date <= date && date <= x.end_date);
  return a ? { label: a.label, percent: a.percent } : null;
}
const adjusted = (price: number, adj: { percent: number } | null) => (adj ? round2((price * (100 + adj.percent)) / 100) : price);

/** The weekly rules plus the prices set for this particular date (those win; a JusGo slot price for the date wins over both). */
export function rulesOn(ctx: AreaContext, date: string): PriceRule[] {
  const own = ctx.dateSlots.filter((x) => x.price_date === date);
  return own.length ? [...ctx.rules, ...own.map((x) => ({ sport_id: null, day_type: 'all' as const, day_of_week: null, start_time: x.start_time, end_time: x.end_time, price_per_hour: x.price_per_hour, priority: x.from_slot_prices ? 3 : 1 }))] : ctx.rules;
}

export interface Quote { startsAt: Date; endsAt: Date; price: number }

/** Validates that [start, start+duration) lies on the slot grid, inside operating hours, and is priced. Does NOT check conflicts. */
export async function quote(q: Queryable, ctx: AreaContext, sportId: number, startIso: string, durationMin: number): Promise<Quote> {
  assertDuration(ctx, durationMin);
  const loc = await localInfo(q, startIso, ctx.venue.timezone);
  // The day the time belongs to: its own date, or the day before when that day runs past midnight (open until 2 AM: 1 AM is the day before's)
  const prev = { d: addDays(loc.d, -1), dow: (loc.dow + 6) % 7 };
  const today = await openingFor(q, ctx.area.id, loc.dow, loc.d);
  const t = toMin(loc.t);
  let day = { ...loc, open: today, startMin: t };
  if (!today || today.is_closed || t < toMin(today.open_time)) {
    const before = await openingFor(q, ctx.area.id, prev.dow, prev.d);
    if (before && !before.is_closed && t + 1440 < closeMinOf(before.open_time, before.close_time)) day = { ...prev, t: loc.t, open: before, startMin: t + 1440 };
  }
  const open = day.open;
  if (!open || open.is_closed) throw badRequest('Venue is closed on this day', 'closed');
  const startMin = day.startMin, openMin = toMin(open.open_time), closeMin = closeMinOf(open.open_time, open.close_time);
  if (startMin < openMin || startMin >= closeMin) throw badRequest('Selected time is outside operating hours', 'outside_hours');
  if ((startMin - openMin) % ctx.area.slot_minutes !== 0) throw badRequest('Start time is not on the slot grid', 'bad_start');
  const step = ctx.area.slot_minutes;
  // the part played on this day, and the rest on the next day when that day opens right as this one closes (open round the clock: 11 PM to 1 AM)
  const here = Math.min(durationMin, closeMin - startMin), rest = durationMin - here;
  const base = priceFor(rulesOn(ctx, day.d), day.dow, sportId, startMin, here, step);
  if (base === null) throw badRequest('No price is configured for this time', 'unpriced');
  let price = adjusted(base, adjustmentOn(ctx, day.d));
  if (rest > 0) {
    const nx = await continuation(q, ctx, day.d, day.dow, closeMin);
    if (!nx || rest > nx.closeMin - nx.openMin) throw badRequest('Selected time is outside operating hours', 'outside_hours');
    const more = priceFor(rulesOn(ctx, nx.d), nx.dow, sportId, nx.openMin, rest, step);
    if (more === null) throw badRequest('No price is configured for this time', 'unpriced');
    price = round2(price + adjusted(more, adjustmentOn(ctx, nx.d)));
  }
  const startsAt = new Date(startIso);
  return { startsAt, endsAt: new Date(startsAt.getTime() + durationMin * 60000), price };
}

/**
 * The next day's hours when they carry straight on from a day closing at `closeMin` (minutes from that day's midnight):
 * a day open until midnight and the next one opening at midnight (open round the clock), so a game can run from one into the other.
 */
async function continuation(q: Queryable, ctx: AreaContext, date: string, dow: number, closeMin: number) {
  if (closeMin < 1440) return null;
  const d = addDays(date, 1), ndow = (dow + 1) % 7;
  const next = await openingFor(q, ctx.area.id, ndow, d);
  if (!next || next.is_closed || toMin(next.open_time) !== closeMin - 1440) return null;
  return { d, dow: ndow, openMin: toMin(next.open_time), closeMin: closeMinOf(next.open_time, next.close_time) };
}
/** How far into the next day the slot list goes on, for a game that runs past midnight. */
const CONTINUE_MIN = 360;

/** How many days ahead a playing area takes bookings: its own advance booking days (set by the owner, or from JusGo), else 60. */
export const advanceDaysOf = (area: { advance_booking_days: number | null }) => area.advance_booking_days ?? 60;

/** `on`: the linked playing area (sharing the same ground) whose booking or block takes the slot, for example "Turf 1". */
export interface SlotView { startsAt: string; endsAt: string; price: number | null; available: boolean; reason?: 'past' | 'booked' | 'held' | 'blocked' | 'unpriced'; on?: string }

export async function listSlots(q: Queryable, ctx: AreaContext, sportId: number, date: string, durationMin: number, now: Date, forUserId?: string): Promise<SlotView[]> {
  // The list may also be asked for one slot at a time (the area's slot length), even when the shortest booking is longer: the
  // customer then joins neighbouring slots. The booking itself is still checked against the minimum and maximum (quote).
  if (durationMin !== ctx.area.slot_minutes) assertDuration(ctx, durationMin);
  const maxDays = advanceDaysOf(ctx.area);
  const dow = (await q.query(`SELECT extract(dow FROM $1::date)::int AS dow`, [date])).rows[0].dow as number;
  const open = await openingFor(q, ctx.area.id, dow, date);
  if (!open || open.is_closed) return [];
  const tz = ctx.venue.timezone;
  const base = (await q.query(`SELECT (($1::date + $2::time) AT TIME ZONE $3) AS at`, [date, open.open_time, tz])).rows[0].at as Date;
  const openMin = toMin(open.open_time), closeMin = closeMinOf(open.open_time, open.close_time), step = ctx.area.slot_minutes; // may run past midnight
  if (base.getTime() - now.getTime() > maxDays * 86400000) return [];

  // a day that carries straight on into the next (open round the clock) also lists the next day's first hours, marked as the next day's
  const nx = await continuation(q, ctx, date, dow, closeMin);
  const extra = nx ? Math.min(CONTINUE_MIN, nx.closeMin - nx.openMin) : 0;
  const dayStart = base, dayEnd = new Date(base.getTime() + (closeMin - openMin + extra) * 60000);
  // this area's bookings and holds, and those of the areas on the same ground (a big turf and its parts): `on` names that area
  const busy = await q.query(
    `WITH here AS (SELECT $1::uuid AS id, NULL::text AS on_name UNION ALL SELECT l.linked_id, a.name FROM area_links l JOIN playing_areas a ON a.id=l.linked_id WHERE l.area_id=$1)
     SELECT lower(during) AS s, upper(during) AS e, CASE WHEN status='pending' AND customer_id = $5 AND h.on_name IS NULL THEN 'mine' ELSE status::text END AS kind, h.on_name FROM bookings b JOIN here h ON h.id=b.area_id
       WHERE status IN ('pending','confirmed','completed','blocked') AND during && tstzrange($2::timestamptz,$3::timestamptz,'[)')
         AND (status <> 'pending' OR expires_at > $4::timestamptz)   -- an unpaid hold that has run out no longer blocks, even before the clean-up job runs
     UNION ALL
     SELECT lower(during), upper(during), CASE WHEN user_id = $5 AND h.on_name IS NULL THEN 'mine' ELSE 'held' END, h.on_name FROM slot_locks l JOIN here h ON h.id=l.area_id
       WHERE expires_at > $4::timestamptz AND during && tstzrange($2::timestamptz,$3::timestamptz,'[)')`,
    [ctx.area.id, dayStart.toISOString(), dayEnd.toISOString(), now.toISOString(), forUserId ?? null]);
  const busyRanges = busy.rows.map((b: any) => ({ s: new Date(b.s).getTime(), e: new Date(b.e).getTime(), kind: b.kind as string, on: (b.on_name as string | null) ?? undefined }))
    .sort((x, y) => Number(!!x.on) - Number(!!y.on)); // this area's own first

  const out: SlotView[] = [];
  const segments = [{ d: date, dow, from: openMin, to: closeMin, at: base.getTime() }];
  if (nx && extra >= durationMin) segments.push({ d: nx.d, dow: nx.dow, from: nx.openMin, to: nx.openMin + extra, at: base.getTime() + (closeMin - openMin) * 60000 });
  for (const g of segments) for (let m = g.from; m + durationMin <= g.to; m += step) {
    const s = new Date(g.at + (m - g.from) * 60000), e = new Date(s.getTime() + durationMin * 60000);
    const basePrice = priceFor(rulesOn(ctx, g.d), g.dow, sportId, m, durationMin, step);
    const price = basePrice === null ? null : adjusted(basePrice, adjustmentOn(ctx, g.d));
    const hit = busyRanges.find((b) => b.s < e.getTime() && b.e > s.getTime());
    let available = true; let reason: SlotView['reason'];
    if (s.getTime() <= now.getTime()) { available = false; reason = 'past'; }
    else if (price === null) { available = false; reason = 'unpriced'; }
    else if (hit && hit.kind !== 'mine') { available = false; reason = hit.kind === 'blocked' ? 'blocked' : hit.kind === 'held' || hit.kind === 'pending' ? 'held' : 'booked'; }
    out.push({ startsAt: s.toISOString(), endsAt: e.toISOString(), price, available, reason, ...(!available && hit?.on && reason !== 'past' && reason !== 'unpriced' ? { on: hit.on } : {}) });
  }
  return out;
}
