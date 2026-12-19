import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAdmin, createApprovedVenue, registerUser, setup } from './helpers.js';
import { exportAccounts, importAccounts } from '../src/lib/accountTransfer.js';

describe('moving accounts with their venues to another database (scripts/export-accounts.ts, import-accounts.ts)', () => {
  it('copies the owner, the customer, the venue and its playing areas; a trial run writes nothing; a second import is refused', async () => {
    const from = await setup(); const to = await setup();
    const f = await createApprovedVenue(from, await createAdmin(from));
    const ownerEmail = (await from.db.query('SELECT email FROM users WHERE id=$1', [f.owner.id])).rows[0].email as string;
    const c = await registerUser(from, 'customer');
    // the photo is a public URL, the documents are private keys in the (encrypted) storage
    const dump = await exportAccounts(from.db, [ownerEmail, c.email], async (ref, kind) => kind === 'public'
      ? { data: Buffer.from('photo bytes'), contentType: 'image/png' } : from.ctx.storage.getPrivate(ref.replace(/^private:/, '')));
    expect(dump.tables.users).toHaveLength(2); expect(dump.tables.venues).toHaveLength(1); expect(dump.tables.playing_areas).toHaveLength(1);
    expect(Object.keys(dump.files).length).toBeGreaterThanOrEqual(3); // the photo and the two venue documents
    await expect(exportAccounts(from.db, ['nobody@test.dev'], async () => null)).rejects.toThrow(/Not in this database/);

    const json = JSON.parse(JSON.stringify(dump)); // as written to and read from the file
    const filesBefore = to.privateFiles.size; // the test storage is shared by both databases
    const trial = await importAccounts(to.db, to.ctx.storage, json, false);
    expect(trial.applied).toBe(false); expect(trial.counts.venues).toBe(1);
    expect((await to.db.query('SELECT count(*)::int n FROM users WHERE id=$1', [f.owner.id])).rows[0].n).toBe(0); // rolled back
    expect(to.privateFiles.size).toBe(filesBefore); // nothing uploaded

    const done = await importAccounts(to.db, to.ctx.storage, json, true);
    expect(done.counts).toMatchObject({ users: 2, venues: 1, playing_areas: 1 });
    // the owner logs in on the new server with the same password and sees the venue and its area, with its sports and prices
    const login = await request(to.app).post('/api/auth/login').send({ email: ownerEmail, password: 'Passw0rdTest' }).expect(200);
    const auth = { Authorization: `Bearer ${login.body.token}` };
    const v = (await request(to.app).get(`/api/owner/venues/${f.venue.id}`).set(auth).expect(200)).body;
    const areas = (v.areas ?? v.venue?.areas) as any[];
    expect(areas.map((a) => a.name)).toEqual(['Turf A']); expect(areas[0].sport_ids.length).toBe(2);
    expect((await to.db.query('SELECT count(*)::int n FROM pricing_rules WHERE area_id=$1', [f.area.id])).rows[0].n).toBeGreaterThan(0);
    // documents are stored again in the new storage, readable there
    expect(to.privateFiles.size).toBe(filesBefore + 2);
    const doc = (await to.db.query(`SELECT url FROM venue_documents WHERE venue_id=$1 LIMIT 1`, [f.venue.id])).rows[0].url as string;
    const old = (await from.db.query(`SELECT url FROM venue_documents WHERE venue_id=$1 LIMIT 1`, [f.venue.id])).rows[0].url as string;
    expect(doc).not.toBe(old); // stored again, under a new key
    expect(String((await to.ctx.storage.getPrivate(doc.replace(/^private:/, ''))).data)).toMatch(/%PDF/);
    await request(to.app).post('/api/auth/login').send({ email: c.email, password: 'Passw0rdTest' }).expect(200);
    expect((await to.db.query('SELECT count(*)::int n FROM bookings')).rows[0].n).toBe(0); // no bookings come along

    await expect(importAccounts(to.db, to.ctx.storage, json, true)).rejects.toThrow(/Already on this server/);
  });
});
