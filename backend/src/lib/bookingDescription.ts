export const rupees = (n: number) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const r2 = (n: number) => Math.round(n * 100) / 100;

/** The price and what came off it, as JusGo shows it on a booking: ['Price ₹800', 'Coupon PLAY10 -₹80', 'Total ₹720']. Only the total when nothing came off. */
export function priceParts(b: any): string[] {
  const total = Number(b.total ?? 0), atVenue = Number(b.payment_discount ?? 0);
  const subtotal = Number(b.subtotal ?? total), venueOff = Number(b.venue_discount ?? 0), coupon = r2(Number(b.discount ?? 0) - venueOff);
  const parts: string[] = [];
  if (venueOff > 0 || coupon > 0 || atVenue > 0) parts.push(`Price ${rupees(subtotal)}`);
  if (venueOff > 0) parts.push(`Venue discount -${rupees(venueOff)}`);
  if (coupon > 0) parts.push(`Coupon${b.coupon_code ? ` ${b.coupon_code}` : ''} -${rupees(coupon)}`);
  if (atVenue > 0) parts.push(`Discount at the venue -${rupees(atVenue)}`);
  parts.push(`Total ${rupees(r2(total - atVenue))}`);
  return parts;
}
