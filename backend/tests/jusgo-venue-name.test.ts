import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, setup, type TestEnv } from './helpers.js';
import { reconcileJusgoAvailability } from '../src/lib/jusgoBookings.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });

const sharedVenue = (id: string, name: string, courtId: string, courtName: string) =>
  ({ id, externalId: null, name, status: 'ACTIVE', playingAreas: [{ id: courtId, externalId: null, name: courtName, status: 'ACTIVE' }] });

describe('a venue shared from JusGo without PlaynX\'s id is paired by its PlaynX name', () => {
  it('pairs it with the only PlaynX venue of that name, its court with the playing area of that name, and JusGo manages it from then on', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    await request(env.app).post('/api/owner/sync-key').set(own).expect(201);
    expect((await request(env.app).get('/api/owner/jusgo-managed').set(own)).body.venueIds).toEqual([]);
    env.jusgo.catalog.venues = [sharedVenue('jv-1', 'Green Arena', 'jc-1', 'Turf A')];
    await reconcileJusgoAvailability(env.ctx);
    expect((await env.db.query('SELECT venue_id FROM jusgo_venue_links WHERE jusgo_venue_id=$1', ['jv-1'])).rows[0]?.venue_id).toBe(f.venue.id);
    expect((await env.db.query('SELECT area_id FROM jusgo_area_links WHERE jusgo_court_id=$1', ['jc-1'])).rows[0]?.area_id).toBe(f.area.id); // no new playing area
    expect((await env.db.query('SELECT count(*)::int AS n FROM playing_areas WHERE venue_id=$1', [f.venue.id])).rows[0].n).toBe(1);
    expect((await request(env.app).get('/api/owner/jusgo-managed').set(own)).body.venueIds).toEqual([f.venue.id]);
    // a change JusGo sends for that venue (by JusGo's venue id, no PlaynX id) reaches it
    env.jusgo.pending.push({ eventId: 'ev-name-1', type: 'venue.updated', venueId: 'jv-1', externalVenueId: null, changedFields: ['description'], newValues: { description: 'Floodlit' } } as any);
    const { pollJusgoChanges } = await import('../src/lib/jusgoBookings.js');
    await pollJusgoChanges(env.ctx);
    expect((await env.db.query('SELECT description FROM venues WHERE id=$1', [f.venue.id])).rows[0].description).toBe('Floodlit');
  });

  it('pairs nothing when two PlaynX venues have that name', async () => {
    const admin = await createAdmin(env);
    const a: any = await createApprovedVenue(env, admin); const b: any = await createApprovedVenue(env, admin);
    for (const x of [a, b]) await request(env.app).post('/api/owner/sync-key').set(x.owner.auth).expect(201);
    env.jusgo.catalog.venues = [sharedVenue('jv-2', 'Green Arena', 'jc-2', 'Turf A')];
    await reconcileJusgoAvailability(env.ctx);
    expect((await env.db.query('SELECT 1 FROM jusgo_venue_links WHERE jusgo_venue_id=$1', ['jv-2'])).rows).toEqual([]);
    expect((await env.db.query('SELECT 1 FROM jusgo_area_links WHERE jusgo_court_id=$1', ['jc-2'])).rows).toEqual([]);
  });
});
