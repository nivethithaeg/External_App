/**
 * The PlaynX email design, used for every email the platform sends (players, venue owners and admins):
 * a sports photo across the top with the logo, a shield, a centred two-line heading for what the email is about, a greeting,
 * the message, a details box with an icon over each item, one button, a "Your Sports, Your Game!" row of sports,
 * and a navy footer with the website, support email and phone, Privacy Policy and Terms of Service.
 * Email clients ignore most modern CSS, so this is table-based with inline styles and solid colour fallbacks.
 * Every picture is loaded from the website (APP_URL/email/..., the files in frontend/public/email), not attached:
 * attached pictures show inside the design but many mail apps also list them under the email as separate files.
 * Pictures used by earlier versions of the design stay in that folder so emails already sent still show them.
 */

export type EmailRole = 'customer' | 'owner' | 'admin' | 'staff' | undefined;
export interface EmailBrand {
  /** a support address shown as "Contact us at ..."; without it the Help Centre is linked */
  supportEmail?: string;
  /** a support phone number shown next to it */
  supportPhone?: string;
}
export interface EmailInput extends EmailBrand {
  appUrl: string;
  /** the notification type (booking_confirmed, refund, payout, admin_...); picks the banner heading and the wording */
  type?: string;
  title: string;
  /** the message as plain text (escaped here) */
  text?: string;
  /** extra trusted HTML placed under the message (for example a verification code box) */
  html?: string;
  name?: string;
  role?: EmailRole;
  /** label / value pairs shown in the details box: turf name, date, time and booking ID */
  details?: [string, string][];
  detailsTitle?: string;
  /** a note under the details box, such as what was paid now and what is due at the venue */
  detailsNote?: string;
  cta?: { label: string; url: string } | null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const FONT = "'Poppins','Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const NAVY = '#101B5C', PURPLE = '#5B14D6', INK = '#11152F', MUTED = '#5E6278', LINE = '#E2D9F7', BG = '#F9F8FD';
const BANNER_NAVY = '#070F4B'; // the colour the banner photo fades into on its left edge

/** banner heading (two lines, the second in purple) and the line under it */
const BANNERS: Record<string, [string, string, string]> = {
  booking_confirmed: ['Your Turf Booking', 'is Confirmed!', 'Get ready to play!'],
  booking_cancelled: ['Your Turf Booking', 'was Cancelled', 'Any refund due to you is on its way.'],
  booking_rescheduled: ['Your Turf Booking', 'has a New Time', 'Here are the updated details.'],
  booking_reminder: ['Game Time', 'is Coming Up!', 'See you on the field.'],
  refund: ['Your Refund', 'is on its Way', 'We will keep you posted until it reaches you.'],
  wallet: ['Your Wallet', 'was Updated', 'Use your balance on your next booking.'],
  owner_new_booking: ['New Booking', 'for Your Venue!', 'A player just booked a slot.'],
  owner_booking_rescheduled: ['A Booking', 'has a New Time', 'Your calendar is already updated.'],
  payout: ['Your Payout', 'is on its Way', 'Your share for completed games.'],
  venue_status: ['Venue', 'Update', 'Here is the latest on your venue.'],
  area_status: ['Playing Area', 'Update', 'Here is the latest on your playing area.'],
  owner_verification: ['Your Account', 'Update', 'Here is where things stand.'],
  application: ['Your Application', 'Update', 'Here is where things stand.'],
  bank: ['Bank Details', 'Update', 'About your payout account.'],
  bank_account: ['Bank Details', 'Update', 'About your payout account.'],
  support: ['Support', 'Update', 'We have an update on your ticket.'],
  security: ['Security', 'Alert', 'Something changed on your account.'],
  announcement: ['News from', 'PlaynX', 'Play • Experience • Repeat'],
  otp: ['Your Verification', 'Code', 'Use it within 10 minutes.'],
};
const bannerFor = (type: string | undefined, title: string): [string, string, string] =>
  (type && BANNERS[type]) || (type?.startsWith('admin_') ? ['Admin', 'Alert', title] : [title, '', 'Play • Experience • Repeat']);

/** the opening line under "Hi name," when it differs from the notification text */
const OPENING: Record<string, string> = { booking_confirmed: 'Your turf booking has been successfully confirmed.' };

const SPORTS = ['Football', 'Cricket', 'Badminton', 'Tennis', 'Basketball', 'Volleyball', 'Hockey', 'Swimming'];

/** the icon over an item in the details box, picked from its label */
function detailIcon(label: string) {
  if (/date|day/i.test(label)) return 'detail-calendar.png';
  if (/time|slot/i.test(label)) return 'detail-clock.png';
  if (/device|browser/i.test(label)) return 'detail-device.png';
  if (/\bid\b|ref|code|number/i.test(label)) return 'detail-ticket.png';
  if (/turf|venue|area|ground|court|place|location/i.test(label)) return 'detail-pin.png';
  return null;
}

/** why this person got the email, shown at the bottom */
function reason(type: string | undefined, role: EmailRole) {
  if (type === 'otp') return 'You received this email because this address was used to sign up or sign in on PlaynX.';
  if (role === 'admin') return 'You received this email because you are a PlaynX admin.';
  if (role === 'owner' || role === 'staff') return 'You received this email because you run a venue on PlaynX.';
  if (type?.startsWith('booking') || type === 'refund') return 'You received this email because you booked a turf with PlaynX.';
  return 'You received this email because you have a PlaynX account.';
}

export function renderEmail(e: EmailInput): string {
  const app = e.appUrl.replace(/\/+$/, '');
  const img = (file: string) => `${app}/email/${file}`; // a picture of the design, served by the website
  const site = app.replace(/^https?:\/\//, '');
  const [h1, h2, sub] = bannerFor(e.type, e.title);
  const settings = e.role === 'owner' ? '/owner/notifications' : e.role === 'admin' ? '/admin/notifications' : '/settings';
  const canUnsubscribe = e.type !== 'otp' && e.type !== 'security';
  const opening = (e.type && OPENING[e.type]) || e.text || '';
  const LIGHT = '#C9B2FF'; // purple that reads on the navy footer
  const SOFT = '#F3EEFE';

  const details = e.details?.length ? `
  <tr><td style="padding:18px 40px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${SOFT};border-radius:20px">
      ${e.detailsTitle ? `<tr><td align="center" style="padding:18px 18px 0;font:700 17px ${FONT};color:${NAVY}">${esc(e.detailsTitle)}</td></tr>` : ''}
      <tr><td style="padding:20px 10px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          ${e.details.map(([k, v], i) => { const icon = detailIcon(k); return `<td align="center" valign="top" width="${Math.floor(100 / e.details!.length)}%" style="padding:2px 10px;${i ? `border-left:1px solid ${LINE};` : ''}">
            ${icon ? `<img src="${img(icon)}" width="40" height="40" alt="" style="display:block;margin:0 auto 10px;border:0">` : ''}
            <div style="font:700 15px ${FONT};color:${INK}">${esc(k)}</div>
            <div style="font:400 14px/1.4 ${FONT};color:${INK};padding-top:4px">${esc(v)}</div></td>`; }).join('')}
        </tr></table>
      </td></tr>
    </table>
  </td></tr>` : '';

  const note = e.detailsNote ? `
  <tr><td align="center" style="padding:20px 46px 0;font:400 15px/1.6 ${FONT};color:${INK};text-align:center">${esc(e.detailsNote)}</td></tr>` : '';

  const cta = e.cta ? `
  <tr><td align="center" style="padding:26px 24px 6px">
    <a href="${esc(e.cta.url)}" style="display:inline-block;background:${PURPLE};background-image:linear-gradient(90deg,#4B12C2,#6A1BE0);color:#ffffff;text-decoration:none;font:600 18px ${FONT};padding:15px 60px;border-radius:999px">${esc(e.cta.label)} &nbsp;&rarr;</a>
  </td></tr>` : '';

  const sports = SPORTS.map((n) => `
      <td align="center" valign="top" width="12.5%" style="padding:4px 2px">
        <img src="${img(`sport-${n.toLowerCase()}.png`)}" width="56" height="56" alt="" style="display:block;margin:0 auto;border:0">
        <div style="font:500 12px ${FONT};color:${INK};padding-top:6px">${n}</div></td>`).join('');

  const contact = (icon: string, inner: string) => `<td valign="middle" style="padding:0 14px 0 0;white-space:nowrap"><img src="${img(icon)}" width="18" height="18" alt="" style="display:inline-block;vertical-align:middle;border:0">&nbsp;<span style="vertical-align:middle;font:400 13px ${FONT};color:#ffffff">${inner}</span></td>`;
  const contacts = [
    contact('foot-web.png', `<a href="${app}/" style="color:#ffffff;text-decoration:none">${esc(site)}</a>`),
    e.supportEmail ? contact('foot-mail.png', `<a href="mailto:${esc(e.supportEmail)}" style="color:#ffffff;text-decoration:none">${esc(e.supportEmail)}</a>`) : '',
    e.supportPhone ? contact('foot-phone.png', `<a href="tel:${esc(e.supportPhone.replace(/[^\d+]/g, ''))}" style="color:#ffffff;text-decoration:none">${esc(e.supportPhone)}</a>`) : '',
  ].join('');
  const help = e.supportEmail ? '' : `<div style="font:400 13px ${FONT};color:#ffffff;padding-top:10px">Need help? Visit our <a href="${app}/help" style="color:${LIGHT};font-weight:700;text-decoration:none">Help Centre</a></div>`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(e.title)}</title></head>
<body style="margin:0;padding:0;background:${BG}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG}"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="660" cellpadding="0" cellspacing="0" style="width:100%;max-width:660px;background:#ffffff;border-radius:24px;overflow:hidden;box-shadow:0 12px 40px -18px rgba(91,20,214,.35)">

  <tr><td style="padding:0;line-height:0;font-size:0;border-radius:24px 24px 0 0;overflow:hidden">
    <a href="${app}/" style="text-decoration:none"><img src="${img('playnx-hero.jpg')}" width="660" alt="PlaynX" style="display:block;width:100%;max-width:660px;height:auto;border:0;border-radius:24px 24px 0 0;background:${BANNER_NAVY};font:800 28px ${FONT};color:#ffffff"></a>
  </td></tr>

  <tr><td align="center" style="padding:0 24px">
    <img src="${img('icon-shield-lock.png')}" width="158" alt="" style="display:block;margin:0 auto;width:158px;height:auto;border:0">
  </td></tr>
  <tr><td align="center" style="padding:10px 24px 0">
    <div style="font:800 34px/1.2 ${FONT};color:${NAVY}">${esc(h1)}</div>
    ${h2 ? `<div style="font:800 34px/1.2 ${FONT};color:${PURPLE}">${esc(h2)}</div>` : ''}
    <div style="font:400 16px ${FONT};color:${MUTED};padding-top:10px">${esc(sub)}</div>
  </td></tr>

  <tr><td align="center" style="padding:20px 30px 0;font:400 17px ${FONT};color:${INK}">Hi ${esc(e.name?.trim() ? e.name.trim().split(/\s+/)[0] : 'there')} &#128075;,</td></tr>
  <tr><td align="center" style="padding:6px 40px 4px;font:400 16px/1.6 ${FONT};color:${INK};text-align:center">
    ${esc(opening).replace(/\n/g, '<br>')}${e.type === 'booking_confirmed' ? ` <b style="color:${PURPLE}">Enjoy your game!</b>` : ''}
    ${e.html ?? ''}
  </td></tr>
  ${details}
  ${note}
  ${cta}

  <tr><td style="padding:28px 22px 30px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${SOFT};border-radius:22px">
      <tr><td align="center" style="padding:18px 12px 8px;font:700 18px ${FONT};color:${NAVY}"><span style="color:#7B3BFF">&mdash;</span>&nbsp; Your Sports, Your Game! &nbsp;<span style="color:#7B3BFF">&mdash;</span></td></tr>
      <tr><td style="padding:6px 6px 18px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${sports}</tr></table>
      </td></tr>
    </table>
  </td></tr>

  <tr><td style="height:6px;font-size:0;line-height:0;background:${PURPLE};background-image:linear-gradient(90deg,#4B12C2,#A100FF)">&nbsp;</td></tr>
  <tr><td style="background:${NAVY};background-image:linear-gradient(110deg,${NAVY} 62%,#2A1494 90%,#5B14D6 100%);border-radius:0 0 24px 24px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td valign="middle" width="34%" style="padding:24px 16px 20px 26px">
        <a href="${app}/" style="text-decoration:none"><img src="${img('playnx-logo-light.png')}" width="170" alt="PlaynX" style="display:block;width:170px;height:auto;border:0;font:800 24px ${FONT};color:#ffffff"></a>
        <div style="font:400 12px/1.5 ${FONT};color:#D6D9EE;padding-top:8px">Book sports venues. Play anytime, anywhere.</div>
      </td>
      <td valign="middle" style="padding:24px 22px 20px 20px;border-left:1px solid rgba(255,255,255,.2)">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>${contacts}</tr></table>
        ${help}
        <div style="font:400 13px ${FONT};padding-top:14px"><a href="${app}/privacy" style="color:#ffffff;text-decoration:none">Privacy Policy</a> <span style="color:#A100FF">&nbsp;•&nbsp;</span> <a href="${app}/terms" style="color:#ffffff;text-decoration:none">Terms of Service</a></div>
      </td>
    </tr>
    <tr><td colspan="2" align="center" style="padding:10px 24px 20px;border-top:1px solid rgba(255,255,255,.12);font:400 12px/1.8 ${FONT};color:#B9BDD6">
      ${reason(e.type, e.role)}${canUnsubscribe ? `<br><a href="${app}${settings}" style="color:${LIGHT}">Unsubscribe</a>` : ''}
    </td></tr></table>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
}
