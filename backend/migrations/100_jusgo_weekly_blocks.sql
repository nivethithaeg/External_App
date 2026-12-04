-- A weekly block set in JusGo (playing_area.updated, weekly_blocks) repeats with no end unless valid_until says so, but PlaynX makes its
-- blocks only some days ahead, and JusGo's busy times (availability) do not include blocks. So the last list JusGo sent for each court is
-- kept here, and every day the blocks are made again from it, so they always reach the same number of days ahead.
CREATE TABLE IF NOT EXISTS jusgo_weekly_blocks (
  area_id       uuid PRIMARY KEY REFERENCES playing_areas(id) ON DELETE CASCADE,
  court_key     text NOT NULL,                -- the JusGo court id the blocks were keyed by
  weekly_blocks jsonb NOT NULL,               -- JusGo's weekly_blocks list, as sent
  extended_on   date NOT NULL DEFAULT CURRENT_DATE,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_weekly_blocks ENABLE ROW LEVEL SECURITY;
