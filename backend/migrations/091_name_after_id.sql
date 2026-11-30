-- Every name column added in 089 sits right after its id column (area_id, area_name, ...) instead of at the end of the table.
-- Postgres cannot move a column, so each such table is rebuilt in the new order with everything that hangs off it: its keys, checks and
-- foreign keys, indexes, triggers, row security, owned sequences, views that read it, and the other tables' foreign keys that point to it.
-- The data is copied over unchanged (row counts are checked). A table already in this order is left alone.

CREATE OR REPLACE FUNCTION name_after_id(tn text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  t oid := ('public.' || quote_ident(tn))::regclass;
  pairs jsonb := '{}';                 -- id column -> its name column
  names text[] := '{}';
  cur text[]; cols text[] := '{}'; defs text[];   -- old order, new order, new column definitions
  col_list text;
  restore text[] := '{}';              -- statements that put back what hangs off the table, in order
  drops text[] := '{}';
  rec record; n_before bigint; n_after bigint;
BEGIN
  FOR rec IN SELECT string_to_array(encode(tgargs, 'escape'), '\000') AS args FROM pg_trigger WHERE tgrelid = t AND tgname LIKE '%\_fill' LOOP
    pairs := pairs || jsonb_build_object(rec.args[1], rec.args[2]);
    names := names || rec.args[2];
  END LOOP;
  IF cardinality(names) = 0 THEN RETURN; END IF;

  SELECT array_agg(attname::text ORDER BY attnum) INTO cur FROM pg_attribute WHERE attrelid = t AND attnum > 0 AND NOT attisdropped;
  FOR i IN 1 .. cardinality(cur) LOOP
    CONTINUE WHEN cur[i] = ANY (names);
    cols := cols || cur[i];
    IF pairs ? cur[i] THEN cols := cols || (pairs ->> cur[i]); END IF;
  END LOOP;
  IF cols = cur THEN RETURN; END IF;

  SELECT array_agg(format('%I %s%s%s%s', at.attname, format_type(at.atttypid, at.atttypmod),
           CASE WHEN at.attcollation <> 0 AND at.attcollation <> ty.typcollation THEN ' COLLATE ' || at.attcollation::regcollation::text ELSE '' END,
           CASE WHEN ad.adbin IS NOT NULL THEN ' DEFAULT ' || pg_get_expr(ad.adbin, ad.adrelid) ELSE '' END,
           CASE WHEN at.attnotnull THEN ' NOT NULL' ELSE '' END) ORDER BY x.i)
    INTO defs
    FROM unnest(cols) WITH ORDINALITY AS x(c, i)
    JOIN pg_attribute at ON at.attrelid = t AND at.attname = x.c
    JOIN pg_type ty ON ty.oid = at.atttypid
    LEFT JOIN pg_attrdef ad ON ad.adrelid = t AND ad.adnum = at.attnum;
  SELECT string_agg(quote_ident(c), ', ' ORDER BY i) INTO col_list FROM unnest(cols) WITH ORDINALITY AS x(c, i);

  -- written out while the table still has its own name: keys and checks first, then its foreign keys, indexes, triggers
  restore := restore || ARRAY(SELECT format('ALTER TABLE %I ADD CONSTRAINT %I %s', tn, conname, pg_get_constraintdef(oid)) FROM pg_constraint
                               WHERE conrelid = t AND contype IN ('p', 'u', 'x', 'c', 'f')
                               ORDER BY CASE contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'x' THEN 2 WHEN 'c' THEN 3 ELSE 4 END, conname);
  restore := restore || ARRAY(SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i
                               WHERE i.indrelid = t AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = t AND k.conindid = i.indexrelid));
  restore := restore || ARRAY(SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = t AND NOT tgisinternal ORDER BY tgname);
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = t) THEN restore := restore || format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tn); END IF;
  -- sequences that belong to a column (serial ids) would be dropped with the old table
  FOR rec IN SELECT s.oid::regclass::text AS s, at.attname::text AS c FROM pg_depend d
               JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
               JOIN pg_attribute at ON at.attrelid = t AND at.attnum = d.refobjsubid
              WHERE d.refobjid = t AND d.deptype = 'a' LOOP
    drops := drops || format('ALTER SEQUENCE %s OWNED BY NONE', rec.s);
    restore := restore || format('ALTER SEQUENCE %s OWNED BY %I.%I', rec.s, tn, rec.c);
  END LOOP;
  -- views that read the table
  FOR rec IN SELECT DISTINCT v.relname::text AS name, pg_get_viewdef(v.oid) AS def, array_to_string(v.reloptions, ', ') AS opts
               FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class v ON v.oid = rw.ev_class
              WHERE d.refobjid = t AND v.oid <> t LOOP
    drops := drops || format('DROP VIEW %I', rec.name);
    restore := restore || format('CREATE VIEW %I%s AS %s', rec.name, CASE WHEN rec.opts IS NOT NULL THEN ' WITH (' || rec.opts || ')' ELSE '' END, rec.def);
  END LOOP;
  -- other tables' foreign keys that point here
  FOR rec IN SELECT conrelid::regclass::text AS other, conname::text AS name, pg_get_constraintdef(oid) AS def
               FROM pg_constraint WHERE confrelid = t AND conrelid <> t AND contype = 'f' LOOP
    drops := drops || format('ALTER TABLE %s DROP CONSTRAINT %I', rec.other, rec.name);
    restore := restore || format('ALTER TABLE %s ADD CONSTRAINT %I %s', rec.other, rec.name, rec.def);
  END LOOP;

  FOR i IN 1 .. cardinality(drops) LOOP EXECUTE drops[i]; END LOOP;
  EXECUTE format('SELECT count(*) FROM %I', tn) INTO n_before;
  EXECUTE format('ALTER TABLE %I RENAME TO %I', tn, tn || '__old');
  EXECUTE format('CREATE TABLE %I (%s)', tn, array_to_string(defs, ', '));
  EXECUTE format('INSERT INTO %I (%s) SELECT %s FROM %I', tn, col_list, col_list, tn || '__old');
  EXECUTE format('SELECT count(*) FROM %I', tn) INTO n_after;
  IF n_after <> n_before THEN RAISE EXCEPTION 'name_after_id(%): % rows before, % after', tn, n_before, n_after; END IF;
  EXECUTE format('DROP TABLE %I', tn || '__old');
  FOR i IN 1 .. cardinality(restore) LOOP EXECUTE restore[i]; END LOOP;
END $$;

DO $$
DECLARE tables text[] := ARRAY(SELECT DISTINCT c.relname::text FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
                               WHERE g.tgname LIKE '%\_fill' AND c.relnamespace = 'public'::regnamespace ORDER BY 1);
BEGIN
  FOR i IN 1 .. cardinality(tables) LOOP PERFORM name_after_id(tables[i]); END LOOP;
END $$;

DROP FUNCTION name_after_id(text);
