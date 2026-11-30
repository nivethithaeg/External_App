-- Every rename of a venue or playing area, from JusGo or from PlaynX, with the old and the new name.
-- changed_from: 'jusgo' when JusGo's change was applied here (the JusGo code marks its transaction with playnx.change_source = 'jusgo'),
-- 'playnx' for everything else (owner, admin, approved change requests).
CREATE TABLE IF NOT EXISTS name_changes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity       text NOT NULL CHECK (entity IN ('venue', 'playing_area')),
  venue_id     uuid REFERENCES venues(id) ON DELETE SET NULL,
  venue_name   text,                                   -- the venue's name when this happened
  area_id      uuid REFERENCES playing_areas(id) ON DELETE SET NULL,
  old_name     text,
  new_name     text,
  changed_from text NOT NULL CHECK (changed_from IN ('jusgo', 'playnx')),
  changed_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS name_changes_venue_idx ON name_changes (venue_id, changed_at);
CREATE INDEX IF NOT EXISTS name_changes_area_idx ON name_changes (area_id, changed_at);
ALTER TABLE name_changes ENABLE ROW LEVEL SECURITY;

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

DROP TRIGGER IF EXISTS venues_name_change ON venues;
CREATE TRIGGER venues_name_change AFTER UPDATE OF name ON venues
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION record_name_change();
DROP TRIGGER IF EXISTS playing_areas_name_change ON playing_areas;
CREATE TRIGGER playing_areas_name_change AFTER UPDATE OF name ON playing_areas
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION record_name_change();
