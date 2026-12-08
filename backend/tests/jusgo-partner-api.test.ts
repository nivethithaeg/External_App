import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, ist, pay, registerUser, setup, startBooking, type TestEnv } from './helpers.js';
import { pollJusgoChanges, reconcileJusgoAvailability } from '../src/lib/jusgoBookings.js';
import { retryJusgoChanges, sendJusgoAnswers } from '../src/lib/jusgoChanges.js';
import { pushJusgoCatalog, sendToJusgo } from '../src/lib/jusgoSend.js';

const dayAhead = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
let env: TestEnv; let admin: any; let n = 0; let court = 0;
beforeAll(async () => { env = await setup({ JUSGO_WEBHOOK_SECRET: 'whsec_test' }); admin = await createAdmin(env); });
beforeEach(() => { env.jusgo.calls.length = 0; env.jusgo.appliedResults.length = 0; });

/** an approved venue whose area is paired with a JusGo court */
async function paired() {
  const f: any = await createApprovedVenue(env, admin); f.court = `pa-${++court}`;
  await env.db.query('INSERT INTO jusgo_area_links (jusgo_court_id, area_id) VALUES ($1,$2)', [f.court, f.area.id]);
  return f;
}
const row = async (id: string) => (await env.db.query('SELECT * FROM jusgo_sent_bookings WHERE booking_id=$1', [id])).rows[0];
const status = async (id: string) => (await env.db.query('SELECT status FROM bookings WHERE id=$1', [id])).rows[0].status;
const due = () => env.db.query(`UPDATE jusgo_sent_bookings SET next_try_at=now() - interval '1 minute'`);
const last = () => env.jusgo.own.at(-1);
const change = (type: string, f: any, extra: Record<string, unknown> = {}): any => ({
  eventId: `x-${++n}`, type, entityId: 'e', playingAreaId: f.court, externalPlayingAreaId: f.area?.id ?? null, externalVenueId: f.venue?.id ?? null, changedFields: [], previousValues: {}, newValues: {}, booking: null, ...extra });
async function booked(f: any, day: string, time: string) {
  const c = await registerUser(env, 'customer');
  const r = await startBooking(env, c, f, ist(day, time), 60);
  const id = r.booking.body.bookingId as string;
  expect((await pay(env, c, id, r.booking.body.order.id)).status).toBe(200);
  await sendToJusgo(env.ctx);
  return { c, id, jid: last().id as string };
}
const ours = (b: { id: string; jid: string }, f: any, extra: Record<string, unknown> = {}) => ({ id: b.jid, playing_area_id: f.court, status: 'CONFIRMED', is_yours: true, external_reference: b.id, ...extra });

