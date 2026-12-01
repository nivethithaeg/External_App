import nodemailer from 'nodemailer';
import type { Config } from '../config.js';

import { renderEmail, type EmailBrand } from './emailTemplate.js';

export interface Mailer { send(to: string, subject: string, html: string): Promise<void>; /** the website address for links in emails */ appUrl?: string; /** the support address shown in emails */ brand?: EmailBrand }

export const brandOf = (cfg: Config): EmailBrand => ({ supportEmail: cfg.SUPPORT_EMAIL || undefined, supportPhone: cfg.SUPPORT_PHONE || undefined });

export const appUrlOf = (cfg: Pick<Config, 'APP_URL' | 'CORS_ORIGINS'>) => (cfg.APP_URL || cfg.CORS_ORIGINS.split(',')[0] || 'http://localhost:5173').trim().replace(/\/+$/, '');

// The pictures of the email design (logos, banner, icons) are loaded from the website (see emailTemplate.ts), not attached, so mail apps
// do not list them under the email as separate files.

export function createMailer(cfg: Config): Mailer {
  const appUrl = appUrlOf(cfg); const brand = brandOf(cfg);
  if (!cfg.SMTP_HOST) {
    return {
      appUrl, brand,
      async send(to, subject) {
        if (cfg.NODE_ENV === 'production') console.warn('[mailer] SMTP not configured; email skipped:', subject);
        else console.log(`[mailer:dev] to=${to} subject="${subject}"`);
      },
    };
  }
  const t = nodemailer.createTransport({
    host: cfg.SMTP_HOST, port: cfg.SMTP_PORT, secure: cfg.SMTP_PORT === 465,
    auth: cfg.SMTP_USER ? { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS } : undefined,
  });
  return {
    appUrl, brand,
    async send(to, subject, html) {
      try { await t.sendMail({ from: cfg.SMTP_FROM, to, subject, html }); } // no attachments: the pictures load from the website
      catch (e) { console.error('[mailer] failed to send', subject, e); }
    },
  };
}

/** An email in the PlaynX design with a title and a trusted HTML body (see renderEmail for the full options). */
export const emailLayout = (title: string, body: string, appUrl = 'http://localhost:5173') => renderEmail({ appUrl, title, html: body });
