-- JusGo weekly blocks are now made a year ahead on every court, as JusGo shows them, not only as far as the court takes bookings.
ALTER TABLE jusgo_weekly_blocks DROP COLUMN IF EXISTS ahead_days;
-- made again at the next minute check, so the blocks already there reach a year ahead at once
UPDATE jusgo_weekly_blocks SET extended_on = extended_on - 1;
