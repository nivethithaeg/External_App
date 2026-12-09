import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, ist, registerUser, setup, startBooking, type TestEnv } from './helpers.js';

const dayAhead = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
let env: TestEnv;
beforeAll(async () => { env = await setup(); });
const statusOf = async (id: string) => (await env.db.query('SELECT status, deletion_status FROM venues WHERE id=$1', [id])).rows[0];

describe('deleting a venue, as a playing area: the owner asks, an admin approves', () => {
  it('asking closes it at once; cancelling brings it back as it was; nothing about it can be changed meanwhile', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    const customer = await registerUser(env, 'customer');
    const r = (await request(env.app).delete(`/api/owner/venues/${f.venue.id}`).set(own).send({ reason: 'Closing this ground' }).expect(202)).body;
    expect(r).toEqual({ deletionStatus: 'pending', upcomingBookings: 0 });
    expect(await statusOf(f.venue.id)).toEqual({ status: 'ready', deletion_status: 'pending' }); // hidden from customers
    // closed for booking, and locked for changes
    expect((await startBooking(env, customer, f, ist(dayAhead(3), '10:00'))).lock.status).toBe(409);
    expect((await request(env.app).put(`/api/owner/venues/${f.venue.id}`).set(own).send({ name: 'Renamed' })).body.error.code).toBe('venue_deleting');
    expect((await request(env.app).post(`/api/owner/venues/${f.venue.id}/publish`).set(own)).body.error.code).toBe('venue_deleting');
    expect((await request(env.app).put(`/api/owner/areas/${f.area.id}/default-price`).set(own).send({ basePrice: 900 })).body.error.code).toBe('venue_deleting');
    await request(env.app).delete(`/api/owner/venues/${f.venue.id}`).set(own).expect(409); // already asked
    // the admin sees the request
    const list = (await request(env.app).get('/api/admin/venue-deletions').set(admin.auth).expect(200)).body.venues;
    expect(list.find((x: any) => x.id === f.venue.id)).toMatchObject({ deletionStatus: 'pending', deletionReason: 'Closing this ground', areaCount: 1 });
    // taken back: published again
    await request(env.app).post(`/api/owner/venues/${f.venue.id}/cancel-deletion`).set(own).expect(200);
    expect(await statusOf(f.venue.id)).toEqual({ status: 'approved', deletion_status: null });
    await request(env.app).post(`/api/owner/venues/${f.venue.id}/cancel-deletion`).set(own).expect(409);
  });

  it('a rejected request brings it back with the admin\'s reason; an approved one deletes it for good, keeping its bookings', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    const customer = await registerUser(env, 'customer');
    const { booking } = await startBooking(env, customer, f, ist(dayAhead(4), '18:00'));
    expect(booking.status).toBe(201);
    await request(env.app).delete(`/api/owner/venues/${f.venue.id}`).set(own).send({}).expect(202);
    await request(env.app).post(`/api/admin/venues/${f.venue.id}/deletion`).set(admin.auth).send({ decision: 'reject' }).expect(400); // a reason is needed
    await request(env.app).post(`/api/admin/venues/${f.venue.id}/deletion`).set(admin.auth).send({ decision: 'reject', note: 'It has bookings this week' }).expect(200);
    expect(await statusOf(f.venue.id)).toEqual({ status: 'approved', deletion_status: null });
    expect((await env.db.query('SELECT deletion_note FROM venues WHERE id=$1', [f.venue.id])).rows[0].deletion_note).toBe('It has bookings this week');

    await request(env.app).delete(`/api/owner/venues/${f.venue.id}`).set(own).send({}).expect(202);
    await request(env.app).post(`/api/admin/venues/${f.venue.id}/deletion`).set(admin.auth).send({ decision: 'approve' }).expect(200);
    expect(await statusOf(f.venue.id)).toEqual({ status: 'ready', deletion_status: 'deleted' });
    // gone from the owner's lists and the public list; its bookings stay
    expect((await request(env.app).get('/api/owner/venues').set(own).expect(200)).body.venues.some((v: any) => v.id === f.venue.id)).toBe(false);
    await request(env.app).get(`/api/owner/venues/${f.venue.id}`).set(own).expect(404);
    expect((await request(env.app).get('/api/playnx/venues').expect(200)).body.venues.some((v: any) => v.id === f.venue.id)).toBe(false);
    expect((await env.db.query('SELECT count(*)::int AS n FROM bookings WHERE venue_id=$1', [f.venue.id])).rows[0].n).toBe(1);
    expect((await request(env.app).get('/api/admin/venue-deletions').query({ deletion: 'deleted' }).set(admin.auth).expect(200)).body.venues.some((v: any) => v.id === f.venue.id)).toBe(true);
    await request(env.app).post(`/api/admin/venues/${f.venue.id}/deletion`).set(admin.auth).send({ decision: 'approve' }).expect(404); // nothing waiting
  });

  it('a venue JusGo has connected is deleted in JusGo only', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin); const own = f.owner.auth;
    await request(env.app).post('/api/owner/sync-key').set(own).expect(201);
    await env.db.query('INSERT INTO jusgo_area_links (jusgo_court_id, area_id) VALUES ($1,$2)', ['court-del-1', f.area.id]);
    expect((await request(env.app).delete(`/api/owner/venues/${f.venue.id}`).set(own).send({})).body.error.code).toBe('managed_in_jusgo');
    expect((await statusOf(f.venue.id)).deletion_status).toBeNull();
  });
});
