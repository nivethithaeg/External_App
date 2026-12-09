import type { NextFunction, Request, Response } from 'express';
import type { Ctx } from '../types.js';
import type { Queryable } from '../db.js';
import { HttpError } from '../errors.js';
import { authenticate } from './auth.js';

/*
 * JusGo's rule (Partner API R4 and R5, "Changes are made only in JusGo"): venue details, photos, playing areas (courts), slots, opening hours,
 * prices and blocked times are changed only in JusGo by the venue owner, never from a partner app, and switching a venue or court off or on too.
 * So once an owner links PlaynX with JusGo (makes a JusGo sync key or links their JusGo account), PlaynX refuses those changes on the venues JusGo has connected, from the
 * owner and their staff, with code "managed_in_jusgo". The website shows the "Managed in JusGo" pop-up instead. What JusGo sends lands here by
 * itself (lib/jusgoDetails.ts, lib/jusgoBookings.ts).
 * Only what JusGo has is JusGo's: a venue PlaynX approved (status ready or approved) with at least one playing area connected to a JusGo court
 * (jusgo_area_links) or paired with a JusGo venue by its name (jusgo_venue_links), and in it only the connected playing areas. Every other venue and playing area is the owner's to manage here, publishing
 * and deactivating included, until JusGo connects it (OPEN_AREA); then it is JusGo's like the rest.
 * Not locked either: the photos of a playing area (the owner's choice: JusGo's courts come without any), documents, the approval steps, and PlaynX's own bookings.
 */

export const MANAGED_IN_JUSGO = 'managed_in_jusgo';
export const IN_JUSGO = `('ready','approved')`; // venue statuses JusGo reads from the PlaynX feed

/** a playing area JusGo has not connected to one of its courts */
const OPEN_AREA = (a: string) => `(NOT EXISTS (SELECT 1 FROM jusgo_area_links l WHERE l.area_id=${a}.id))`;

type Find = (q: Queryable, m: RegExpMatchArray, body: any, query?: any) => Promise<string[]>; // the venue ids a request changes
const rows = async (q: Queryable, sql: string, args: unknown[]) => (await q.query(sql, args)).rows.map((r: any) => r.venue_id as string);
const venue: Find = async (_q, m) => [m[1]];
const area: Find = (q, m) => rows(q, `SELECT a.venue_id FROM playing_areas a WHERE a.id::text=$1 AND NOT ${OPEN_AREA('a')}`, [m[1]]);
const block: Find = (q, m) => rows(q, `SELECT b.venue_id FROM bookings b JOIN playing_areas a ON a.id=b.area_id WHERE b.id::text=$1 AND NOT ${OPEN_AREA('a')}`, [m[1]]);
const weekly: Find = (q, m) => rows(q, `SELECT a.venue_id FROM weekly_blocks w JOIN playing_areas a ON a.id=w.playing_area_id WHERE w.id::text=$1 AND NOT ${OPEN_AREA('a')}`, [m[1]]);
const media: Find = (q, m) => rows(q, `SELECT i.venue_id FROM venue_images i WHERE i.id::text=$1 AND i.area_id IS NULL`, [m[1]]);
/** a photo upload: a venue's own photos are locked, a playing area's are not. ?areaId says which area it is for (the route checks the form says the same) */
const photo: Find = async (q, m, _b, query) =>
  (typeof query?.areaId === 'string' && (await q.query(`SELECT 1 FROM playing_areas a WHERE a.id::text=$1 AND a.venue_id::text=$2`, [query.areaId, m[1]])).rows[0] ? [] : [m[1]]);
const areasIn = (key: 'areaIds' | 'areaId'): Find => (q, _m, b) => {
  const ids = (Array.isArray(b?.[key]) ? b[key] : [b?.[key]]).filter((x: unknown) => typeof x === 'string');
  return rows(q, `SELECT DISTINCT a.venue_id FROM playing_areas a WHERE a.id::text = ANY($1) AND NOT ${OPEN_AREA('a')}`, [ids]);
};

const OWNER_LOCKED: [string, RegExp, Find][] = [
  ['PUT', /^\/venues\/([^/]+)(\/(sports|facilities|discount))?$/, venue],
  ['POST', /^\/venues\/([^/]+)\/(price-adjustments|publish|unpublish|cancel-deletion)$/, venue],
  ['DELETE', /^\/venues\/([^/]+)$/, venue], // deleting a venue JusGo has is done in JusGo
  ['POST', /^\/venues\/([^/]+)\/media$/, photo],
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

/** An owner is linked with JusGo with a JusGo sync key or a JusGo account linked to theirs (users.jusgo_user_id), as for pairing (lib/jusgoDetails.ts). */
export async function linkedWithJusgo(q: Queryable, ownerId: string): Promise<boolean> {
  return !!(await q.query(`SELECT 1 FROM users u WHERE u.id=$1 AND (u.jusgo_user_id IS NOT NULL OR EXISTS (SELECT 1 FROM owner_sync_keys k WHERE k.owner_id=u.id))`, [ownerId])).rows[0];
}

/** The venues of this owner that are managed in JusGo: none until the owner is linked with JusGo, then those JusGo has connected. */
export async function jusgoManagedVenues(q: Queryable, ownerId: string): Promise<string[]> {
  if (!(await linkedWithJusgo(q, ownerId))) return [];
  return rows(q, `SELECT v.id AS venue_id FROM venues v WHERE v.owner_id=$1 AND v.status IN ${IN_JUSGO} AND v.deletion_status IS DISTINCT FROM 'deleted'
    AND (EXISTS (SELECT 1 FROM playing_areas a JOIN jusgo_area_links l ON l.area_id=a.id WHERE a.venue_id=v.id)
         OR EXISTS (SELECT 1 FROM jusgo_venue_links l WHERE l.venue_id=v.id))`, [ownerId]);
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
        if (managed.length && (await hit![1](ctx.db, hit![0], req.body, req.query)).some((v) => managed.includes(v))) {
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
      const openAreaIds = venueIds.length ? (await ctx.db.query(`SELECT a.id FROM playing_areas a WHERE a.venue_id = ANY($1) AND ${OPEN_AREA('a')}`, [venueIds])).rows.map((r: any) => r.id) : [];
      res.json({ linked: !!ownerId && (await linkedWithJusgo(ctx.db, ownerId)), venueIds, openAreaIds });
    } catch (e) { next(e); }
  }] as const;
}
