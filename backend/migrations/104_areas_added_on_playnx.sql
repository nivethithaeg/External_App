-- An owner linked with JusGo may add a playing area on PlaynX. Until JusGo connects it (jusgo_area_links), its owner sets it up here;
-- from then on it is managed in JusGo like the others.
ALTER TABLE playing_areas ADD COLUMN IF NOT EXISTS added_on_playnx boolean NOT NULL DEFAULT false;