describe('PlaynX bookings on JusGo (hold, confirm, cancel)', () => {
  it('holds the slot before payment, confirms it after, and cancels it when the customer cancels; the feed never sends it', async () => {
    const f = await paired(); const day = dayAhead(5); const c = await registerUser(env, 'customer');
    const r = await startBooking(env, c, f, ist(day, '10:00'), 60); const id = r.booking.body.bookingId;
    expect(last()).toMatchObject({ playingAreaId: f.court, hold: true, status: 'HELD', externalReference: id, currency: 'INR', totalPrice: 800 });
    await sendToJusgo(env.ctx); expect(last().status).toBe('HELD'); // not paid yet
    await pay(env, c, id, r.booking.body.order.id); await sendToJusgo(env.ctx);
    expect(last().status).toBe('CONFIRMED'); expect((await row(id)).state).toBe('confirmed');
    const key = (await request(env.app).post('/api/owner/sync-key').set(f.owner.auth).expect(201)).body.key;
    const feed = (await request(env.app).get('/api/playnx/bookings').set({ Authorization: `Bearer ${key}` })).body.bookings;
    expect(feed.map((x: any) => x.id)).not.toContain(id);
    await request(env.app).post(`/api/bookings/${id}/cancel`).set(c.auth).send({}).expect(200);
    await sendToJusgo(env.ctx); expect(last().status).toBe('CANCELLED'); expect((await row(id)).state).toBe('closed');
    const calls = env.jusgo.calls.length; await sendToJusgo(env.ctx); expect(env.jusgo.calls.length).toBe(calls); // nothing more to say
  });

  it('a booking with a coupon tells JusGo the price, the coupon and the total; one without says only where it was booked', async () => {
    const f = await paired(); const day = dayAhead(4); const c = await registerUser(env, 'customer');
    await request(env.app).post('/api/owner/coupons').set(f.owner.auth).send({ code: 'JUSGO10', venueId: f.venue.id, discountType: 'percent', value: 10, validTo: new Date(Date.now() + 86400000 * 5).toISOString() }).expect(201);
    await startBooking(env, c, f, ist(day, '10:00'), 60, 'JUSGO10');
    expect(last()).toMatchObject({ hold: true, totalPrice: 720 });
    expect(last().description).toMatch(/^Booked on PlaynX PX-\w+ · Price ₹800 · Coupon JUSGO10 -₹80 · Total ₹720$/);
    await startBooking(env, c, f, ist(day, '12:00'), 60);
    expect(last().description).toMatch(/^Booked on PlaynX PX-\w+$/);
  });

  it('a slot sold on JusGo is refused before anything is charged', async () => {
    const f = await paired(); const day = dayAhead(5); const c = await registerUser(env, 'customer');
    env.jusgo.busy.set(f.court, [{ start: ist(day, '10:00'), end: ist(day, '11:00') }]);
    const orders = (await env.db.query('SELECT count(*)::int AS n FROM payments')).rows[0].n;
    const r = await startBooking(env, c, f, ist(day, '10:00'), 60);
    expect(r.booking.status).toBe(409); expect(r.booking.body.error.code).toBe('slot_unavailable');
    expect((await env.db.query('SELECT count(*)::int AS n FROM payments')).rows[0].n).toBe(orders);
    expect((await env.db.query(`SELECT status FROM bookings WHERE customer_id=$1`, [c.id])).rows).toEqual([{ status: 'expired' }]);
  });

  it('an unpaid booking lets go of its hold, and the customer can try the same slot again at once', async () => {
    const f = await paired(); const day = dayAhead(5); const c = await registerUser(env, 'customer');
    await startBooking(env, c, f, ist(day, '10:00'), 60); const first = last();
    const again = await startBooking(env, c, f, ist(day, '10:00'), 60);
    expect(again.booking.status).toBe(201); expect(first.status).toBe('CANCELLED'); expect(last()).toMatchObject({ status: 'HELD' }); expect(last().id).not.toBe(first.id);
  });

  it('JusGo not answering never stops a sale: the same requestId is sent again later', async () => {
    const f = await paired(); const day = dayAhead(5); const c = await registerUser(env, 'customer'); const before = env.jusgo.own.length;
    env.jusgo.failNext = 'book';
    const r = await startBooking(env, c, f, ist(day, '10:00'), 60); const id = r.booking.body.bookingId;
    expect(r.booking.status).toBe(201); expect(env.jusgo.own.length).toBe(before);
    const requestId = (await row(id)).request_id;
    await pay(env, c, id, r.booking.body.order.id); await due(); await sendToJusgo(env.ctx);
    expect(last()).toMatchObject({ requestId, status: 'CONFIRMED', externalReference: id });
    expect(last().paymentDetails).toMatchObject({ status: 'PAID', amountPaid: 800 });
  });

  it('a hold that ran out is booked again with a new requestId; if the slot is gone the customer is refunded in full', async () => {
    const f = await paired(); const day = dayAhead(5); const c = await registerUser(env, 'customer');
    const r = await startBooking(env, c, f, ist(day, '10:00'), 60); const hold = last(); hold.status = 'EXPIRED';
    await pay(env, c, r.booking.body.bookingId, r.booking.body.order.id); await sendToJusgo(env.ctx);
    expect(last().status).toBe('CONFIRMED'); expect(last().requestId).not.toBe(hold.requestId);

    const c2 = await registerUser(env, 'customer'); const r2 = await startBooking(env, c2, f, ist(day, '14:00'), 60); last().status = 'EXPIRED';
    env.jusgo.busy.set(f.court, [{ start: ist(day, '14:00'), end: ist(day, '15:00') }]);
    const refunds = env.gatewayCalls.refunds.length;
    await pay(env, c2, r2.booking.body.bookingId, r2.booking.body.order.id); await sendToJusgo(env.ctx);
    expect(await status(r2.booking.body.bookingId)).toBe('cancelled'); expect(env.gatewayCalls.refunds.length).toBe(refunds + 1);
  });

  it('never refunds because of its own copy on JusGo', async () => {
    const f = await paired(); const day = dayAhead(5); const c = await registerUser(env, 'customer');
    const r = await startBooking(env, c, f, ist(day, '10:00'), 60); const id = r.booking.body.bookingId; last().status = 'EXPIRED';
    env.jusgo.own.push({ id: 'copy', playingAreaId: f.court, start: ist(day, '10:00'), end: ist(day, '11:00'), status: 'CONFIRMED', externalReference: id });
    await pay(env, c, id, r.booking.body.order.id); await sendToJusgo(env.ctx);
    expect(await status(id)).toBe('confirmed'); expect(await row(id)).toMatchObject({ jusgo_booking_id: 'copy', state: 'confirmed' });
  });

  it('a rescheduled booking is cancelled on JusGo and booked again; the old one being cancelled there changes nothing here', async () => {
    const f = await paired(); const day = dayAhead(5); const b = await booked(f, day, '10:00');
    await request(env.app).post(`/api/bookings/${b.id}/reschedule`).set(b.c.auth).send({ startsAt: ist(day, '14:00') }).expect(200);
    await sendToJusgo(env.ctx);
    expect(env.jusgo.own.find((x) => x.id === b.jid).status).toBe('CANCELLED');
    expect(last()).toMatchObject({ status: 'CONFIRMED', start: new Date(ist(day, '14:00')).toISOString() });
    env.jusgo.pending.push(change('booking.cancelled', f, { changedFields: ['status'], booking: ours(b, f, { status: 'CANCELLED' }) }));
    await pollJusgoChanges(env.ctx); expect(await status(b.id)).toBe('confirmed');
  });
});

