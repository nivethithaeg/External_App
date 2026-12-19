// Export accounts from the LOCAL database (npm run dev:local, ./.pglite) to one JSON file, for scripts/import-accounts.ts on another
// server: each account with its profile, documents, and every venue it owns with playing areas, sports, hours, prices and photos.
// No bookings, payments, wallet or notifications (see src/lib/accountTransfer.ts).
//
//   Stop the local API first (the embedded database allows one program at a time), then, in backend/:
//   npx tsx scripts/export-accounts.ts <out.json> <email> [<email> ...]
//
// The file holds password hashes, phone numbers and documents: keep it private, never commit it, delete it after the import.
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { exportAccounts } from '../src/lib/accountTransfer.js';

const [out, ...emails] = process.argv.slice(2);
if (!out || !emails.length) { console.error('usage: npx tsx scripts/export-accounts.ts <out.json> <email> [<email> ...]'); process.exit(1); }
const pg = new PGlite(process.env.PGLITE_DIR ?? './.pglite', { extensions: { btree_gist } });
const db = { async query(text: string, params?: unknown[]) { const r = await pg.query(text, params); return { rows: r.rows as any[], rowCount: r.rows.length }; } };
const TYPE: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm' };
// local storage (dev-local): photos are served from ./uploads (…/uploads/<path>), documents are kept unencrypted in ./private-uploads
const readFile = async (ref: string, kind: 'public' | 'private') => {
  const rel = kind === 'public' ? /\/uploads\/(.+)$/.exec(ref)?.[1] : ref.replace(/^(private|key):/, '');
  if (!rel) return null;
  const file = path.resolve(kind === 'public' ? 'uploads' : 'private-uploads', decodeURIComponent(rel));
  if (!fs.existsSync(file)) { console.warn('file not found, left out:', ref); return null; }
  return { data: fs.readFileSync(file), contentType: TYPE[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream' };
};
try {
  const dump = await exportAccounts(db, emails, readFile);
  fs.writeFileSync(out, JSON.stringify(dump));
  console.log(`Exported to ${out}:`);
  for (const [t, rows] of Object.entries(dump.tables)) if (rows.length) console.log(`  ${t}: ${rows.length}`);
  console.log(`  files: ${Object.keys(dump.files).length}`);
} catch (e) { console.error((e as Error).message); process.exitCode = 1; }
await pg.close();
