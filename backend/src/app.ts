import fs from 'node:fs';
import net from 'node:net';
import dns from 'node:dns/promises';
import path from 'node:path';
import { ownerStaffRoutes, staffRoutes } from './routes/staff.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import type { Ctx } from './types.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { initMonitor, reportError } from './lib/monitor.js';
import { authRoutes } from './routes/auth.js';
import { jusgoLinkRoutes } from './routes/jusgoLink.js';
import { publicRoutes } from './routes/public.js';
import { accountRoutes } from './routes/customer.js';
import { bookingRoutes } from './routes/bookings.js';
import { customerPortalRoutes } from './routes/customerPortal.js';
import { ownerRoutes } from './routes/owner.js';
import { ownerInsightRoutes } from './routes/ownerInsights.js';
import { ownerApplicationRoutes } from './routes/ownerApplication.js';
import { ownerExtraRoutes, adminExtraRoutes } from './routes/ownerExtras.js';
import { ownerSyncKeyRoutes, partnerSyncRoutes } from './routes/partnerSync.js';
import { jusgoLock, jusgoManagedRoute } from './middleware/jusgoLock.js';
import { adminApplicationRoutes } from './routes/adminApplications.js';
import { adminRoutes } from './routes/admin.js';
import { webhookRoutes } from './routes/webhooks.js';

