import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, ist, pay, registerUser, setup, startBooking, type TestEnv } from './helpers.js';
import { walkIn } from './walkin.js';
const dayAhead = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

let env: TestEnv; let f: any;
beforeAll(async () => { env = await setup(); f = await createApprovedVenue(env, await createAdmin(env)); });
const history = async (key: string) => (await request(env.app).get('/api/owner/customers/history').query({ key }).set(f.owner.auth).expect(200)).body;
const balance = (ledger: any[]) => Math.round(ledger.reduce((n, e) => n + e.credit - e.debit, 0) * 100) / 100;

describe('customer ledger (owner: customer history)', () => {
  it('an online booking paid in full settles to zero; a cancelled one with a refund settles to zero too', async () => {
    const c = await registerUser(env, 'customer');
    const a = await startBooking(env, c, f, ist(dayAhead(9), '10:00')); await pay(env, c, a.booking.body.bookingId, a.booking.body.order.id);
    const b = await startBooking(env, c, f, ist(dayAhead(10), '10:00')); await pay(env, c, b.booking.body.bookingId, b.booking.body.order.id);
    await request(env.app).post(`/api/bookings/${b.booking.body.bookingId}/cancel`).set(c.auth).send({}).expect(200); // well ahead: full refund
    await startBooking(env, c, f, ist(dayAhead(11), '10:00')); // an unpaid hold never reaches the venue's ledger
    const { ledger } = await history(c.id);
    expect(ledger.map((e: any) => [e.kind, e.debit, e.credit])).toEqual([
      ['booked', 800, 0], ['received', 0, 800], ['booked', 800, 0], ['received', 0, 800], ['cancelled', 0, 800], ['refund', 800, 0]]);
    expect(balance(ledger)).toBe(0);
  });

  it('a walk-in paid in parts shows what is still owed, and a discount counts as a credit', async () => {
    const w = await walkIn(env, f.owner.auth).send({ areaId: f.area.id, sportId: f.football.id, startsAt: ist(dayAhead(12), '15:00'), durationMinutes: 60, customerName: 'Dharshini', customerPhone: '9876500001', paymentMethod: 'unpaid' }).expect(201);
    const id = w.body.bookingId;
    await request(env.app).post(`/api/owner/bookings/${id}/payments`).set(f.owner.auth).send({ amount: 500, mode: 'upi' }).expect(201);
    let { ledger } = await history('walkin:+919876500001');
    expect(ledger.map((e: any) => [e.kind, e.label, e.debit, e.credit])).toEqual([['booked', `Booking ${ledger[0].reference}`, 800, 0], ['received', 'Payment received', 0, 500]]);
    expect(ledger[1].detail).toMatch(/^UPI/); expect(balance(ledger)).toBe(-300); // ₹300 still to be paid
    await request(env.app).post(`/api/owner/bookings/${id}/payments`).set(f.owner.auth).send({ amount: 200, discount: 100, mode: 'cash' }).expect(201);
    ({ ledger } = await history('walkin:+919876500001'));
    expect(balance(ledger)).toBe(0); expect(ledger.some((e: any) => e.kind === 'discount' && e.credit === 100)).toBe(true);
  });
});
