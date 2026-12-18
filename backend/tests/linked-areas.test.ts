import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, dateIn, ist, registerUser, setup, type TestEnv } from './helpers.js';

let env: TestEnv; let admin: Awaited<ReturnType<typeof createAdmin>>; let fx: Awaited<ReturnType<typeof createApprovedVenue>>;
let t1: { id: string }, t2: { id: string }, big: { id: string; is_active: boolean };

async function addArea(name: string, extra: object = {}) {
  const a = (await request(env.app).post(`/api/owner/venues/${fx.venue.id}/areas`).set(fx.owner.auth)
    .send({ name, sportIds: [fx.football.id], slotMinutes: 60, minDurationMinutes: 60, maxDurationMinutes: 180, ...extra }).expect(201)).body.area;
  await env.db.query(`UPDATE playing_areas SET approval_status='approved' WHERE id=$1`, [a.id]);
  await request(env.app).put(`/api/owner/areas/${a.id}/availability`).set(fx.owner.auth)
    .send({ days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, openTime: '06:00', closeTime: '23:00' })) }).expect(204);
  await request(env.app).put(`/api/owner/areas/${a.id}/pricing`).set(fx.owner.auth).send({ rules: [{ startTime: '06:00', endTime: '23:00', pricePerHour: 500 }] }).expect(204);
  return a;
}
const active = async (id: string) => (await env.db.query('SELECT is_active FROM playing_areas WHERE id=$1', [id])).rows[0].is_active as boolean;
const setActive = (id: string, isActive: boolean) => request(env.app).put(`/api/owner/areas/${id}`).set(fx.owner.auth).send({ isActive });

beforeAll(async () => {
  env = await setup(); admin = await createAdmin(env); fx = await createApprovedVenue(env, admin);
  t1 = await addArea('Turf 1'); t2 = await addArea('Turf 2');
});

describe('linked playing areas (a big turf made of smaller turfs)', () => {
  it('a big area is added with its parts; the rules on parts are kept', async () => {
    expect((await request(env.app).post(`/api/owner/venues/${fx.venue.id}/areas`).set(fx.owner.auth)
      .send({ name: 'Bad', sportIds: [fx.football.id], partIds: [t1.id] }).expect(400)).body.error.code).toBe('validation_error');
    big = await addArea('Big Turf', { partIds: [t1.id, t2.id] });
    expect(big.is_active).toBe(true);
    const v = (await request(env.app).get(`/api/owner/venues/${fx.venue.id}`).set(fx.owner.auth).expect(200)).body;
    const areas = (v.areas ?? v.venue?.areas) as any[];
    expect(areas.find((a) => a.id === big.id).part_ids.sort()).toEqual([t1.id, t2.id].sort());
    expect(areas.find((a) => a.id === t1.id).parent_area_id).toBe(big.id);
    // a part is in one big area only, and a big area cannot be a part
    expect((await request(env.app).post(`/api/owner/venues/${fx.venue.id}/areas`).set(fx.owner.auth)
      .send({ name: 'Other big', sportIds: [fx.football.id], partIds: [t1.id, big.id] }).expect(409)).body.error.code).toMatch(/part_taken|part_is_big/);
    // edit does not change the links
    await request(env.app).put(`/api/owner/areas/${big.id}`).set(fx.owner.auth).send({ name: 'Big Turf', partIds: [] }).expect(200);
    expect((await env.db.query('SELECT count(*)::int AS n FROM playing_areas WHERE parent_area_id=$1', [big.id])).rows[0].n).toBe(2);
  });

  it('a booking on a part takes the big area, not the other part; a booking on the big area takes both parts', async () => {
    const day = dateIn(5), c = await registerUser(env, 'customer'), d = await registerUser(env, 'customer');
    const lock = (areaId: string, at: string, who = c) => request(env.app).post('/api/slots/lock').set(who.auth).send({ areaId, sportId: fx.football.id, startsAt: ist(day, at), durationMinutes: 60 });
    const slot = async (areaId: string, at: string) => ((await request(env.app).get(`/api/areas/${areaId}/slots`).set(d.auth).query({ date: day, sportId: fx.football.id, duration: 60 }).expect(200)).body.slots as any[])
      .find((s) => new Date(s.startsAt).getTime() === new Date(ist(day, at)).getTime());
    const held = (await lock(t1.id, '18:00').expect(201)).body;
    await request(env.app).post('/api/bookings').set(c.auth).send({ lockId: held.lockId }).expect(201);
    expect(await slot(big.id, '18:00')).toMatchObject({ available: false, on: 'Turf 1' });
    expect((await slot(t2.id, '18:00')).available).toBe(true);
    expect((await lock(big.id, '18:00', d).expect(409)).body.error.message).toMatch(/Turf 1/);
    await lock(t2.id, '18:00', d).expect(201);

    // the big area booked at 8 PM: both parts are taken then
    const e = await registerUser(env, 'customer');
    await lock(big.id, '20:00', e).expect(201);
    expect(await slot(t1.id, '20:00')).toMatchObject({ available: false, on: 'Big Turf' });
    expect(await slot(t2.id, '20:00')).toMatchObject({ available: false, on: 'Big Turf' });
    await lock(t1.id, '20:00', d).expect(409);
  });

  it('a block works the same way as a booking', async () => {
    const day = dateIn(6);
    await request(env.app).post(`/api/owner/areas/${big.id}/blocks`).set(fx.owner.auth).send({ startsAt: ist(day, '07:00'), endsAt: ist(day, '09:00') }).expect(201);
    const r = await request(env.app).post(`/api/owner/areas/${t1.id}/blocks`).set(fx.owner.auth).send({ startsAt: ist(day, '08:00'), endsAt: ist(day, '10:00') }).expect(409);
    expect(r.body.error.message).toMatch(/Booked on Big Turf/);
    await request(env.app).post(`/api/owner/areas/${t1.id}/blocks`).set(fx.owner.auth).send({ startsAt: ist(day, '09:00'), endsAt: ist(day, '10:00') }).expect(201);
  });

  it('closing a part closes the big area until it opens again; a big area closed by hand stays closed', async () => {
    await setActive(t1.id, false).expect(200);
    expect(await active(big.id)).toBe(false);
    expect(await active(t2.id)).toBe(true);
    expect((await setActive(big.id, true).expect(409)).body.error.code).toBe('part_closed');
    await setActive(t1.id, true).expect(200);
    expect(await active(big.id)).toBe(true);

    // closed by hand: the parts stay open, and it stays closed when a part closes and opens again
    await setActive(big.id, false).expect(200);
    expect(await active(t1.id)).toBe(true);
    expect(await active(t2.id)).toBe(true);
    await setActive(t2.id, false).expect(200);
    await setActive(t2.id, true).expect(200);
    expect(await active(big.id)).toBe(false);
    await setActive(big.id, true).expect(200);
    expect(await active(big.id)).toBe(true);
  });

  it('there is no longest booking: a game can run for hours, until closing time', async () => {
    const day = dateIn(7), c = await registerUser(env, 'customer');
    const lock = (at: string, min: number) => request(env.app).post('/api/slots/lock').set(c.auth).send({ areaId: t2.id, sportId: fx.football.id, startsAt: ist(day, at), durationMinutes: min });
    expect((await lock('10:00', 300).expect(201)).body.price).toBe(2500); // 5 hours, though the area was added with a 3-hour longest booking
    expect((await lock('16:00', 480).expect(400)).body.error.code).toBe('outside_hours'); // 4 PM + 8 hours runs past the 11 PM closing
  });
});
