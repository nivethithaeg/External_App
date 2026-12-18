-- A playing area's day may run past midnight: a closing time at or before the opening time is on the next day (open 6 PM, close 2 AM),
-- so a game can be booked from 11 PM to 1 AM. Only the same opening and closing time is refused (24:00 is midnight at the end of the day).
ALTER TABLE playing_area_hours DROP CONSTRAINT IF EXISTS open_before_close;
ALTER TABLE playing_area_hours ADD CONSTRAINT open_not_close CHECK (close_time <> open_time);
