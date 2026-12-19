import type { Db, Queryable } from '../db.js';
import type { Storage } from './storage.js';

/**
 * Moving accounts from one PlaynX database to another (for example from a local test database to the live one), with their venues and
 * playing areas. Used by scripts/export-accounts.ts and scripts/import-accounts.ts.
 *
 * Exported: the user, their customer/owner profile and onboarding, owner documents, every venue they own (not deleted) with its sports,
 * facilities, documents, photos, playing areas, hours, prices and blocks. Not exported: bookings, payments, wallet, notifications, codes.
 */
export interface AccountDump {
  exportedAt: string;
  sports: { id: number; name: string }[];
  tables: Record<string, any[]>;
  /** file contents by the reference stored in the row (a photo URL, a private document key), base64 */
  files: Record<string, { data: string; contentType: string }>;
}

/** reads a stored file: a public photo by its URL, or a private document by its key; null when it is gone */
export type FileReader = (ref: string, kind: 'public' | 'private') => Promise<{ data: Buffer; contentType: string } | null>;

export async function exportAccounts(db: Queryable, emails: string[], readFile: FileReader): Promise<AccountDump> {
  const q = async (s: string, p: unknown[] = []) => (await db.query(s, p)).rows as any[];
  const opt = async (s: string, p: unknown[]) => { try { return await q(s, p); } catch { return []; } }; // a table this database does not have
  const users = await q('SELECT * FROM users WHERE lower(email) = ANY($1)', [emails.map((e) => e.toLowerCase())]);
  const missing = emails.filter((e) => !users.some((u) => String(u.email).toLowerCase() === e.toLowerCase()));
  if (missing.length) throw new Error(`Not in this database: ${missing.join(', ')}`);
  const U = users.map((u) => u.id);
  const venues = await q(`SELECT * FROM venues WHERE owner_id = ANY($1::uuid[]) AND deletion_status IS DISTINCT FROM 'deleted'`, [U]);
  const V = venues.map((v) => v.id);
  const areas = await q(`SELECT * FROM playing_areas WHERE venue_id = ANY($1::uuid[]) AND deletion_status IS DISTINCT FROM 'deleted'`, [V]);
  const A = areas.map((a) => a.id);
  const tables: Record<string, any[]> = {
    users,
    customer_profiles: await opt('SELECT * FROM customer_profiles WHERE user_id = ANY($1::uuid[])', [U]),
    owner_profiles: await opt('SELECT * FROM owner_profiles WHERE user_id = ANY($1::uuid[])', [U]),
    owner_onboarding: await opt('SELECT * FROM owner_onboarding WHERE owner_id = ANY($1::uuid[])', [U]),
    owner_documents: await opt(`SELECT * FROM owner_documents WHERE owner_id = ANY($1::uuid[]) AND status IS DISTINCT FROM 'replaced'`, [U]),
    application_events: await opt('SELECT * FROM application_events WHERE owner_id = ANY($1::uuid[])', [U]),
    venues,
    venue_sports: await opt('SELECT * FROM venue_sports WHERE venue_id = ANY($1::uuid[])', [V]),
    venue_facilities: await opt('SELECT * FROM venue_facilities WHERE venue_id = ANY($1::uuid[])', [V]),
    venue_documents: await opt('SELECT * FROM venue_documents WHERE venue_id = ANY($1::uuid[])', [V]),
    playing_areas: areas,
    playing_area_sports: await opt('SELECT * FROM playing_area_sports WHERE playing_area_id = ANY($1::uuid[])', [A]),
    playing_area_hours: await opt('SELECT * FROM playing_area_hours WHERE playing_area_id = ANY($1::uuid[])', [A]),
    playing_area_hour_exceptions: await opt('SELECT * FROM playing_area_hour_exceptions WHERE playing_area_id = ANY($1::uuid[])', [A]),
    pricing_rules: await opt('SELECT * FROM pricing_rules WHERE area_id = ANY($1::uuid[])', [A]),
    pricing_date_slots: await opt('SELECT * FROM pricing_date_slots WHERE area_id = ANY($1::uuid[])', [A]),
    weekly_blocks: await opt('SELECT * FROM weekly_blocks WHERE area_id = ANY($1::uuid[])', [A]),
    price_adjustments: await opt('SELECT * FROM price_adjustments WHERE venue_id = ANY($1::uuid[])', [V]),
    venue_images: await opt('SELECT * FROM venue_images WHERE venue_id = ANY($1::uuid[]) AND (area_id IS NULL OR area_id = ANY($2::uuid[]))', [V, A]),
  };
  const files: AccountDump['files'] = {};
  const grab = async (ref: string | null | undefined, kind: 'public' | 'private') => {
    if (!ref || files[ref]) return;
    const f = await readFile(ref, kind).catch(() => null);
    if (f) files[ref] = { data: f.data.toString('base64'), contentType: f.contentType };
  };
  for (const i of tables.venue_images) await grab(i.url, 'public');
  for (const d of tables.venue_documents) if (String(d.url ?? '').startsWith('private:')) await grab(d.url, 'private');
  for (const d of tables.owner_documents) await grab(d.storage_key, 'private');
  return { exportedAt: new Date().toISOString(), sports: await q('SELECT id, name FROM sports'), tables, files };
}

