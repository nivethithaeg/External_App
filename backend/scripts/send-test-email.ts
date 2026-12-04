// Sends a sample booking-confirmation email in the current PlaynX design, to check how it looks in a real inbox.
// Usage (from backend/):  TEST_EMAIL_TO=you@example.com npx tsx scripts/send-test-email.ts
import 'dotenv/config';
import { loadConfig } from '../src/config.js';
import { createMailer } from '../src/lib/mailer.js';
import { renderEmail } from '../src/lib/emailTemplate.js';
const to = process.env.TEST_EMAIL_TO;
if (!to) { console.error('Set TEST_EMAIL_TO to the address to send the test email to.'); process.exit(1); }
const m = createMailer(loadConfig(process.env as any));
const html = renderEmail({ appUrl: 'https://playnx.in', ...m.brand, type: 'booking_confirmed', title: 'Booking confirmed', name: 'Priya Sharma', role: 'customer',
  details: [['Turf Name', 'Green Arena (Turf 1)'], ['Date', '21 Nov 2026 (Sat)'], ['Time', '05:00 PM – 06:00 PM'], ['Booking ID', 'PX-AB12CDE']],
  detailsNote: 'Booking total ₹1,200. Paid online ₹300 (advance), ₹900 to pay at the venue.', cta: { label: 'View My Booking', url: 'https://playnx.in/bookings' } });
await m.send(to, '[Test] PlaynX email design', html);
console.log('Test email sent to', to);
