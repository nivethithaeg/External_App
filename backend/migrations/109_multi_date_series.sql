-- Multi-date bookings: the same time on several dates the customer picks (not only every week), paid in one go.
-- A series is now either 'weekly' (the same slot every week) or 'dates' (dates picked by the customer); weeks is the number of games in it.
ALTER TABLE booking_series ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'weekly';
ALTER TABLE booking_series DROP CONSTRAINT IF EXISTS booking_series_kind_check;
ALTER TABLE booking_series ADD CONSTRAINT booking_series_kind_check CHECK (kind IN ('weekly', 'dates'));
ALTER TABLE booking_series DROP CONSTRAINT IF EXISTS booking_series_weeks_check;
ALTER TABLE booking_series ADD CONSTRAINT booking_series_weeks_check CHECK (weeks BETWEEN 2 AND 14);
