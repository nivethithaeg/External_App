-- A venue shared from JusGo without PlaynX's id (JusGo did not pair it): PlaynX pairs it with its venue of the same name and keeps the pair
-- here, so JusGo's changes reach it even after a rename. A venue JusGo pairs itself (with our id) needs no row.
CREATE TABLE IF NOT EXISTS jusgo_venue_links (
  jusgo_venue_id text PRIMARY KEY,
  venue_id       uuid NOT NULL UNIQUE REFERENCES venues(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_venue_links ENABLE ROW LEVEL SECURITY;
