-- JusGo -> PlaynX comes back (JusGo Partner API R20, R5): a venue linked with JusGo follows every change made in JusGo.
-- Bookings and blocked times made in JusGo close the same slot here (as PlaynX blocks), and courts added in JusGo are added here, as in 086 and 087.

-- each booking, blocked time or busy time from JusGo that closes a PlaynX slot, by JusGo's id
CREATE TABLE IF NOT EXISTS jusgo_slot_blocks (
  jusgo_booking_id text PRIMARY KEY,
  booking_id       uuid NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_slot_blocks ENABLE ROW LEVEL SECURITY;

-- a court created in JusGo and added on PlaynX: which PlaynX playing area it is, before JusGo pairs it with our id
CREATE TABLE IF NOT EXISTS jusgo_area_links (
  jusgo_court_id text PRIMARY KEY,
  area_id        uuid NOT NULL UNIQUE REFERENCES playing_areas(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_area_links ENABLE ROW LEVEL SECURITY;

-- a rename again says whether JusGo or PlaynX made it (as in 090; the JusGo code marks its transaction with playnx.change_source = 'jusgo')
ALTER TABLE name_changes ADD COLUMN IF NOT EXISTS changed_from text NOT NULL DEFAULT 'playnx' CHECK (changed_from IN ('jusgo', 'playnx'));
CREATE OR REPLACE FUNCTION record_name_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE src text := COALESCE(NULLIF(current_setting('playnx.change_source', true), ''), 'playnx');
BEGIN
  IF TG_TABLE_NAME = 'venues' THEN
    INSERT INTO name_changes (entity, venue_id, venue_name, old_name, new_name, changed_from)
      VALUES ('venue', NEW.id, NEW.name, OLD.name, NEW.name, src);
  ELSE
    INSERT INTO name_changes (entity, venue_id, venue_name, area_id, old_name, new_name, changed_from)
      VALUES ('playing_area', NEW.venue_id, (SELECT name FROM venues WHERE id = NEW.venue_id), NEW.id, OLD.name, NEW.name, src);
  END IF;
  RETURN NULL;
END $$;
