// Import accounts exported with scripts/export-accounts.ts into THIS server's database (DATABASE_URL in backend/.env) and storage.
// Run it on the server, in backend/:
//
//   npx tsx scripts/import-accounts.ts <file.json>            a trial run: everything is checked and written, then rolled back
//   npx tsx scripts/import-accounts.ts <file.json> --apply    writes for real, and uploads the photos and documents
//
// It stops without writing anything if any of the accounts (email, phone or id), venues or playing areas already exist here, or a
// sport is missing. Two-factor secrets and payout fund accounts are not copied: those owners set them up again (src/lib/accountTransfer.ts).
import fs from 'node:fs';
import { loadConfig } from '../src/config.js';
import { createPgDb } from '../src/db.js';
import { createStorage } from '../src/lib/storage.js';
import { withFileEncryption } from '../src/lib/fileCrypto.js';
import { importAccounts } from '../src/lib/accountTransfer.js';

const [file, flag] = process.argv.slice(2);
if (!file) { console.error('usage: npx tsx scripts/import-accounts.ts <file.json> [--apply]'); process.exit(1); }
const cfg = loadConfig();
if (!cfg.DATABASE_URL) { console.error('DATABASE_URL is not set in backend/.env'); process.exit(1); }
const db = createPgDb(cfg.DATABASE_URL, cfg.DATABASE_SSL === 'true');
const storage = withFileEncryption(createStorage(cfg), cfg.DATA_ENCRYPTION_KEY || cfg.JWT_SECRET, [cfg.JWT_SECRET]); // as the server stores them
try {
  const r = await importAccounts(db, storage, JSON.parse(fs.readFileSync(file, 'utf8')), flag === '--apply');
  console.log(r.applied ? 'Imported:' : 'Trial run OK, everything was rolled back. Run again with --apply to write:');
  for (const [t, n] of Object.entries(r.counts)) console.log(`  ${t}: ${n}`);
  if (r.skipped.length) console.log(`  not on this server, left out: ${r.skipped.join(', ')}`);
  console.log(`  files: ${r.files}${r.applied ? ' uploaded' : ' (uploaded only with --apply)'}`);
  for (const a of r.accounts) console.log(`  account: ${a}`);
  process.exit(0);
} catch (e) { console.error('Nothing was imported:', (e as Error).message); process.exit(1); }
