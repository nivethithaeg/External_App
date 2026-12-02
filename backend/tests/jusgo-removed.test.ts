import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { registerUser, setup, type TestEnv } from './helpers.js';

describe('JusGo: sign-up, webhook, partner feed and the JusGo -> PlaynX tables', () => {
  let env: TestEnv;
  beforeAll(async () => { env = await setup(); });

  it('the JusGo sign-up, its webhook and the partner feed with an owner key stay', async () => {
    expect((await request(env.app).post('/api/auth/jusgo-link').send({ email: 'a@b.co' })).status).toBe(400); // still there: asks for the Owner ID
    expect((await request(env.app).get('/api/playnx/venues')).status).toBe(200);
    expect((await request(env.app).get('/api/playnx/bookings')).status).toBe(200);
    expect((await request(env.app).get('/api/playnx/status')).status).toBe(200); // whether changes made in JusGo reach PlaynX (no secrets)
    const o = await registerUser(env, 'owner');
    expect((await request(env.app).get('/api/owner/sync-key').set(o.auth)).status).toBe(200);
    expect((await request(env.app).post('/api/webhooks/jusgo').set('Content-Type', 'application/json').send('{}')).status).toBe(401); // still there: signature checked
  });

  it('has the JusGo -> PlaynX tables again, and renames still work', async () => {
    const tables = (await env.db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN
      ('jusgo_slot_blocks','jusgo_area_links')`)).rows;
    expect(tables.map((t: any) => t.table_name).sort()).toEqual(['jusgo_area_links', 'jusgo_slot_blocks']);
    const cols = (await env.db.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' AND
      (table_name='name_changes' AND column_name='changed_from')`)).rows;
    expect(cols).toEqual([{ table_name: 'name_changes', column_name: 'changed_from' }]);
    // names_spread no longer points at a dropped table: renaming a user, venue and playing area works and is recorded
    const owner = (await env.db.query(`INSERT INTO users (email, password_hash, full_name, role) VALUES ('rn@x.co','x','Old Owner','owner') RETURNING id`)).rows[0];
    const venue = (await env.db.query(`INSERT INTO venues (owner_id, name, address, city) VALUES ($1,'Old Venue','1 Road','Chennai') RETURNING id`, [owner.id])).rows[0];
    const area = (await env.db.query(`INSERT INTO playing_areas (venue_id, name) VALUES ($1,'Old Court') RETURNING id`, [venue.id])).rows[0];
    await env.db.query(`UPDATE users SET full_name='New Owner' WHERE id=$1`, [owner.id]);
    await env.db.query(`UPDATE venues SET name='New Venue' WHERE id=$1`, [venue.id]);
    await env.db.query(`UPDATE playing_areas SET name='New Court' WHERE id=$1`, [area.id]);
    expect((await env.db.query('SELECT venue_name FROM playing_areas WHERE id=$1', [area.id])).rows[0].venue_name).toBe('New Venue');
    expect((await env.db.query('SELECT entity, new_name FROM name_changes WHERE venue_id=$1 ORDER BY changed_at, entity DESC', [venue.id])).rows)
      .toEqual([{ entity: 'venue', new_name: 'New Venue' }, { entity: 'playing_area', new_name: 'New Court' }]);
  });
});
