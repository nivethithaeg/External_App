import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default(''),
  DATABASE_SSL: z.string().default('false'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  APP_URL: z.string().default(''), // the website address used in email links and images; defaults to the first CORS origin
  SUPPORT_EMAIL: z.string().default('playnx.official@gmail.com'), // shown in emails as "Need help? Contact us at ..."
  SUPPORT_PHONE: z.string().default('+91 90958 21333'), // shown in emails next to the support email
  PUBLIC_API_URL: z.string().default('http://localhost:4000'),
  SUPABASE_URL: z.string().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().default(''),
  SUPABASE_BUCKET: z.string().default('turf-media'),
  SUPABASE_PRIVATE_BUCKET: z.string().default('turf-private'),
  // Amazon S3 (used instead of Supabase Storage when S3_BUCKET is set): photos under media/ (public by bucket policy), documents under private/
  S3_BUCKET: z.string().default(''),
  AWS_REGION: z.string().default('ap-south-1'),
  AWS_ACCESS_KEY_ID: z.string().default(''),
  AWS_SECRET_ACCESS_KEY: z.string().default(''),
  REQUIRE_PHONE_VERIFICATION: z.string().default('false'),
  // A playing area needs a geo-tagged photo (GPS position inside the photo) before its venue can be sent for approval, and the photo must be taken within this distance of the venue.
  REQUIRE_AREA_GEOTAG: z.string().default('false'),
  GEOTAG_MAX_METERS: z.coerce.number().int().min(50).max(5000).default(500),
  // Photos of a playing area must be live: taken with the in-app camera, together with the phone's live location. The server checks the
  // location against the venue and signs a proof tied to that exact photo; the proof is good for this many minutes.
  REQUIRE_LIVE_AREA_PHOTOS: z.string().default('false'),
  // JusGo's Add venue form needs a geo-tagged video recorded at the venue before it can be sent for approval. 'false' skips the check (development without a phone).
  REQUIRE_VENUE_GEO_VIDEO: z.string().default('true'),
  // A new playing area is created together with a live photo of it, or not at all. 'false' lets one be created without (tests, development without a camera).
  REQUIRE_NEW_AREA_PHOTO: z.string().default('true'),
  LIVE_PROOF_MAX_MINUTES: z.coerce.number().int().min(1).max(240).default(60),
  LIVE_MAX_ACCURACY_METERS: z.coerce.number().int().min(10).max(2000).default(150),
  // Looks up the street address of a live photo's location. Empty turns it off. Only the latitude and longitude are sent.
  GEOCODE_URL: z.string().default('https://nominatim.openstreetmap.org/reverse'),
  RAZORPAY_KEY_ID: z.string().default(''),
  RAZORPAY_KEY_SECRET: z.string().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
  SENTRY_DSN: z.string().default(''), // optional: send server errors to Sentry
  ERROR_WEBHOOK_URL: z.string().default(''), // optional: post server errors to a Slack/Discord/Teams webhook
  // test payouts: with no RazorpayX account, money ready for an owner is marked paid automatically as a TEST (no real transfer). Never in production.
  PAYOUTS_TEST_MODE: z.enum(['true', 'false']).default('false'),
  ADMIN_MFA: z.enum(['true', 'false']).default('true'), // admins sign in with password + an authenticator app code
  JUSGO_API_URL: z.string().default('https://api.jusgo.in/functions/v1/partner-api'),
  JUSGO_API_KEY: z.string().default(''), // <client_id>.<secret> (jsg_live_ / jsg_test_); backend only; venues, changes and bookings
  JUSGO_SIGNIN_API_KEY: z.string().trim().default(''), // JusGo's separate key for "I'm already registered in JusGo" sign-up; JUSGO_API_KEY is used when empty
  JUSGO_WEBHOOK_SECRET: z.string().default(''), // whsec_... from JusGo → API Setup → Webhook
  DATA_ENCRYPTION_KEY: z.string().default(''), // encrypts private documents and imported profiles; falls back to JWT_SECRET. Back it up: lost key = unreadable files
  MFA_ENCRYPTION_KEY: z.string().default(''), // encrypts authenticator secrets; falls back to JWT_SECRET (set this before going live so rotating JWT_SECRET does not reset 2FA)
  RAZORPAYX_ACCOUNT_NUMBER: z.string().default(''), // the business current account that payouts are sent from; empty = payouts stay manual
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  SMTP_FROM: z.string().default('PlaynX <no-reply@localhost>'),
  FIREBASE_SERVICE_ACCOUNT_JSON: z.string().default(''),
  SMS_WEBHOOK_URL: z.string().default(''),
  SMS_WEBHOOK_TOKEN: z.string().default(''),
  GOOGLE_CLIENT_ID: z.string().default(''),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // JUSGO_API_BASE_URL is accepted as another name for JUSGO_API_URL
  if (!env.JUSGO_API_URL && env.JUSGO_API_BASE_URL) env = { ...env, JUSGO_API_URL: env.JUSGO_API_BASE_URL };
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${msg}`);
  }
  return parsed.data;
}