const ORDER = ['users', 'customer_profiles', 'owner_profiles', 'owner_onboarding', 'owner_documents', 'application_events', 'venues', 'venue_sports', 'venue_facilities',
  'venue_documents', 'playing_areas', 'playing_area_sports', 'playing_area_hours', 'playing_area_hour_exceptions', 'pricing_rules', 'pricing_date_slots', 'weekly_blocks', 'price_adjustments', 'venue_images'];
/** made with the other server's keys or payment account: set up again on this one */
const CLEAR: Record<string, string[]> = { users: ['totp_secret_enc', 'totp_enabled_at', 'totp_last_step'], owner_profiles: ['gateway_fund_account_id'], owner_onboarding: ['gateway_fund_account_id'] };
/** rows a database trigger makes by itself when a user is added (by their user column) */
const SELF_MADE: Record<string, string> = { owner_profiles: 'user_id', customer_profiles: 'user_id', owner_onboarding: 'owner_id' };
class TrialRollback extends Error {}

/**
 * Writes a dump into this database. Stops (throws) before writing if any account (email, phone or id), venue or playing area is already
 * here, or a sport is missing. Rows keep their ids; sports are matched by name; a reference to a user who is not imported (an admin who
 * reviewed something) is cleared; columns this database does not have are left out. Without `apply` everything is written and then
 * rolled back (a trial run) and no file is uploaded.
 */