describe('what the owner does on JusGo with a PlaynX booking', () => {
  it('moves it: the booking moves here, the customer is told, and nothing is sent back', async () => {
    const f = await paired(); const day = dayAhead(6); const b = await booked(f, day, '10:00');
    env.jusgo.pending.push(change('booking.updated', f, { changedFields: ['start', 'end'], booking: ours(b, f, { start: ist(day, '16:00'), end: ist(day, '17:00') }) }));
    await pollJusgoChanges(env.ctx);
    const s = (await env.db.query('SELECT lower(during) AS s FROM bookings WHERE id=$1', [b.id])).rows[0].s;
    expect(new Date(s).toISOString()).toBe(new Date(ist(day, '16:00')).toISOString());
    expect((await env.db.query(`SELECT 1 FROM notifications WHERE user_id=$1 AND title='The venue moved your booking'`, [b.c.id])).rows.length).toBe(1);
    const own = env.jusgo.own.length; await sendToJusgo(env.ctx); expect(env.jusgo.own.length).toBe(own); expect(env.jusgo.calls).not.toContain(`cancel:${b.jid}`);
  });

  it('a move onto a taken slot is refused, the owner told, and JusGo answered "failed"', async () => {
    const f = await paired(); const day = dayAhead(6); const b = await booked(f, day, '10:00'); await booked(f, day, '12:00');
    env.jusgo.pending.push(change('booking.updated', f, { changedFields: ['start', 'end'], booking: ours(b, f, { start: ist(day, '12:00'), end: ist(day, '13:00') }) }));
    const id = env.jusgo.pending[0].eventId; await pollJusgoChanges(env.ctx); await sendJusgoAnswers(env.ctx);
    expect(env.jusgo.appliedResults).toContainEqual(expect.objectContaining({ eventId: id, status: 'failed' }));
  });

  it('keeps corrected customer details, price and payment, tells both about the price, and charges nothing', async () => {
    const f = await paired(); const day = dayAhead(6); const b = await booked(f, day, '10:00'); const refunds = env.gatewayCalls.refunds.length;
    env.jusgo.pending.push(change('booking.updated', f, { changedFields: ['customer_mobile', 'total_price', 'payment'], newValues: { customer_mobile: '+919812345678', total_price: 700, payment: { status: 'PAID' } }, booking: ours(b, f) }));
    await pollJusgoChanges(env.ctx);
    const d = (await env.db.query('SELECT customer_mobile, total_price::float8 AS p, payment FROM jusgo_booking_details WHERE booking_id=$1', [b.id])).rows[0];
    expect(d).toEqual({ customer_mobile: '+919812345678', p: 700, payment: { status: 'PAID' } });
    expect((await env.db.query('SELECT total::float8 AS t FROM bookings WHERE id=$1', [b.id])).rows[0].t).toBe(800);
    expect((await env.db.query(`SELECT user_id FROM notifications WHERE body LIKE '%is now ₹700%'`)).rows.map((x: any) => x.user_id).sort()).toEqual([b.c.id, f.owner.id].sort());
    expect(env.gatewayCalls.refunds.length).toBe(refunds);
  });

  it('cancelled, then deleted on JusGo: refunded and gone from the lists; a cancellation taken back keeps the slot closed', async () => {
    const f = await paired(); const day = dayAhead(6); const b = await booked(f, day, '10:00');
    const span = { start: ist(day, '10:00'), end: ist(day, '11:00') };
    env.jusgo.pending.push(change('booking.cancelled', f, { changedFields: ['status'], booking: ours(b, f, { status: 'CANCELLED', ...span }) }));
    await pollJusgoChanges(env.ctx); expect(await status(b.id)).toBe('cancelled');
    env.jusgo.pending.push(change('booking.confirmed', f, { changedFields: ['status'], previousValues: { status: 'CANCELLED' }, booking: ours(b, f, span) }));
    await pollJusgoChanges(env.ctx);
    const blocks = () => env.db.query(`SELECT 1 FROM bookings WHERE area_id=$1 AND status='blocked'`, [f.area.id]);
    expect((await blocks()).rows.length).toBe(1);
    expect((await env.db.query(`SELECT 1 FROM notifications WHERE user_id=$1 AND title='Cancellation undone on JusGo'`, [f.owner.id])).rows.length).toBe(1);
    env.jusgo.pending.push(change('booking.cancelled', f, { changedFields: ['status'], booking: ours(b, f, { status: 'CANCELLED', ...span }) }), change('booking.deleted', f, { changedFields: ['deleted_at'], booking: ours(b, f, { status: 'CANCELLED' }) }));
    await pollJusgoChanges(env.ctx);
    expect((await blocks()).rows.length).toBe(0);
    expect((await env.db.query('SELECT deleted_at FROM bookings WHERE id=$1', [b.id])).rows[0].deleted_at).not.toBeNull();
  });
});

