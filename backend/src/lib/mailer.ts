import nodemailer from 'nodemailer';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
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
  // Amazon SES with AWS keys: send through the SES HTTPS API (port 443). Hosts such as Railway's trial and Hobby plans block outbound
  // SMTP ports, where an SMTP connection only hangs; the API works everywhere. The SMTP settings still name the sender and the region.
  const ses = cfg.SMTP_HOST.match(/^email-smtp\.([a-z0-9-]+)\.amazonaws\.com$/);
  if (ses && cfg.AWS_ACCESS_KEY_ID && cfg.AWS_SECRET_ACCESS_KEY) {
    const client = new SESv2Client({ region: ses[1], credentials: { accessKeyId: cfg.AWS_ACCESS_KEY_ID, secretAccessKey: cfg.AWS_SECRET_ACCESS_KEY } });
    return {
      appUrl, brand,
      async send(to, subject, html) {
        try {
          await client.send(new SendEmailCommand({ FromEmailAddress: cfg.SMTP_FROM, Destination: { ToAddresses: [to] },
            Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Html: { Data: html, Charset: 'UTF-8' } } } } }), { abortSignal: AbortSignal.timeout(15000) });
        } catch (e) { console.error('[mailer] failed to send', subject, e); }
      },
    };
  }
  const t = nodemailer.createTransport({
    host: cfg.SMTP_HOST, port: cfg.SMTP_PORT, secure: cfg.SMTP_PORT === 465,
    auth: cfg.SMTP_USER ? { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS } : undefined,
    // give up quickly when the port is blocked or the server does not answer, so the request that sends the mail is not held up
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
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
