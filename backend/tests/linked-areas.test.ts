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

describe('deleting linked playing areas', () => {
  const parent = async (id: string) => (await env.db.query('SELECT parent_area_id FROM playing_areas WHERE id=$1', [id])).rows[0].parent_area_id as string | null;
  it('a part cannot be deleted while it is linked; the link is removed on the big area, all parts at once', async () => {
    const p1 = await addArea('Court A'), p2 = await addArea('Court B'), p3 = await addArea('Court C');
    const big = await addArea('Courts A+B+C', { partIds: [p1.id, p2.id, p3.id] });
    const r = await request(env.app).delete(`/api/owner/areas/${p1.id}`).set(fx.owner.auth).send({}).expect(409);
    expect(r.body.error.code).toBe('part_linked'); expect(r.body.error.message).toMatch(/Remove the link on "Courts A\+B\+C" first/);
    expect((await request(env.app).post(`/api/owner/areas/${p1.id}/unlink`).set(fx.owner.auth).send({}).expect(409)).body.error.code).toBe('unlink_on_big'); // never one part alone
    // a part closed by hand had closed the big area: removing the link opens the big area again
    await setActive(p1.id, false).expect(200); expect(await active(big.id)).toBe(false);
    await request(env.app).post(`/api/owner/areas/${big.id}/unlink`).set((await registerUser(env, 'owner')).auth).send({}).expect(403);
    expect((await request(env.app).post(`/api/owner/areas/${big.id}/unlink`).set(fx.owner.auth).send({}).expect(200)).body.unlinked.sort()).toEqual(['Court A', 'Court B', 'Court C']);
    for (const p of [p1, p2, p3]) expect(await parent(p.id)).toBeNull();
    expect(await active(big.id)).toBe(true);
    await request(env.app).post(`/api/owner/areas/${big.id}/unlink`).set(fx.owner.auth).send({}).expect(409); // nothing linked any more
    await request(env.app).delete(`/api/owner/areas/${p1.id}`).set(fx.owner.auth).send({}).expect(202);
  });

  it('deleting the big area removes its links when PlaynX approves; the parts stay as areas of their own', async () => {
    const p1 = await addArea('Pitch 1'), p2 = await addArea('Pitch 2');
    const big = await addArea('Full Pitch', { partIds: [p1.id, p2.id] });
    await request(env.app).delete(`/api/owner/areas/${big.id}`).set(fx.owner.auth).send({}).expect(202);
    expect(await parent(p1.id)).toBe(big.id); // still linked while the request waits: it can be cancelled
    await request(env.app).post(`/api/admin/areas/${big.id}/deletion`).set(admin.auth).send({ decision: 'approve' }).expect(200);
    expect(await parent(p1.id)).toBeNull(); expect(await parent(p2.id)).toBeNull();
    expect(await active(p1.id)).toBe(true);
    await request(env.app).delete(`/api/owner/areas/${p1.id}`).set(fx.owner.auth).send({}).expect(202); // now it can be deleted
  });
});

describe('editing the link of a big area', () => {
  const parent = async (id: string) => (await env.db.query('SELECT parent_area_id FROM playing_areas WHERE id=$1', [id])).rows[0].parent_area_id as string | null;
  const edit = (id: string, partIds: string[], auth = fx.owner.auth) => request(env.app).put(`/api/owner/areas/${id}/parts`).set(auth).send({ partIds });
  it('swaps a wrong part, adds one and takes one out; the rules on parts are kept', async () => {
    const g1 = await addArea('Ground 1'), g2 = await addArea('Ground 2'), wrong = await addArea('Wrong court'), g3 = await addArea('Ground 3');
    const big = await addArea('Whole ground', { partIds: [g1.id, wrong.id] });
    const r = (await edit(big.id, [g1.id, g2.id]).expect(200)).body; // the wrong one out, the right one in
    expect(r.added).toEqual([g2.id]); expect(r.removed).toEqual([wrong.id]); expect(r.area.part_ids.sort()).toEqual([g1.id, g2.id].sort());
    expect(await parent(wrong.id)).toBeNull(); expect(await parent(g2.id)).toBe(big.id);
    await edit(big.id, [g1.id, g2.id, g3.id]).expect(200); expect(await parent(g3.id)).toBe(big.id); // one more
    await edit(big.id, [g1.id, g3.id]).expect(200); expect(await parent(g2.id)).toBeNull(); // one out
    await edit(big.id, [g1.id]).expect(400); // at least 2
    expect((await edit(g1.id, [g2.id, wrong.id]).expect(409)).body.error.code).toBe('edit_on_big'); // a part has no link of its own to edit
    const other = await addArea('Other big', { partIds: [g2.id, wrong.id] });
    expect((await edit(big.id, [g1.id, g3.id, g2.id]).expect(409)).body.error.code).toBe('part_taken'); // already in another big area
    expect((await edit(big.id, [g1.id, other.id]).expect(409)).body.error.code).toBe('part_is_big');
    await edit(big.id, [g1.id, g3.id], (await registerUser(env, 'owner')).auth).expect(403);
  });

  it('a part with a game at the time of a game on the big area cannot be added; a closed part added closes the big area', async () => {
    const h1 = await addArea('Half 1'), h2 = await addArea('Half 2'), h3 = await addArea('Half 3');
    const big = await addArea('Full', { partIds: [h1.id, h2.id] });
    const c = await registerUser(env, 'customer'); const day = dateIn(15);
    const lock = (areaId: string) => request(env.app).post('/api/slots/lock').set(c.auth).send({ areaId, sportId: fx.football.id, startsAt: ist(day, '10:00'), durationMinutes: 60 });
    const l1 = (await lock(big.id).expect(201)).body; await request(env.app).post('/api/bookings').set(c.auth).send({ lockId: l1.lockId }).expect(201);
    const c2 = await registerUser(env, 'customer');
    const l2 = (await request(env.app).post('/api/slots/lock').set(c2.auth).send({ areaId: h3.id, sportId: fx.football.id, startsAt: ist(day, '10:00'), durationMinutes: 60 }).expect(201)).body;
    await request(env.app).post('/api/bookings').set(c2.auth).send({ lockId: l2.lockId }).expect(201);
    const r = await edit(big.id, [h1.id, h2.id, h3.id]).expect(409);
    expect(r.body.error.code).toBe('part_booked'); expect(r.body.error.message).toMatch(/"Half 3" has a booking at the same time/);
    expect(await parent(h3.id)).toBeNull();
    const h4 = await addArea('Half 4'); await setActive(h4.id, false).expect(200);
    await edit(big.id, [h1.id, h2.id, h4.id]).expect(200); expect(await active(big.id)).toBe(false);
    await edit(big.id, [h1.id, h2.id]).expect(200); expect(await active(big.id)).toBe(true); // the closed part is out: open again
  });
});
