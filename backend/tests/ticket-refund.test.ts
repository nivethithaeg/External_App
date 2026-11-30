import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, dateIn, ist, pay, registerUser, setup, startBooking, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });

describe('manual refund', () => {
  it('the admin finds the booking by its reference (PX-…), in any letter case', async () => {
    const admin = await createAdmin(env);
    const f: any = await createApprovedVenue(env, admin);
    const c = await registerUser(env, 'customer');
    const sb = await startBooking(env, c, f, ist(dateIn(7), '10:00'));
    await pay(env, c, sb.booking.body.bookingId, sb.booking.body.order.id).then((r) => expect(r.status).toBe(200));
    const ref = sb.booking.body.reference as string;
    await request(env.app).post('/api/admin/refunds').set(admin.auth).send({ reference: 'PX-NOPE000', reason: 'Not played' }).expect(404);
    await request(env.app).post('/api/admin/refunds').set(admin.auth).send({ reason: 'Not played' }).expect(400); // no booking named
    const r = (await request(env.app).post('/api/admin/refunds').set(admin.auth).send({ reference: ref.toLowerCase(), amount: 1, reason: 'Not played' }).expect(201)).body;
    expect(r.refund).toMatchObject({ booking_id: sb.booking.body.bookingId });
    expect(Number(r.refund.amount)).toBe(1);
  });
});

describe('a complaint linked to a booking with nothing to refund', () => {
  it('the admin can choose another paid booking of the same customer and refund that one', async () => {
    const admin = await createAdmin(env);
    const f: any = await createApprovedVenue(env, admin);
    const c = await registerUser(env, 'customer');
    const unpaid = (await startBooking(env, c, f, ist(dateIn(3), '10:00'))).booking.body.bookingId; // never paid
    const sb = await startBooking(env, c, f, ist(dateIn(3), '12:00'));
    const paid = sb.booking.body.bookingId;
    await pay(env, c, paid, sb.booking.body.order.id).then((r) => expect(r.status).toBe(200));
    const t = (await request(env.app).post('/api/me/tickets').set(c.auth).send({ subject: 'Not played', message: 'I want the refund', bookingId: unpaid }).expect(201)).body.ticket;

    const d = (await request(env.app).get(`/api/admin/tickets/${t.id}`).set(admin.auth).expect(200)).body;
    expect(d.booking).toMatchObject({ id: unpaid, refundable: 0 });
    expect(d.bookings.map((b: any) => b.id)).toEqual([paid]); // the paid one is offered, the linked one is not

    // another customer's booking is still refused
    const other = await registerUser(env, 'customer'); const os = await startBooking(env, other, f, ist(dateIn(3), '14:00'));
    await pay(env, other, os.booking.body.bookingId, os.booking.body.order.id);
    await request(env.app).post(`/api/admin/tickets/${t.id}/refund`).set(admin.auth).send({ bookingId: os.booking.body.bookingId }).expect(400);

    const r = (await request(env.app).post(`/api/admin/tickets/${t.id}/refund`).set(admin.auth).send({ bookingId: paid, reason: 'Not played' }).expect(201)).body;
    expect(Number(r.refund.amount)).toBeGreaterThan(0);
    expect((await env.db.query('SELECT booking_id, status FROM support_tickets WHERE id=$1', [t.id])).rows[0]).toMatchObject({ booking_id: paid, status: 'resolved' });
  });

  it('a ticket whose booking still has money to refund cannot be moved to another booking', async () => {
    const admin = await createAdmin(env);
    const f: any = await createApprovedVenue(env, admin);
    const c = await registerUser(env, 'customer');
    const a = await startBooking(env, c, f, ist(dateIn(4), '10:00')); await pay(env, c, a.booking.body.bookingId, a.booking.body.order.id);
    const b = await startBooking(env, c, f, ist(dateIn(4), '12:00')); await pay(env, c, b.booking.body.bookingId, b.booking.body.order.id);
    const t = (await request(env.app).post('/api/me/tickets').set(c.auth).send({ subject: 'Lights off', message: 'Half the game in the dark', bookingId: a.booking.body.bookingId }).expect(201)).body.ticket;
    expect((await request(env.app).get(`/api/admin/tickets/${t.id}`).set(admin.auth).expect(200)).body.bookings).toBeUndefined();
    await request(env.app).post(`/api/admin/tickets/${t.id}/refund`).set(admin.auth).send({ bookingId: b.booking.body.bookingId, amount: 1 }).expect(201);
    expect((await env.db.query('SELECT booking_id FROM support_tickets WHERE id=$1', [t.id])).rows[0].booking_id).toBe(a.booking.body.bookingId); // stays on its own booking
  });
});
