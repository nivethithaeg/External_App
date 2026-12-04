-- How far ahead a court takes bookings is its own advance booking days (set by its owner, or from JusGo), 60 when it has none; the admin
-- portal no longer sets a limit for every court.
DELETE FROM platform_settings WHERE key = 'max_advance_booking_days';

-- the advance booking days a court's JusGo weekly blocks were last made for: when the court's changes, they are made again at once
ALTER TABLE jusgo_weekly_blocks ADD COLUMN IF NOT EXISTS ahead_days integer;