describe('changes: answered, tried again', () => {
  it('tells JusGo applied or failed with a reason, and sends again when the call fails', async () => {
    const f = await paired();
    const ok = change('venue.updated', f, { changedFields: ['description'], newValues: { description: 'New' } });
    const bad = change('playing_area.updated', { court: 'nowhere' }, { changedFields: ['name'], newValues: { name: 'X' } });
    env.jusgo.pending.push(ok, bad); await pollJusgoChanges(env.ctx);
    env.jusgo.failNext = 'applied'; await expect(sendJusgoAnswers(env.ctx)).rejects.toThrow();
    await env.db.query('UPDATE jusgo_applied_queue SET next_try_at=now()'); await sendJusgoAnswers(env.ctx);
    expect(env.jusgo.appliedResults).toContainEqual({ eventId: ok.eventId, status: 'applied' });
    expect(env.jusgo.appliedResults).toContainEqual({ eventId: bad.eventId, status: 'failed', message: expect.stringMatching(/not connected/) });
    expect(await sendJusgoAnswers(env.ctx)).toBe(0);
  });

  it('a change that cannot be saved is kept, tried again and then answered applied; the webhook still answers 200, and so does its ping', async () => {
    const f = await paired(); const real = env.jusgo.pricing; env.jusgo.pricing = async () => { throw new Error('down'); };
    const send = (body: string) => { const ts = String(Math.floor(Date.now() / 1000));
      return request(env.app).post('/api/webhooks/jusgo').set({ 'Content-Type': 'application/json', 'X-JusGo-Timestamp': ts, 'X-JusGo-Signature': 'v1=' + crypto.createHmac('sha256', 'whsec_test').update(`${ts}.${body}`).digest('hex') }).send(body); };
    await send(JSON.stringify({ id: 'wh-p', type: 'pricing.updated', data: { playing_area_id: f.court, external_playing_area_id: f.area.id, changed_fields: ['price_per_hour'] } })).expect(200);
    await send(JSON.stringify({ id: 'wh-ping', type: 'ping', data: {} })).expect(200);
    expect((await env.db.query(`SELECT 1 FROM jusgo_failed_changes WHERE event_id='wh-p'`)).rows.length).toBe(1);
    env.jusgo.pricing = async () => ({ pricing: { pricePerHour: 950 } });
    await env.db.query('UPDATE jusgo_failed_changes SET next_try_at=now()'); await retryJusgoChanges(env.ctx); env.jusgo.pricing = real;
    expect((await env.db.query(`SELECT 1 FROM jusgo_failed_changes`)).rows.length).toBe(0);
    expect((await env.db.query('SELECT price_per_hour::float8 AS p FROM pricing_rules WHERE area_id=$1', [f.area.id])).rows).toEqual([{ p: 950 }]);
    await sendJusgoAnswers(env.ctx); expect(env.jusgo.appliedResults).toContainEqual({ eventId: 'wh-p', status: 'applied' });
  });
});

