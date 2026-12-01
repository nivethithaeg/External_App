-- bookings.qr_token: a random code made for every booking for a QR check-in that was never built. Nothing reads it;
-- check-in uses the booking reference. Dropped together with the code that filled it.
ALTER TABLE bookings DROP COLUMN IF EXISTS qr_token;
