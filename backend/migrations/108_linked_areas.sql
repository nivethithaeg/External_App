-- Turf linking: a big playing area made of smaller ones on the same ground (Big Turf = Turf 1 + Turf 2).
-- A part names its big area in parent_area_id. Only two levels: a big area is never a part, and a part is in one big area only.
ALTER TABLE playing_areas ADD COLUMN IF NOT EXISTS parent_area_id uuid REFERENCES playing_areas(id) ON DELETE SET NULL;
ALTER TABLE playing_areas ADD COLUMN IF NOT EXISTS closed_by_part boolean NOT NULL DEFAULT false; -- the big area was closed because a part closed
ALTER TABLE playing_areas DROP CONSTRAINT IF EXISTS parent_not_self;
ALTER TABLE playing_areas ADD CONSTRAINT parent_not_self CHECK (parent_area_id IS NULL OR parent_area_id <> id);
CREATE INDEX IF NOT EXISTS playing_areas_parent_idx ON playing_areas (parent_area_id) WHERE parent_area_id IS NOT NULL;

-- Every pair of areas that share ground: a part with its big area, both ways. Two parts of one big area do not clash.
CREATE OR REPLACE VIEW area_links AS
  SELECT id AS area_id, parent_area_id AS linked_id FROM playing_areas WHERE parent_area_id IS NOT NULL
  UNION ALL
  SELECT parent_area_id, id FROM playing_areas WHERE parent_area_id IS NOT NULL;

-- The links must keep the rules: same venue, two levels.
CREATE OR REPLACE FUNCTION playing_areas_check_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p playing_areas%ROWTYPE;
BEGIN
  IF NEW.parent_area_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO p FROM playing_areas WHERE id = NEW.parent_area_id;
  IF p.venue_id <> NEW.venue_id THEN RAISE EXCEPTION 'A part must be in the same venue as its big area' USING ERRCODE = 'check_violation'; END IF;
  IF p.parent_area_id IS NOT NULL THEN RAISE EXCEPTION 'A big area cannot be a part of another big area' USING ERRCODE = 'check_violation'; END IF;
  IF EXISTS (SELECT 1 FROM playing_areas c WHERE c.parent_area_id = NEW.id) THEN RAISE EXCEPTION 'A big area cannot be a part of another big area' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS playing_areas_check_link ON playing_areas;
CREATE TRIGGER playing_areas_check_link BEFORE INSERT OR UPDATE OF parent_area_id ON playing_areas FOR EACH ROW EXECUTE FUNCTION playing_areas_check_link();

-- Closing a part closes its big area (part of it is missing); when every part is open again, a big area closed that way opens again.
-- A big area closed by hand stays closed. Closing the big area leaves its parts open.
CREATE OR REPLACE FUNCTION playing_areas_part_closing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_area_id IS NULL OR NEW.is_active IS NOT DISTINCT FROM OLD.is_active THEN RETURN NEW; END IF;
  IF NOT NEW.is_active THEN
    UPDATE playing_areas SET is_active = false, closed_by_part = true WHERE id = NEW.parent_area_id AND is_active;
  ELSE
    UPDATE playing_areas SET is_active = true, closed_by_part = false
     WHERE id = NEW.parent_area_id AND closed_by_part AND deletion_status IS NULL
       AND NOT EXISTS (SELECT 1 FROM playing_areas c WHERE c.parent_area_id = NEW.parent_area_id AND NOT c.is_active);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS playing_areas_part_closing ON playing_areas;
CREATE TRIGGER playing_areas_part_closing AFTER UPDATE OF is_active ON playing_areas FOR EACH ROW EXECUTE FUNCTION playing_areas_part_closing();

-- No booking or block may overlap one on a linked area (the EXCLUDE constraint covers the same area).
-- The error is an exclusion violation, as for the same area, so every caller already answers it as "slot taken".
CREATE OR REPLACE FUNCTION bookings_check_linked() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE other text; root uuid;
BEGIN
  IF NEW.status NOT IN ('pending','confirmed','completed','blocked') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('pending','confirmed','completed','blocked') AND OLD.during = NEW.during AND OLD.area_id = NEW.area_id THEN RETURN NEW; END IF;
  SELECT COALESCE(parent_area_id, id) INTO root FROM playing_areas WHERE id = NEW.area_id;
  IF NOT EXISTS (SELECT 1 FROM area_links WHERE area_id = NEW.area_id) THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('area-group:' || root::text)); -- one booking at a time on the same ground
  SELECT a.name INTO other FROM bookings b JOIN playing_areas a ON a.id = b.area_id
   WHERE b.area_id IN (SELECT linked_id FROM area_links WHERE area_id = NEW.area_id) AND b.id <> NEW.id
     AND b.status IN ('pending','confirmed','completed','blocked') AND b.during && NEW.during LIMIT 1;
  IF other IS NOT NULL THEN RAISE EXCEPTION 'Booked on %', other USING ERRCODE = 'exclusion_violation'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bookings_check_linked ON bookings;
CREATE TRIGGER bookings_check_linked BEFORE INSERT OR UPDATE OF status, during, area_id ON bookings FOR EACH ROW EXECUTE FUNCTION bookings_check_linked();

-- A customer's hold on a slot also holds it on the linked areas.
CREATE OR REPLACE FUNCTION slot_locks_check_linked() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE other text; root uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM area_links WHERE area_id = NEW.area_id) THEN RETURN NEW; END IF;
  SELECT COALESCE(parent_area_id, id) INTO root FROM playing_areas WHERE id = NEW.area_id;
  PERFORM pg_advisory_xact_lock(hashtext('area-group:' || root::text));
  SELECT a.name INTO other FROM (
      SELECT area_id FROM bookings WHERE status IN ('pending','confirmed','completed','blocked') AND during && NEW.during
        AND area_id IN (SELECT linked_id FROM area_links WHERE area_id = NEW.area_id)
      UNION ALL
      SELECT area_id FROM slot_locks WHERE during && NEW.during AND id <> NEW.id   -- run-out holds are cleared before a new one is made
        AND area_id IN (SELECT linked_id FROM area_links WHERE area_id = NEW.area_id)
    ) x JOIN playing_areas a ON a.id = x.area_id LIMIT 1;
  IF other IS NOT NULL THEN RAISE EXCEPTION 'Booked on %', other USING ERRCODE = 'exclusion_violation'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS slot_locks_check_linked ON slot_locks;
CREATE TRIGGER slot_locks_check_linked BEFORE INSERT OR UPDATE OF during, area_id ON slot_locks FOR EACH ROW EXECUTE FUNCTION slot_locks_check_linked();
