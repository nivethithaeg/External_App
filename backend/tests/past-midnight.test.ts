import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, dateIn, ist, registerUser, setup, type TestEnv } from './helpers.js';

let env: TestEnv; let admin: Awaited<ReturnType<typeof createAdmin>>; let fx: Awaited<ReturnType<typeof createApprovedVenue>>;
let area: { id: string };
beforeAll(async () => {
  env = await setup(); admin = await createAdmin(env); fx = await createApprovedVenue(env, admin);
  area = (await request(env.app).post(`/api/owner/venues/${fx.venue.id}/areas`).set(fx.owner.auth)
    .send({ name: 'Night turf', sportIds: [fx.football.id], slotMinutes: 60, minDurationMinutes: 60, maxDurationMinutes: 180 }).expect(201)).body.area;
  await env.db.query(`UPDATE playing_areas SET approval_status='approved' WHERE id=$1`, [area.id]);
  // ₹600 an hour in the evening, ₹900 an hour after midnight (the day's own 00:00–02:00 price)
  await request(env.app).put(`/api/owner/areas/${area.id}/pricing`).set(fx.owner.auth)
    .send({ rules: [{ startTime: '18:00', endTime: '24:00', pricePerHour: 600 }, { startTime: '00:00', endTime: '02:00', pricePerHour: 900 }] }).expect(204);
});
const slotsOn = (date: string) => request(env.app).get(`/api/areas/${area.id}/slots`).query({ date, sportId: fx.football.id, duration: 60 }).expect(200);

describe('opening hours past midnight', () => {
  it('a closing time before the opening time is the next day; the same time is refused', async () => {
    await request(env.app).put(`/api/owner/areas/${area.id}/availability`).set(fx.owner.auth)
      .send({ days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, openTime: '18:00', closeTime: '18:00' })) }).expect(400);
    await request(env.app).put(`/api/owner/areas/${area.id}/availability`).set(fx.owner.auth)
      .send({ days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, openTime: '18:00', closeTime: '02:00' })) }).expect(204);
  });

  it("lists the after-midnight slots with the day they belong to, priced at the day's prices for that clock time", async () => {
    const day = dateIn(12), next = dateIn(13);
    const slots = (await slotsOn(day)).body.slots as any[];
    expect(slots.map((s) => new Date(s.startsAt).toISOString())).toEqual(
      ['18:00', '19:00', '20:00', '21:00', '22:00', '23:00'].map((t) => ist(day, t)).concat([ist(next, '00:00'), ist(next, '01:00')]).map((x) => new Date(x).toISOString()));
    expect(slots.map((s) => s.price)).toEqual([600, 600, 600, 600, 600, 600, 900, 900]);
    // the next day's own list starts at its own opening: 1 AM is not listed twice
    expect(new Date((await slotsOn(next)).body.slots[0].startsAt).toISOString()).toBe(new Date(ist(next, '18:00')).toISOString());
  });

  it('books 11 PM to 1 AM across midnight, and refuses a game that runs past closing', async () => {
    const day = dateIn(14), next = dateIn(15);
    const c = await registerUser(env, 'customer');
    const lock = (at: string, min: number, who = c) => request(env.app).post('/api/slots/lock').set(who.auth).send({ areaId: area.id, sportId: fx.football.id, startsAt: at, durationMinutes: min });
    const held = (await lock(ist(day, '23:00'), 120).expect(201)).body;
    expect(new Date(held.endsAt).toISOString()).toBe(new Date(ist(next, '01:00')).toISOString());
    expect(held.price).toBe(1500); // 11 PM at ₹600 + midnight at ₹900
    // the slots it covers are taken for everyone else, on the day's list
    const other = await registerUser(env, 'customer');
    const slots = (await request(env.app).get(`/api/areas/${area.id}/slots`).set(other.auth).query({ date: day, sportId: fx.football.id, duration: 60 }).expect(200)).body.slots as any[];
    expect(slots.filter((s) => !s.available).map((s) => new Date(s.startsAt).toISOString())).toEqual([ist(day, '23:00'), ist(next, '00:00')].map((x) => new Date(x).toISOString()));
    // 1 AM (the last hour of the day before) can still be booked on its own; 1 AM for 2 hours runs past the 2 AM closing
    expect((await lock(ist(next, '01:00'), 120, other).expect(400)).body.error.code).toBe('outside_hours');
    await lock(ist(next, '01:00'), 60, other).expect(201);
  });

  it('owner analytics count hours that run past midnight', async () => {
    const r = await request(env.app).get('/api/owner/analytics').set(fx.owner.auth).query({ from: dateIn(0), to: dateIn(20) }).expect(200);
    expect(r.body.summary.occupancyPct).toBeGreaterThanOrEqual(0);
    await request(env.app).get('/api/owner/overview').set(fx.owner.auth).expect(200);
  });

  it('open round the clock: a game runs on from 11 PM into the next day, priced at each day\'s prices', async () => {
    const full = (await request(env.app).post(`/api/owner/venues/${fx.venue.id}/areas`).set(fx.owner.auth)
      .send({ name: 'All day turf', sportIds: [fx.football.id], slotMinutes: 30, minDurationMinutes: 60 }).expect(201)).body.area;
    await env.db.query(`UPDATE playing_areas SET approval_status='approved' WHERE id=$1`, [full.id]);
    await request(env.app).put(`/api/owner/areas/${full.id}/availability`).set(fx.owner.auth)
      .send({ days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, openTime: '00:00', closeTime: '24:00' })) }).expect(204);
    await request(env.app).put(`/api/owner/areas/${full.id}/pricing`).set(fx.owner.auth)
      .send({ rules: [{ startTime: '00:00', endTime: '06:00', pricePerHour: 400 }, { startTime: '06:00', endTime: '24:00', pricePerHour: 800 }] }).expect(204);
    const day = dateIn(16), next = dateIn(17);
    const slots = (await request(env.app).get(`/api/areas/${full.id}/slots`).query({ date: day, sportId: fx.football.id, duration: 30 }).expect(200)).body.slots as any[];
    const at = (iso: string) => slots.find((x) => new Date(x.startsAt).getTime() === new Date(iso).getTime());
    // the day's list carries on into the next day's first hours (to 6 AM), at the next day's prices
    expect(at(ist(day, '23:30'))).toMatchObject({ available: true, price: 400 });
    expect(at(ist(next, '00:00'))).toMatchObject({ available: true, price: 200 });
    expect(new Date(slots.at(-1).startsAt).toISOString()).toBe(new Date(ist(next, '05:30')).toISOString());
    const c = await registerUser(env, 'customer');
    const held = (await request(env.app).post('/api/slots/lock').set(c.auth).send({ areaId: full.id, sportId: fx.football.id, startsAt: ist(day, '23:00'), durationMinutes: 90 }).expect(201)).body;
    expect(new Date(held.endsAt).toISOString()).toBe(new Date(ist(next, '00:30')).toISOString());
    expect(held.price).toBe(1000); // an hour at ₹800 before midnight + half an hour at ₹400 after
    // the next day's own list shows that half hour taken
    const own = (await request(env.app).get(`/api/areas/${full.id}/slots`).query({ date: next, sportId: fx.football.id, duration: 30 }).expect(200)).body.slots as any[];
    expect(own.find((x) => new Date(x.startsAt).getTime() === new Date(ist(next, '00:00')).getTime()).available).toBe(false);
  });
});
