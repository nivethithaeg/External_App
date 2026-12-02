-- The JusGo booking sync is removed: no booking sync key / partner API for JusGo, no JusGo lock on venue edits, no bookings,
-- venue, court or price changes read from JusGo. Its tables and columns go with it.
-- Kept: "I'm already registered in JusGo" sign-up (jusgo_link_signups, jusgo_webhook_deliveries, users.jusgo_user_id,
-- owner_onboarding.jusgo_imported, owner_documents.source).
-- (Tables and pages that only follow JusGo's names or layout, such as venue_owners or the admin pages, stay: they are PlaynX's own.)

-- slots that were closed because they were booked on JusGo
DROP TRIGGER IF EXISTS bookings_record_removed ON bookings;           -- before the delete, or it would be recorded for JusGo again
DELETE FROM bookings WHERE id IN (SELECT booking_id FROM jusgo_slot_blocks);

-- the booking feed JusGo read ("what changed since")
DROP FUNCTION IF EXISTS bookings_record_removed();
DROP TRIGGER IF EXISTS bookings_touch_sync ON bookings;
DROP FUNCTION IF EXISTS bookings_touch_sync();
DROP INDEX IF EXISTS bookings_sync_updated_idx;
ALTER TABLE bookings DROP COLUMN IF EXISTS sync_updated_at;

DROP TABLE IF EXISTS jusgo_slot_blocks;
DROP TABLE IF EXISTS jusgo_area_links;
DROP TABLE IF EXISTS owner_sync_keys;
DROP TABLE IF EXISTS booking_sync_removed;

-- venue and court renames no longer come from JusGo: every rename is made on PlaynX
CREATE OR REPLACE FUNCTION record_name_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'venues' THEN
    INSERT INTO name_changes (entity, venue_id, venue_name, old_name, new_name) VALUES ('venue', NEW.id, NEW.name, OLD.name, NEW.name);
  ELSE
    INSERT INTO name_changes (entity, venue_id, venue_name, area_id, old_name, new_name)
      VALUES ('playing_area', NEW.venue_id, (SELECT name FROM venues WHERE id = NEW.venue_id), NEW.id, OLD.name, NEW.name);
  END IF;
  RETURN NULL;
END $$;
ALTER TABLE name_changes DROP COLUMN IF EXISTS changed_from;

-- names_spread (089) copies a rename into every table that shows the name; take the dropped tables out of its list,
-- or renaming a user, venue or playing area would fail on a table that is gone
DO $$
DECLARE t record; args text[]; keep text[]; i int;
BEGIN
  FOR t IN SELECT c.relname::text AS tbl, a.attname::text AS col, tg.tgargs
             FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
             JOIN pg_attribute a ON a.attrelid = tg.tgrelid AND a.attnum = tg.tgattr[0]
            WHERE tg.tgname = 'names_spread' AND NOT tg.tgisinternal LOOP
    args := string_to_array(encode(t.tgargs, 'escape'), '\000');
    keep := ARRAY[args[1]];
    FOR i IN 2 .. coalesce(array_length(args, 1), 0) LOOP
      IF args[i] <> '' AND to_regclass(format('public.%I', split_part(args[i], ':', 1))) IS NOT NULL THEN keep := keep || args[i]; END IF;
    END LOOP;
    EXECUTE format('DROP TRIGGER names_spread ON %I', t.tbl);
    IF array_length(keep, 1) > 1 THEN
      EXECUTE format('CREATE TRIGGER names_spread AFTER UPDATE OF %I ON %I FOR EACH ROW EXECUTE FUNCTION name_spread(%s)',
                     t.col, t.tbl, (SELECT string_agg(quote_literal(x), ', ') FROM unnest(keep) x));
    END IF;
  END LOOP;
END $$;