export async function importAccounts(db: Db, storage: Storage, dump: AccountDump, apply: boolean) {
  const T = dump.tables;
  const users = T.users ?? [];
  const userIds = new Set<string>(users.map((u) => u.id));
  const clash = (await db.query(
    `SELECT 'email '||email AS what FROM users WHERE lower(email) = ANY($1) UNION ALL SELECT 'phone '||phone FROM users WHERE phone = ANY($2)
     UNION ALL SELECT 'user id '||id FROM users WHERE id = ANY($3::uuid[]) UNION ALL SELECT 'venue '||name FROM venues WHERE id = ANY($4::uuid[])
     UNION ALL SELECT 'playing area '||name FROM playing_areas WHERE id = ANY($5::uuid[])`,
    [users.map((u) => String(u.email).toLowerCase()), users.map((u) => u.phone).filter(Boolean), [...userIds], (T.venues ?? []).map((v) => v.id), (T.playing_areas ?? []).map((a) => a.id)])).rows;
  if (clash.length) throw new Error(`Already on this server, nothing was imported: ${clash.map((c: any) => c.what).join('; ')}`);

  const here = (await db.query('SELECT id, name FROM sports')).rows as { id: number; name: string }[];
  const sportMap = new Map<number, number>();
  for (const s of dump.sports) { const h = here.find((x) => x.name.toLowerCase() === s.name.toLowerCase()); if (h) sportMap.set(s.id, h.id); }
  const used = new Set<number>(['venue_sports', 'playing_area_sports', 'pricing_rules', 'pricing_date_slots'].flatMap((t) => (T[t] ?? []).map((r) => r.sport_id).filter((x) => x != null)));
  const noSport = [...used].filter((id) => !sportMap.has(id));
  if (noSport.length) throw new Error(`Sports missing on this server: ${noSport.map((id) => dump.sports.find((s) => s.id === id)?.name ?? id).join(', ')}`);

  const fileMap = new Map<string, string>();
  const put = async (ref: string | null | undefined, kind: 'public' | 'private', folder: string) => {
    const f = ref ? dump.files[ref] : undefined; if (!ref || !f) return;
    if (!apply) { fileMap.set(ref, kind === 'public' ? `https://trial.invalid/${folder}` : `trial/${folder}`); return; }
    const data = Buffer.from(f.data, 'base64');
    fileMap.set(ref, kind === 'public' ? await storage.upload(folder, '', data, f.contentType) : await storage.putPrivate(folder, data, f.contentType));
  };
  for (const i of T.venue_images ?? []) await put(i.url, 'public', `venues/${i.venue_id}`);
  for (const d of T.venue_documents ?? []) if (String(d.url ?? '').startsWith('private:')) await put(d.url, 'private', `venue-docs/${d.venue_id}`);
  for (const d of T.owner_documents ?? []) await put(d.storage_key, 'private', `owner-docs/${d.owner_id}`);

  const counts: Record<string, number> = {}; const skipped: string[] = [];
  try {
    await db.tx(async (q) => {
      for (const t of ORDER) {
        const rows = T[t] ?? []; if (!rows.length) continue;
        const cols = (await q.query(`SELECT column_name, data_type, is_generated, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`, [t])).rows as any[];
        if (!cols.length) { skipped.push(t); continue; }
        const info = new Map(cols.map((c) => [c.column_name as string, c]));
        const writable = (k: string) => { const c = info.get(k); return !!c && c.is_generated !== 'ALWAYS' && !String(c.column_default ?? '').startsWith('nextval('); };
        const userCols = (await q.query(`SELECT kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON kcu.constraint_name=tc.constraint_name AND kcu.table_schema=tc.table_schema
          JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name=tc.constraint_name WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public' AND tc.table_name=$1 AND ccu.table_name='users'`, [t])).rows.map((r: any) => r.column_name as string);
        for (const raw of rows) {
          const r: Record<string, any> = { ...raw };
          for (const c of CLEAR[t] ?? []) if (c in r) r[c] = null;
          for (const c of userCols) if (r[c] != null && !userIds.has(r[c])) r[c] = null; // someone who is not imported (an admin)
          if (r.sport_id != null) r.sport_id = sportMap.get(r.sport_id);
          if (t === 'venue_images' || t === 'venue_documents') { if (fileMap.has(r.url)) r.url = t === 'venue_documents' ? `private:${fileMap.get(r.url)}` : fileMap.get(r.url); }
          if (t === 'owner_documents' && fileMap.has(r.storage_key)) r.storage_key = fileMap.get(r.storage_key);
          if (t === 'playing_areas') r.parent_area_id = null; // links are set once every area is in
          const own = SELF_MADE[t]; // made by this database itself when the user was added: the copy replaces it
          if (own && r[own] != null) await q.query(`DELETE FROM "${t}" WHERE "${own}"=$1`, [r[own]]);
          const keys = Object.keys(r).filter(writable);
          const vals = keys.map((k) => { const v = r[k]; const ty = info.get(k)!.data_type; return v != null && (ty === 'json' || ty === 'jsonb') ? JSON.stringify(v) : v; });
          await q.query(`INSERT INTO "${t}" (${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, vals);
        }
        counts[t] = rows.length;
      }
      for (const a of T.playing_areas ?? []) if (a.parent_area_id) await q.query('UPDATE playing_areas SET parent_area_id=$2 WHERE id=$1', [a.id, a.parent_area_id]);
      if (!apply) throw new TrialRollback();
    });
  } catch (e) { if (!(e instanceof TrialRollback)) throw e; }
  return { applied: apply, counts, skipped, files: fileMap.size, accounts: users.map((u) => `${u.email} (${u.role})`) };
}
