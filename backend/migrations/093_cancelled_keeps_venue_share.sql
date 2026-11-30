-- A cancelled booking's money that was not refunded now goes to the venue, less PlaynX's commission, and is paid out like a played
-- booking's share (escrow.ts). owner_amount and commission_amount of a cancelled booking are set from what was kept when it is cancelled;
-- this sets them for the bookings cancelled before: what was paid online and captured, less what was refunded. Walk-ins are left alone.
UPDATE bookings b SET
    owner_amount      = round(k.kept - round(k.kept * COALESCE(b.commission_rate, 0) / 100, 2), 2),
    commission_amount = round(k.kept * COALESCE(b.commission_rate, 0) / 100, 2)
  FROM (
    SELECT x.id, GREATEST(0,
             COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.booking_id = x.id AND p.razorpay_payment_id IS NOT NULL
                                                             AND p.status IN ('captured', 'partially_refunded', 'refunded')), 0)
           - COALESCE((SELECT sum(r.amount) FROM refunds r WHERE r.booking_id = x.id AND r.status <> 'failed'), 0)) AS kept
      FROM bookings x
     WHERE x.status = 'cancelled' AND x.source <> 'offline'
  ) k
 WHERE b.id = k.id;
