import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import type { Config } from '../config.js';

export interface Storage {
  /** Public media (venue photos, banners). Returns a public URL. */
  upload(folder: string, filename: string, data: Buffer, contentType: string): Promise<string>;
  /** Sensitive documents (identity, business, venue proofs). Stored privately; returns an opaque key, never a URL. */
  putPrivate(folder: string, data: Buffer, contentType: string): Promise<string>;
  getPrivate(key: string): Promise<{ data: Buffer; contentType: string }>;
  /** removes a private file (for example documents a person asked us to delete) */
  deletePrivate?(key: string): Promise<void>;
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm', 'application/pdf': 'pdf',
};
const TYPE_BY_EXT = Object.fromEntries(Object.entries(EXT).map(([t, e]) => [e, t]));
export const ALLOWED_TYPES = Object.keys(EXT);

/** S3 object key prefixes: photos are public through the bucket policy on media/*, documents stay private. */
export const S3_MEDIA = 'media/', S3_PRIVATE = 'private/';
export const s3PublicBase = (bucket: string, region: string) => `https://${bucket}.s3.${region}.amazonaws.com/`;
export function s3ClientOf(cfg: Pick<Config, 'AWS_REGION' | 'AWS_ACCESS_KEY_ID' | 'AWS_SECRET_ACCESS_KEY'>) {
  return new S3Client({
    region: cfg.AWS_REGION,
    // keys from the environment; without them the SDK's default chain is used (for example an EC2 role)
    ...(cfg.AWS_ACCESS_KEY_ID && cfg.AWS_SECRET_ACCESS_KEY ? { credentials: { accessKeyId: cfg.AWS_ACCESS_KEY_ID, secretAccessKey: cfg.AWS_SECRET_ACCESS_KEY } } : {}),
  });
}

/** Amazon S3 when S3_BUCKET is set, else Supabase Storage when configured, else local disk for development. Private files never get a public URL. */
export function createStorage(cfg: Config, uploadDir = path.resolve('uploads'), privateDir = path.resolve('private-uploads')): Storage {
  const safeName = (ct: string) => `${crypto.randomUUID()}.${EXT[ct] ?? 'bin'}`; // never trust client filenames
  const safeFolder = (f: string) => f.replace(/[^a-zA-Z0-9_/-]/g, '').replace(/\.\./g, '');
  if (cfg.S3_BUCKET) {
    const s3 = s3ClientOf(cfg), Bucket = cfg.S3_BUCKET, base = s3PublicBase(Bucket, cfg.AWS_REGION);
    const privateKey = (key: string) => `${S3_PRIVATE}${safeFolder(path.posix.dirname(key))}/${path.posix.basename(key)}`;
    return {
      async upload(folder, _f, data, contentType) {
        const key = `${S3_MEDIA}${safeFolder(folder)}/${safeName(contentType)}`;
        await s3.send(new PutObjectCommand({ Bucket, Key: key, Body: data, ContentType: contentType, CacheControl: 'public, max-age=31536000, immutable' }));
        return base + key;
      },
      async putPrivate(folder, data, contentType) {
        const key = `${safeFolder(folder)}/${safeName(contentType)}`; // what the database keeps; stored under private/
        await s3.send(new PutObjectCommand({ Bucket, Key: privateKey(key), Body: data, ContentType: contentType }));
        return key;
      },
      async getPrivate(key) {
        const r = await s3.send(new GetObjectCommand({ Bucket, Key: privateKey(key) }));
        const data = Buffer.from(await r.Body!.transformToByteArray());
        return { data, contentType: r.ContentType || TYPE_BY_EXT[key.split('.').pop() ?? ''] || 'application/octet-stream' };
      },
      async deletePrivate(key) { await s3.send(new DeleteObjectCommand({ Bucket, Key: privateKey(key) })); },
    };
  }
  if (cfg.SUPABASE_URL && cfg.SUPABASE_SERVICE_ROLE_KEY) {
    const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    return {
      async upload(folder, _f, data, contentType) {
        const key = `${folder}/${safeName(contentType)}`;
        const { error } = await sb.storage.from(cfg.SUPABASE_BUCKET).upload(key, data, { contentType, upsert: false });
        if (error) throw new Error(`Storage upload failed: ${error.message}`);
        return sb.storage.from(cfg.SUPABASE_BUCKET).getPublicUrl(key).data.publicUrl;
      },
      async putPrivate(folder, data, contentType) {
        const key = `${safeFolder(folder)}/${safeName(contentType)}`;
        const { error } = await sb.storage.from(cfg.SUPABASE_PRIVATE_BUCKET).upload(key, data, { contentType, upsert: false });
        if (error) throw new Error(`Private upload failed: ${error.message}`);
        return key;
      },
      async getPrivate(key) {
        const { data, error } = await sb.storage.from(cfg.SUPABASE_PRIVATE_BUCKET).download(key);
        if (error || !data) throw new Error(`Private download failed: ${error?.message ?? 'not found'}`);
        return { data: Buffer.from(await data.arrayBuffer()), contentType: data.type || TYPE_BY_EXT[key.split('.').pop() ?? ''] || 'application/octet-stream' };
      },
      async deletePrivate(key) { await sb.storage.from(cfg.SUPABASE_PRIVATE_BUCKET).remove([key]); },
    };
  }
  return {
    async upload(folder, _f, data, contentType) {
      const name = safeName(contentType);
      const dir = path.join(uploadDir, folder.replace(/[^a-zA-Z0-9_-]/g, ''));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), data);
      return `${cfg.PUBLIC_API_URL}/uploads/${path.basename(dir)}/${name}`;
    },
    async putPrivate(folder, data, contentType) {
      const key = `${safeFolder(folder)}/${safeName(contentType)}`;
      const full = path.join(privateDir, key);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data);
      return key;
    },
    async getPrivate(key) {
      const full = path.join(privateDir, safeFolder(path.dirname(key)), path.basename(key));
      if (!full.startsWith(privateDir)) throw new Error('Invalid key');
      return { data: fs.readFileSync(full), contentType: TYPE_BY_EXT[path.extname(full).slice(1)] ?? 'application/octet-stream' };
    },
    async deletePrivate(key) {
      const full = path.join(privateDir, safeFolder(path.dirname(key)), path.basename(key));
      if (full.startsWith(privateDir)) fs.rmSync(full, { force: true });
    },
  };
}
