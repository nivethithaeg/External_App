// Copies every file from Supabase Storage to S3, then (with --update-db) points stored photo links at S3.
//   npm run copy:s3                 copy files only (safe to run again: files already in S3 are skipped)
//   npm run copy:s3 -- --update-db  copy, then rewrite Supabase photo URLs in the database to S3 URLs
// Public bucket → s3://<S3_BUCKET>/media/<path>; private bucket → s3://<S3_BUCKET>/private/<path> (bytes copied as they are,
// so encrypted documents stay encrypted and their database keys do not change).
import { createClient } from '@supabase/supabase-js';
import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { loadConfig } from '../src/config.js';
import { createPgDb } from '../src/db.js';
import { S3_MEDIA, S3_PRIVATE, s3ClientOf, s3PublicBase } from '../src/lib/storage.js';

const cfg = loadConfig();
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'S3_BUCKET'] as const) if (!cfg[k]) { console.error(`Missing ${k} in backend/.env`); process.exit(1); }
const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const s3 = s3ClientOf(cfg), Bucket = cfg.S3_BUCKET;

async function list(bucket: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 1000, offset });
    if (error) throw new Error(`${bucket}/${prefix}: ${error.message}`);
    for (const f of data) {
      const key = prefix ? `${prefix}/${f.name}` : f.name;
      if (!f.metadata) out.push(...await list(bucket, key)); else out.push(key); // folders have no metadata
    }
    if (data.length < 1000) return out;
  }
}
const exists = (Key: string) => s3.send(new HeadObjectCommand({ Bucket, Key })).then(() => true, (e) => { if (e?.$metadata?.httpStatusCode === 404) return false; throw e; });

let copied = 0, skipped = 0, failed = 0;
for (const [from, prefix] of [[cfg.SUPABASE_BUCKET, S3_MEDIA], [cfg.SUPABASE_PRIVATE_BUCKET, S3_PRIVATE]] as const) {
  const files = await list(from);
  console.log(`${from}: ${files.length} files → s3://${Bucket}/${prefix}`);
  for (const path of files) {
    const Key = prefix + path;
    try {
      if (await exists(Key)) { skipped++; continue; }
      const { data, error } = await sb.storage.from(from).download(path);
      if (error || !data) throw new Error(error?.message ?? 'empty download');
      await s3.send(new PutObjectCommand({ Bucket, Key, Body: Buffer.from(await data.arrayBuffer()), ContentType: data.type || undefined,
        ...(prefix === S3_MEDIA ? { CacheControl: 'public, max-age=31536000, immutable' } : {}) }));
      copied++;
    } catch (e) { failed++; console.error(`  ✗ ${from}/${path}: ${(e as Error).message}`); }
  }
}
console.log(`Files: ${copied} copied, ${skipped} already in S3, ${failed} failed`);
if (failed) { console.error('Some files failed; the database was not changed. Run again.'); process.exit(1); }

if (process.argv.includes('--update-db')) {
  const oldBase = `${cfg.SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/public/${cfg.SUPABASE_BUCKET}/`;
  const newBase = s3PublicBase(Bucket, cfg.AWS_REGION) + S3_MEDIA;
  const db = createPgDb(cfg.DATABASE_URL, cfg.DATABASE_SSL === 'true');
  for (const [table, col] of [['venue_images', 'url'], ['customer_profiles', 'avatar_url'], ['banners', 'image_url']] as const) {
    const r = await db.query(`UPDATE ${table} SET ${col} = $2 || substr(${col}, length($1) + 1) WHERE ${col} LIKE $1 || '%'`, [oldBase, newBase]);
    console.log(`${table}.${col}: ${r.rowCount} links now point to S3`);
  }
  await db.close();
}
