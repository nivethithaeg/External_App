import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, dateIn, ist, pay, registerUser, setup, startBooking, type TestEnv } from './helpers.js';

let env: TestEnv;
beforeAll(async () => { env = await setup(); });

const row = async (id: string) => (await env.db.query(
  `SELECT status, total::float8 AS total, commission_rate::float8 AS rate, owner_amount::float8 AS owner, commission_amount::float8 AS fee,
          (SELECT COALESCE(sum(amount),0) FROM refunds WHERE booking_id=$1 AND status <> 'failed')::float8 AS refunded FROM bookings WHERE id=$1`, [id])).rows[0];
const paidBooking = async (f: any, at: string) => {
  const c = await registerUser(env, 'customer');
  const sb = await startBooking(env, c, f, at);
  await pay(env, c, sb.booking.body.bookingId, sb.booking.body.order.id).then((r) => expect(r.status).toBe(200));
  return { c, id: sb.booking.body.bookingId as string };
};
const payoutRow = async (own: any, id: string) => (await request(env.app).get('/api/owner/payout-status').set(own).expect(200)).body.bookings.find((x: any) => x.id === id);

describe('cancelling: full or part refund, and the venue keeps what is not refunded', () => {
  it('admin part refund: the customer gets the amount chosen, the venue gets the rest less commission, paid out after the hold', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin);
    const { id } = await paidBooking(f, ist(dateIn(5), '10:00'));
    const b = await row(id);
    await request(env.app).post(`/api/admin/bookings/${id}/cancel`).set(admin.auth).send({ reason: 'Rain', amount: b.total + 1 }).expect(400); // more than was paid
    const part = Math.round(b.total * 0.6);
    const r = (await request(env.app).post(`/api/admin/bookings/${id}/cancel`).set(admin.auth).send({ reason: 'Half the game lost to rain', amount: part }).expect(200)).body;
    expect(r.refundAmount).toBe(part);
    const a = await row(id);
    const kept = b.total - part, fee = Math.round(kept * b.rate) / 100;
    expect(a).toMatchObject({ status: 'cancelled', refunded: part });
    expect(a.fee).toBeCloseTo(fee, 2); expect(a.owner).toBeCloseTo(kept - fee, 2);
    const p = await payoutRow(f.owner.auth, id);
    expect(p).toBeTruthy(); expect(p.state).toBe('hold'); expect(p.on_hold).toBeCloseTo(kept - fee, 2);
    // after the game and the hold time, the venue's share is ready to pay
    await env.db.query(`UPDATE bookings SET during=tstzrange(now() - interval '10 days', now() - interval '10 days' + interval '1 hour') WHERE id=$1`, [id]);
    const { payableNow } = await import('../src/lib/payouts.js');
    expect(await payableNow(env.ctx, f.owner.id)).toBeCloseTo(kept - fee, 2);
  });

  it('admin full refund (no amount): the customer gets all back and the venue nothing', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin);
    const { id } = await paidBooking(f, ist(dateIn(5), '12:00'));
    const b = await row(id);
    await request(env.app).post(`/api/admin/bookings/${id}/cancel`).set(admin.auth).send({ reason: 'Venue closed' }).expect(200);
    expect(await row(id)).toMatchObject({ refunded: b.total, owner: 0, fee: 0 });
    expect(await payoutRow(f.owner.auth, id)).toBeUndefined();
  });

  it('a customer cancelling inside the cancellation window gets nothing back, so the venue keeps it less commission', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin);
    await env.db.query('UPDATE venues SET cancellation_hours=1000 WHERE id=$1', [f.venue.id]); // every cancel is a late one
    const { c, id } = await paidBooking(f, ist(dateIn(5), '14:00'));
    const b = await row(id);
    await request(env.app).post(`/api/bookings/${id}/cancel`).set(c.auth).send({ reason: 'Cannot come' }).expect(200);
    const a = await row(id); const fee = Math.round(b.total * b.rate) / 100;
    expect(a).toMatchObject({ status: 'cancelled', refunded: 0 }); expect(a.owner).toBeCloseTo(b.total - fee, 2);
    expect((await payoutRow(f.owner.auth, id)).on_hold).toBeCloseTo(b.total - fee, 2);
  });

  it('only an admin can choose a part refund; a booking never paid earns nobody anything', async () => {
    const admin = await createAdmin(env); const f: any = await createApprovedVenue(env, admin);
    const { id } = await paidBooking(f, ist(dateIn(6), '10:00'));
    const { cancelBooking } = await import('../src/lib/bookings.js');
    await expect(cancelBooking(env.ctx, { id: f.owner.id, role: 'owner' } as any, id, 'x', { refundAmount: 1 })).rejects.toMatchObject({ status: 403 });
    const c = await registerUser(env, 'customer');
    const unpaid = (await startBooking(env, c, f, ist(dateIn(6), '12:00'))).booking.body.bookingId;
    await request(env.app).post(`/api/bookings/${unpaid}/cancel`).set(c.auth).send({}).expect(200);
    expect(await row(unpaid)).toMatchObject({ status: 'cancelled', owner: 0, fee: 0 });
  });
});