export function createApp(ctx: Ctx) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  // the website is served from here too: Google sign-in, Razorpay and Maps load their own scripts and popups,
  // so the default script-only-from-self policy and the strict opener policy would break them
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' }, contentSecurityPolicy: false, crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, crossOriginEmbedderPolicy: false }));
  const origins = ctx.cfg.CORS_ORIGINS.split(',').map((s) => s.trim());
  app.use(cors({ origin: origins, credentials: true }));

  initMonitor(ctx.cfg);
  const test = ctx.cfg.NODE_ENV === 'test';
  const general = rateLimit({ windowMs: 15 * 60_000, limit: test ? 100000 : 600, standardHeaders: 'draft-7', legacyHeaders: false });
  const strict = rateLimit({ windowMs: 15 * 60_000, limit: test ? 100000 : 30, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: { code: 'rate_limited', message: 'Too many attempts. Please try again later.' } } });

  // Live pages: after any request that changed something (not a read, not a sign-in), open pages are told to read their data again.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && !req.path.startsWith('/auth/') && req.path !== '/client-errors')
      res.on('finish', () => { if (res.statusCode < 400) ctx.realtime.changed?.(); });
    next();
  });
  // Webhooks need the raw body for HMAC verification, so they are mounted before express.json().
  app.use('/api/webhooks', express.raw({ type: 'application/json', limit: '1mb' }), webhookRoutes(ctx));

  app.use(express.json({ limit: '100kb' }));
  app.use('/api', general);
  // errors from the website itself (a crashed page): forwarded to the same alert channel, size limited and strictly rate limited
  app.post('/api/client-errors', strict, (req, res) => {
    const b = (req.body ?? {}) as { message?: unknown; stack?: unknown; url?: unknown };
    const err = new Error(String(b.message ?? 'Browser error').slice(0, 300)); err.stack = String(b.stack ?? '').slice(0, 3000);
    reportError(err, { source: 'browser', method: 'GET', path: String(b.url ?? '').slice(0, 200) });
    res.status(204).end();
  });
  app.get('/api/health', async (_req, res) => {
    try { await ctx.db.query('SELECT 1'); res.json({ status: 'ok' }); } catch (e: any) {
      // say why, without the address or password: the error, whether the name resolves and whether the port answers at all
      res.status(503).json({ status: 'db_unavailable', reason: `${e?.code ?? ''} ${e?.message ?? ''}`.trim().slice(0, 200), network: await probeDb(ctx.cfg.DATABASE_URL) });
    }
  });

  app.use('/api/auth/login', strict);
  app.use('/api/auth/register', strict);
  app.use('/api/auth/otp', strict);
  app.use('/api/auth/google', strict);
  app.use('/api/auth/mfa', strict);
  app.use('/api/auth/forgot-password', strict);
  app.use('/api/auth/reset-password', strict);
  app.post('/api/auth/jusgo-link', strict); app.post('/api/auth/jusgo-link/:id/otp/verify', strict); app.post('/api/auth/jusgo-link/:id/otp/resend', strict);
  app.use('/api/auth/jusgo-link', jusgoLinkRoutes(ctx));
  app.use('/api/auth', authRoutes(ctx));
  app.use('/api', publicRoutes(ctx));
  app.use('/api/me', accountRoutes(ctx));
  app.use('/api', customerPortalRoutes(ctx));
  app.get('/api/owner/jusgo-managed', ...jusgoManagedRoute(ctx));
  app.get('/api/staff/jusgo-managed', ...jusgoManagedRoute(ctx));
  app.use('/api/owner', jusgoLock(ctx, 'owner')); // venues linked with JusGo: venue, court, slot, price and block changes are made in JusGo only
  app.use('/api/owner', ownerRoutes(ctx));
  app.use('/api/owner', ownerInsightRoutes(ctx));
  app.use('/api/owner', ownerApplicationRoutes(ctx));
  app.use('/api/owner', ownerStaffRoutes(ctx));
  app.use('/api/owner', ownerExtraRoutes(ctx));
  app.use('/api/owner', ownerSyncKeyRoutes(ctx));
  app.use('/api/playnx', partnerSyncRoutes(ctx)); // partner apps (JusGo) read an owner's venues and bookings with that owner's key
  app.use('/api/staff', jusgoLock(ctx, 'staff'));
  app.use('/api/staff', staffRoutes(ctx));
  app.use('/api/admin', adminApplicationRoutes(ctx));
  app.use('/api/admin', adminRoutes(ctx));
  app.use('/api/admin', adminExtraRoutes(ctx));
  app.use('/api', bookingRoutes(ctx));

  if (!ctx.cfg.SUPABASE_URL && !ctx.cfg.S3_BUCKET) {
    // Local development storage only. Production uses S3 (or Supabase Storage) public URLs.
    app.use('/uploads', express.static(path.resolve('uploads'), { setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));
  }
  // The built website (frontend/dist) on every path that is not the API: one address for the site and the API.
  const site = process.env.FRONTEND_DIST ? path.resolve(process.env.FRONTEND_DIST) : path.resolve('web'); // built by npm run build:web
  if (ctx.cfg.NODE_ENV === 'production' && fs.existsSync(path.join(site, 'index.html'))) {
    app.use(express.static(site, { index: false, maxAge: '1h', setHeaders: (res, file) => { if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); } }));
    app.get(/^\/(?!api(\/|$)|socket\.io(\/|$)|uploads\/).*/, (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(site, 'index.html')); });
  }
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

/** Health-check help when the database can't be reached: does the host name resolve, and does its port accept a connection? */
async function probeDb(url: string | undefined) {
  let host = '', port = 5432;
  try { const u = new URL(url ?? ''); host = u.hostname; port = Number(u.port || 5432); } catch { return { error: 'DATABASE_URL is not a valid address' }; }
  let dnsResult: string;
  try { const a = await dns.lookup(host, { all: true }); dnsResult = `ok (${a.map((x) => `IPv${x.family}`).join(', ')})`; } catch (e: any) { return { port, dns: `failed ${e?.code ?? ''}` }; }
  const tcp = await new Promise<string>((resolve) => {
    const started = Date.now();
    const s = net.connect({ host, port });
    const done = (r: string) => { s.destroy(); resolve(r); };
    s.setTimeout(5000, () => done('no answer in 5 s (blocked by a firewall?)'));
    s.once('connect', () => done(`open in ${Date.now() - started} ms`));
    s.once('error', (e: any) => done(`failed ${e?.code ?? e?.message ?? ''}`));
  });
  return { port, dns: dnsResult, tcp };
}
