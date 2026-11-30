-- Next to every id that points to a user, venue, playing area, sport or facility, the table now also shows that thing's name, so a row reads
-- on its own (jusgo_area_links: area_id + area_name). The database keeps the names right by itself:
--   name_fill   (on the table with the id)  fills the name when a row is added or its id changes
--   name_spread (on users, venues, ...)     a rename is copied into every table that shows that name
-- Column names: playing area -> area_name; venue_id -> venue_name, customer_id -> customer_name; created_by -> created_by_name.
-- users give full_name; the others give name.

CREATE OR REPLACE FUNCTION name_fill() RETURNS trigger LANGUAGE plpgsql AS $$
-- arguments: id column, name column, table the id points to, that table's name column, its id type
DECLARE ref_id text := to_jsonb(NEW) ->> TG_ARGV[0]; nm text;
BEGIN
  IF ref_id IS NOT NULL THEN
    EXECUTE format('SELECT %I FROM %I WHERE id = $1::%s', TG_ARGV[3], TG_ARGV[2], TG_ARGV[4]) INTO nm USING ref_id;
  END IF;
  RETURN jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[1], nm));
END $$;

CREATE OR REPLACE FUNCTION name_spread() RETURNS trigger LANGUAGE plpgsql AS $$
-- arguments: this table's name column, then 'table:id column:name column' for every table that shows the name
DECLARE nm text := to_jsonb(NEW) ->> TG_ARGV[0]; p text[];
BEGIN
  IF nm IS NOT DISTINCT FROM (to_jsonb(OLD) ->> TG_ARGV[0]) THEN RETURN NULL; END IF;
  FOR i IN 1 .. TG_NARGS - 1 LOOP
    p := string_to_array(TG_ARGV[i], ':');
    EXECUTE format('UPDATE %I SET %I = $1 WHERE %I = $2', p[1], p[3], p[2]) USING nm, NEW.id;
  END LOOP;
  RETURN NULL;
END $$;

-- A booking whose only change is a copied name has not changed for JusGo, so it is not sent again.
CREATE OR REPLACE FUNCTION bookings_touch_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE names text[] := ARRAY['customer_name', 'venue_name', 'area_name', 'sport_name', 'checked_in_by_name', 'deleted_by_name'];
BEGIN
  IF (to_jsonb(NEW) - names) IS DISTINCT FROM (to_jsonb(OLD) - names) THEN NEW.sync_updated_at := now(); END IF;
  RETURN NEW;
END $$;

-- Same for owner_onboarding.updated_at: a renamed owner or reviewer is not a change to the application.
CREATE OR REPLACE FUNCTION owner_onboarding_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE names text[] := ARRAY['owner_name', 'reviewed_by_name'];
BEGIN
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - names) IS DISTINCT FROM (to_jsonb(OLD) - names) THEN
    NEW.updated_at := now();
    IF NEW.status IN ('approved', 'rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN NEW.reviewed_at := now(); END IF;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE l record;
BEGIN
  CREATE TEMP TABLE name_links ON COMMIT DROP AS
    WITH links AS (
      SELECT cl.relname::text AS tbl, a.attname::text AS id_col, rt.relname::text AS ref
        FROM pg_constraint k
        JOIN pg_class cl ON cl.oid = k.conrelid
        JOIN pg_class rt ON rt.oid = k.confrelid
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
       WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1 AND cl.relnamespace = 'public'::regnamespace
         AND rt.relname IN ('users', 'venues', 'playing_areas', 'sports', 'facilities')
      UNION SELECT 'booking_sync_removed', 'venue_id', 'venues'        -- no foreign key: the booking may be gone
      UNION SELECT 'booking_sync_removed', 'area_id', 'playing_areas'
    )
    SELECT tbl, id_col, ref,
           CASE WHEN ref = 'playing_areas' THEN 'area_name'
                WHEN id_col LIKE '%\_id' THEN regexp_replace(id_col, '_id$', '_name')
                ELSE id_col || '_name' END AS name_col,
           CASE ref WHEN 'users' THEN 'full_name' ELSE 'name' END AS ref_col,
           CASE WHEN ref IN ('sports', 'facilities') THEN 'integer' ELSE 'uuid' END AS id_type
      FROM links;

  FOR l IN SELECT * FROM name_links ORDER BY tbl, id_col LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS %I text', l.tbl, l.name_col);
    EXECUTE format('UPDATE %I t SET %I = r.%I FROM %I r WHERE r.id = t.%I AND t.%I IS DISTINCT FROM r.%I',
                   l.tbl, l.name_col, l.ref_col, l.ref, l.id_col, l.name_col, l.ref_col);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', l.name_col || '_fill', l.tbl);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF %I ON %I FOR EACH ROW EXECUTE FUNCTION name_fill(%L, %L, %L, %L, %L)',
                   l.name_col || '_fill', l.id_col, l.tbl, l.id_col, l.name_col, l.ref, l.ref_col, l.id_type);
  END LOOP;

  FOR l IN SELECT ref, min(ref_col) AS ref_col, string_agg(quote_literal(tbl || ':' || id_col || ':' || name_col), ', ' ORDER BY tbl, id_col) AS args
             FROM name_links GROUP BY ref LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS names_spread ON %I', l.ref);
    EXECUTE format('CREATE TRIGGER names_spread AFTER UPDATE OF %I ON %I FOR EACH ROW EXECUTE FUNCTION name_spread(%L, %s)',
                   l.ref_col, l.ref, l.ref_col, l.args);
  END LOOP;
END $$;
