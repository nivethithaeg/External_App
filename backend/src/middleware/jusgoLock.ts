import type { NextFunction, Request, Response } from 'express';
import type { Ctx } from '../types.js';
import type { Queryable } from '../db.js';
import { HttpError } from '../errors.js';
import { authenticate } from './auth.js';

/*
 * JusGo's rule (Partner API R4 and R5, "Changes are made only in JusGo"): venue details, photos, playing areas (courts), slots, opening hours,
 * prices and blocked times are changed only in JusGo by the venue owner, never from a partner app, and switching a venue or court off or on too.
 * So once an owner links PlaynX with JusGo (makes a JusGo sync key), PlaynX refuses those changes on every venue JusGo has (one PlaynX approved:
 * status ready or approved, the venues the feed gives JusGo), from the owner and their staff, with code "managed_in_jusgo". The website shows the
 * "Managed in JusGo" pop-up instead. What JusGo sends lands here by itself (lib/jusgoDetails.ts, lib/jusgoBookings.ts).
 * Not locked: a new venue and its setup until PlaynX approves it, documents, the approval steps, and PlaynX's own bookings.
 */

export const MANAGED_IN_JUSGO = 'managed_in_jusgo';
export const IN_JUSGO = `('ready','approved')`; // venue statuses JusGo reads from the PlaynX feed

type Find = (q: Queryable, m: RegExpMatchArray, body: any) => Promise<string[]>; // the venue ids a request changes
const rows = async (q: Queryable, sql: string, args: unknown[]) => (await q.query(sql, args)).rows.map((r: any) => r.venue_id as string);
const venue: Find = async (_q, m) => [m[1]];
const area: Find = (q, m) => rows(q, 'SELECT venue_id FROM playing_areas WHERE id::text=$1', [m[1]]);
const block: Find = (q, m) => rows(q, 'SELECT venue_id FROM bookings WHERE id::text=$1', [m[1]]);
const weekly: Find = (q, m) => rows(q, 'SELECT a.venue_id FROM weekly_blocks w JOIN playing_areas a ON a.id=w.playing_area_id WHERE w.id::text=$1', [m[1]]);
const media: Find = (q, m) => rows(q, 'SELECT venue_id FROM venue_images WHERE id::text=$1', [m[1]]);
const areasIn = (key: 'areaIds' | 'areaId'): Find => (q, _m, b) => {
  const ids = (Array.isArray(b?.[key]) ? b[key] : [b?.[key]]).filter((x: unknown) => typeof x === 'string');
  return rows(q, 'SELECT DISTINCT venue_id FROM playing_areas WHERE id::text = ANY($1)', [ids]);
};

const OWNER_LOCKED: [string, RegExp, Find][] = [
  ['PUT', /^\/venues\/([^/]+)(\/(sports|facilities|discount))?$/, venue],
  ['POST', /^\/venues\/([^/]+)\/(areas|price-adjustments|media|publish|unpublish)$/, venue],
  ['DELETE', /^\/venues\/([^/]+)\/price-adjustments\/[^/]+$/, venue],
  ['PUT', /^\/areas\/([^/]+)(\/(availability|schedule|pricing|default-price|date-prices))?$/, area],
  ['DELETE', /^\/areas\/([^/]+)(\/date-prices\/[^/]+)?$/, area],
  ['POST', /^\/areas\/([^/]+)\/(deletion|cancel-deletion|blocks)$/, area],
  ['POST', /^\/blocks\/bulk$/, areasIn('areaIds')],
  ['DELETE', /^\/blocks\/([^/]+)$/, block],
  ['DELETE', /^\/weekly-blocks\/([^/]+)$/, weekly],
  ['DELETE', /^\/media\/([^/]+)$/, media],
  ['PUT', /^\/media\/([^/]+)\/cover$/, media],
];
const STAFF_LOCKED: [string, RegExp, Find][] = [
  ['POST', /^\/blocks$/, areasIn('areaId')],
  ['DELETE', /^\/blocks\/([^/]+)$/, block],
];

/** The venues of this owner that are managed in JusGo (none until the owner makes a JusGo sync key). */
export async function jusgoManagedVenues(q: Queryable, ownerId: string): Promise<string[]> {
  if (!(await q.query('SELECT 1 FROM owner_sync_keys WHERE owner_id=$1', [ownerId])).rows[0]) return [];
  return rows(q, `SELECT id AS venue_id FROM venues WHERE owner_id=$1 AND status IN ${IN_JUSGO}`, [ownerId]);
}

export async function ownerOf(q: Queryable, u: { id: string; role: string }): Promise<string | null> {
  if (u.role === 'owner') return u.id;
  if (u.role === 'staff') return (await q.query('SELECT owner_id FROM owner_staff WHERE staff_id=$1', [u.id])).rows[0]?.owner_id ?? null;
  return null;
}

export function jusgoLock(ctx: Ctx, side: 'owner' | 'staff') {
  const rules = side === 'owner' ? OWNER_LOCKED : STAFF_LOCKED;
  const auth = authenticate(ctx);
  return async (req: Request, res: Response, next: NextFunction) => {
    let hit: [RegExpMatchArray, Find] | null = null;
    for (const [m, re, find] of rules) { const x = m === req.method ? req.path.match(re) : null; if (x) { hit = [x, find]; break; } }
    if (!hit) return next();
    // the route's own authentication runs again later; here it only tells whose venue this is
    await auth(req, res, async () => {
      try {
        const ownerId = await ownerOf(ctx.db, req.user!);
        const managed = ownerId ? await jusgoManagedVenues(ctx.db, ownerId) : [];
        if (managed.length && (await hit![1](ctx.db, hit![0], req.body)).some((v) => managed.includes(v))) {
          return next(new HttpError(409, 'Only changes made in JusGo are accepted. You cannot make this change from your app.', MANAGED_IN_JUSGO));
        }
        next();
      } catch (e) { next(e); }
    });
  };
}

/** GET /api/owner/jusgo-managed and /api/staff/jusgo-managed: which venues the website shows read only, with the JusGo badge. */
export function jusgoManagedRoute(ctx: Ctx) {
  const auth = authenticate(ctx);
  return [auth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ownerId = await ownerOf(ctx.db, req.user!);
      const venueIds = ownerId ? await jusgoManagedVenues(ctx.db, ownerId) : [];
      res.json({ linked: !!ownerId && !!(await ctx.db.query('SELECT 1 FROM owner_sync_keys WHERE owner_id=$1', [ownerId])).rows[0], venueIds });
    } catch (e) { next(e); }
  }] as const;
}
