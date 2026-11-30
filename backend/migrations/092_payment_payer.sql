-- A booking's payment is made by its customer. Payments were saved without payer_id (it was only set for split shares), so payer_name stayed
-- empty. Fill it from the booking; the name_fill trigger on payer_id then fills payer_name.
UPDATE payments p SET payer_id = b.customer_id
  FROM bookings b
 WHERE b.id = p.booking_id AND p.payer_id IS NULL AND b.customer_id IS NOT NULL;
