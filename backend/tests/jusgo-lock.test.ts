import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, ist, setup, type TestEnv } from './helpers.js';

const dayAhead = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
let env: TestEnv;
beforeAll(async () => { env = await setup(); });
const locked = (r: any) => { expect(r.status, JSON.stringify(r.body)).toBe(409); expect(r.body.error.code).toBe('managed_in_jusgo'); };
let court = 0;
/** JusGo connects a playing area to one of its courts (what JusGo's pairing or a court change leaves behind) */
const connect = (areaId: string) => env.db.query('INSERT INTO jusgo_area_links (jusgo_court_id, area_id) VALUES ($1,$2)', [`court-${++court}`, areaId]);

describe('venues linked with JusGo are changed in JusGo only', () => {
  it('without a JusGo key nothing is locked; with one, venue, court, slot, price and block changes are refused', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth; const day = dayAhead(3);
    const block = () => request(env.app).post(`/api/owner/areas/${f.area.id}/blocks`).set(own).send({ startsAt: ist(day, '10:00'), endsAt: ist(day, '11:00'), reason: 'Rain' });
    const made = (await block().expect(201)).body.block; // not linked yet
    await request(env.app).post('/api/owner/sync-key').set(own).expect(201); await connect(f.area.id);
    const calls = [
      request(env.app).put(`/api/owner/venues/${f.venue.id}`).set(own).send({ name: 'Renamed' }),
      request(env.app).put(`/api/owner/venues/${f.venue.id}/sports`).set(own).send({ sportIds: [f.football.id] }),
      request(env.app).put(`/api/owner/areas/${f.area.id}`).set(own).send({ name: 'Turf Z' }),
      request(env.app).put(`/api/owner/areas/${f.area.id}/default-price`).set(own).send({ basePrice: 999 }),
      request(env.app).put(`/api/owner/areas/${f.area.id}/availability`).set(own).send({ days: [] }),
      request(env.app).post(`/api/owner/areas/${f.area.id}/deletion`).set(own).send({}),
      block(),
      request(env.app).delete(`/api/owner/blocks/${made.id}`).set(own),
      request(env.app).post('/api/owner/blocks/bulk').set(own).send({ areaIds: [f.area.id], startsAt: ist(day, '15:00'), endsAt: ist(day, '16:00') }),
    ];
    for (const c of calls) locked(await c);
    expect((await env.db.query('SELECT name FROM venues WHERE id=$1', [f.venue.id])).rows[0].name).toBe('Green Arena');
    // reading is fine, and so are things JusGo does not manage
    await request(env.app).get(`/api/owner/areas/${f.area.id}/blocks`).set(own).expect(200);
    await request(env.app).post('/api/owner/venues').set(own).send({ name: 'Second Arena', address: '9 Hill Road, Erode', city: 'Erode', pincode: '638001', lat: 11.34, lng: 77.71 }).expect(201);
    // removing the JusGo key unlocks it again
    await request(env.app).delete('/api/owner/sync-key').set(own).expect(204);
    await request(env.app).delete(`/api/owner/blocks/${made.id}`).set(own).expect(204);
  });

  it('an owner linked with their JusGo account but without a JusGo key: a venue JusGo has connected is managed in JusGo too', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    await connect(f.area.id);
    expect((await request(env.app).get('/api/owner/jusgo-managed').set(own).expect(200)).body).toEqual({ linked: false, venueIds: [], openAreaIds: [] });
    await env.db.query(`UPDATE users SET jusgo_user_id='jusgo-user-only' WHERE id=$1`, [f.venue.owner_id]);
    expect((await request(env.app).get('/api/owner/jusgo-managed').set(own).expect(200)).body).toEqual({ linked: true, venueIds: [f.venue.id], openAreaIds: [] });
    locked(await request(env.app).put(`/api/owner/venues/${f.venue.id}`).set(own).send({ name: 'Renamed' }));
  });

  it('staff of a linked owner cannot block slots either', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    await request(env.app).post('/api/owner/staff').set(own).send({ fullName: 'Gate Staff', email: 'lock.staff@test.dev', password: 'GatePassword1', permissions: ['BLOCK_SLOTS'] }).expect(201);
    const staff = { Authorization: `Bearer ${(await request(env.app).post('/api/auth/login').send({ email: 'lock.staff@test.dev', password: 'GatePassword1' }).expect(200)).body.token}` };
    await request(env.app).post('/api/owner/sync-key').set(own).expect(201); await connect(f.area.id);
    const day = dayAhead(4);
    locked(await request(env.app).post('/api/staff/blocks').set(staff).send({ areaId: f.area.id, startsAt: ist(day, '10:00'), endsAt: ist(day, '11:00'), reason: 'Rain' }));
    await request(env.app).get('/api/staff/blocks').set(staff).expect(200);
  });

  it('photos and switching a venue off or on are locked too; a venue JusGo does not have yet (not approved) stays editable', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    await request(env.app).post('/api/owner/sync-key').set(own).expect(201); await connect(f.area.id);
    locked(await request(env.app).post(`/api/owner/venues/${f.venue.id}/unpublish`).set(own));
    locked(await request(env.app).post(`/api/owner/venues/${f.venue.id}/media`).set(own).attach('file', Buffer.from('x'), { filename: 'a.jpg', contentType: 'image/jpeg' }));
    const draft = (await request(env.app).post('/api/owner/venues').set(own).send({ name: 'Draft Arena', address: '9 Hill Road, Erode', city: 'Erode', pincode: '638001', lat: 11.34, lng: 77.71 }).expect(201)).body.venue;
    await request(env.app).put(`/api/owner/venues/${draft.id}`).set(own).send({ name: 'Draft Arena 2' }).expect(200);
    // the website asks which venues to show read only
    const m = (await request(env.app).get('/api/owner/jusgo-managed').set(own).expect(200)).body;
    expect(m).toEqual({ linked: true, venueIds: [f.venue.id], openAreaIds: [] });
  });

  it('nothing is managed in JusGo for an owner without a key', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin);
    expect((await request(env.app).get('/api/owner/jusgo-managed').set(f.owner.auth).expect(200)).body).toEqual({ linked: false, venueIds: [], openAreaIds: [] });
  });

  it('an approved venue JusGo has not connected stays the owner\u2019s: edited, deactivated and published here', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    await request(env.app).post('/api/owner/sync-key').set(own).expect(201);
    expect((await request(env.app).get('/api/owner/jusgo-managed').set(own).expect(200)).body).toEqual({ linked: true, venueIds: [], openAreaIds: [] });
    await request(env.app).put(`/api/owner/venues/${f.venue.id}`).set(own).send({ name: 'Own Arena' }).expect(200);
    await request(env.app).put(`/api/owner/areas/${f.area.id}/default-price`).set(own).send({ basePrice: 700 });
    await request(env.app).post(`/api/owner/venues/${f.venue.id}/unpublish`).set(own).expect(200);
    await request(env.app).post(`/api/owner/venues/${f.venue.id}/publish`).set(own).expect(200);
    await connect(f.area.id); // once JusGo connects it, it is JusGo's
    locked(await request(env.app).post(`/api/owner/venues/${f.venue.id}/unpublish`).set(own));
  });

  it('a playing area may be added on PlaynX and set up here, photos too, until JusGo connects it; the others stay locked', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth; const day = dayAhead(3);
    await request(env.app).post('/api/owner/sync-key').set(own).expect(201); await connect(f.area.id);
    const b = (await request(env.app).post(`/api/owner/venues/${f.venue.id}/areas`).set(own).send({ name: 'Turf B', slotMinutes: 60, minDurationMinutes: 60, maxDurationMinutes: 180, sportIds: [f.football.id], defaultPrice: 500 }).expect(201)).body.area;
    expect((await request(env.app).get('/api/owner/jusgo-managed').set(own)).body.openAreaIds).toEqual([b.id]);
    const price = (id: string) => request(env.app).put(`/api/owner/areas/${id}/default-price`).set(own).send({ basePrice: 600 });
    expect((await price(b.id)).status).toBeLessThan(300); locked(await price(f.area.id));
    await request(env.app).put(`/api/owner/areas/${b.id}/availability`).set(own).send({ days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, openTime: '06:00', closeTime: '23:00' })) }).expect(204);
    await request(env.app).post(`/api/owner/areas/${b.id}/blocks`).set(own).send({ startsAt: ist(day, '10:00'), endsAt: ist(day, '11:00'), reason: 'Rain' }).expect(201);
    const photo = (query: string, areaId: string) => request(env.app).post(`/api/owner/venues/${f.venue.id}/media${query}`).set(own).field('areaId', areaId).attach('file', Buffer.from('x'), { filename: 'a.jpg', contentType: 'image/jpeg' });
    expect((await photo(`?areaId=${b.id}`, b.id)).body.error?.code).not.toBe('managed_in_jusgo');
    expect((await photo(`?areaId=${b.id}`, f.area.id)).body.error.code).toBe('validation_error');
    // photos of an area JusGo manages may be added and removed too; the venue's own photos may not
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
    const m = (await request(env.app).post(`/api/owner/venues/${f.venue.id}/media?areaId=${f.area.id}`).set(own).field('areaId', f.area.id).attach('file', jpg, { filename: 'a.jpg', contentType: 'image/jpeg' }).expect(201)).body.media;
    await request(env.app).delete(`/api/owner/media/${m.id}`).set(own).expect(204);
    locked(await photo('', f.area.id));
    await env.db.query('INSERT INTO jusgo_area_links (jusgo_court_id, area_id) VALUES ($1,$2)', ['pa-b', b.id]); // connected in JusGo
    locked(await price(b.id));
  });
});