describe('details', () => {
  it('a court added in JusGo is added here, not sold until JusGo connects it', async () => {
    const f = await paired();
    env.jusgo.pending.push(change('playing_area.created', { court: 'pa-new', venue: f.venue }, { changedFields: ['name', 'sport_types'], newValues: { name: 'Turf 3', sport_types: ['football'] } }));
    await pollJusgoChanges(env.ctx);
    const area = async () => (await env.db.query(`SELECT id, is_active FROM playing_areas WHERE venue_id=$1 AND name='Turf 3'`, [f.venue.id])).rows;
    expect(await area()).toEqual([expect.objectContaining({ is_active: false })]);
    const id = (await area())[0].id;
    env.jusgo.pending.push(change('playing_area.updated', { court: 'pa-new', area: { id } }, { changedFields: ['is_active'], newValues: { is_active: true } }));
    await pollJusgoChanges(env.ctx); expect(await area()).toEqual([{ id, is_active: true }]);
  });

  it('special days of the venue and of the court count together, the court first; contact and court details follow', async () => {
    const f = await paired();
    env.jusgo.pending.push(
      change('venue.updated', f, { changedFields: ['hour_exceptions', 'contact', 'country_code', 'sports'], newValues: { hour_exceptions: [{ date: '2027-01-26', closed: true }, { date: '2027-01-27', closed: true }], contact: { name: 'Ravi', phone: '+919000000001', email: 'r@x.in' }, country_code: 'IN', sports: ['football', 'cricket', 'tennis'] } }),
      change('playing_area.updated', f, { changedFields: ['hour_exceptions', 'description', 'slot_configuration'], newValues: { hour_exceptions: [{ date: '2027-01-27', closed: false, open_time: '10:00', close_time: '00:00' }], description: 'Floodlit', slot_configuration: { buffer_minutes: 10 } } }));
    await pollJusgoChanges(env.ctx);
    expect((await env.db.query(`SELECT exception_date::text AS d, closed, close_time::text AS c FROM playing_area_hour_exceptions WHERE playing_area_id=$1 ORDER BY 1`, [f.area.id])).rows)
      .toEqual([{ d: '2027-01-26', closed: true, c: null }, { d: '2027-01-27', closed: false, c: '23:59:00' }]);
    expect((await env.db.query('SELECT contact_name, contact_phone, contact_email, country FROM venues WHERE id=$1', [f.venue.id])).rows[0]).toEqual({ contact_name: 'Ravi', contact_phone: '+919000000001', contact_email: 'r@x.in', country: 'India' });
    expect((await env.db.query('SELECT description, buffer_minutes FROM playing_areas WHERE id=$1', [f.area.id])).rows[0]).toEqual({ description: 'Floodlit', buffer_minutes: 10 });
    const sports = async () => (await env.db.query('SELECT count(*)::int AS n FROM venue_sports WHERE venue_id=$1', [f.venue.id])).rows[0].n;
    const with3 = await sports();
    env.jusgo.pending.push(change('venue.updated', f, { changedFields: ['contact', 'sports'], newValues: { contact: null, sports: ['football', 'cricket'] } })); await pollJusgoChanges(env.ctx);
    expect((await env.db.query('SELECT contact_name FROM venues WHERE id=$1', [f.venue.id])).rows[0].contact_name).toBeNull();
    expect(await sports()).toBe(with3 - 1);
  });

  it('slots are checked with JusGo as they are shown', async () => {
    const f = await paired(); const day = dayAhead(7);
    env.jusgo.busy.set(f.court, [{ start: ist(day, '18:00'), end: ist(day, '19:00') }]);
    const slots = (await request(env.app).get(`/api/areas/${f.area.id}/slots`).query({ date: day, sportId: f.football.id }).expect(200)).body.slots;
    expect(slots.find((s: any) => s.startsAt === new Date(ist(day, '18:00')).toISOString())).toMatchObject({ available: false, reason: 'blocked' });
  });

  it('the list of venues goes to JusGo when it changed, and courts JusGo paired are remembered', async () => {
    const f = await paired(); await env.db.query('DELETE FROM jusgo_area_links WHERE area_id=$1', [f.area.id]);
    await request(env.app).post('/api/owner/sync-key').set(f.owner.auth).expect(201);
    expect(await pushJusgoCatalog(env.ctx)).toBe(true); expect(await pushJusgoCatalog(env.ctx)).toBe(false);
    expect(env.jusgo.sentCatalog).toContainEqual(expect.objectContaining({ id: f.venue.id, playingAreas: [expect.objectContaining({ id: f.area.id, name: 'Turf A' })] }));
    env.jusgo.catalog.venues = [{ id: 'v', externalId: f.venue.id, name: 'Green Arena', playingAreas: [{ id: 'pa-real', externalId: f.area.id, name: 'Turf A' }] }];
    await reconcileJusgoAvailability(env.ctx); env.jusgo.catalog.venues = [];
    expect((await env.db.query('SELECT jusgo_court_id AS c FROM jusgo_area_links WHERE area_id=$1', [f.area.id])).rows).toEqual([{ c: 'pa-real' }]);
    expect((await request(env.app).get('/api/playnx/status').expect(200)).body.jusgo.shared).toMatchObject({ venues: 1, venuesPaired: 1, courts: 1, courtsPaired: 1, courtsWithUnknownId: 0, courtsPriced: 0 });
    const list = (await request(env.app).get('/api/playnx/playing-areas').expect(200)).body.playingAreas;
    expect(list).toContainEqual(expect.objectContaining({ id: f.area.id, venueId: f.venue.id }));
  });
});
