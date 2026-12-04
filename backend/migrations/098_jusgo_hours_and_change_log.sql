-- JusGo hours as its Partner API describes them: a venue's weekly hours, a court's own weekly hours (an empty list means the court uses
-- its venue's), and a court's slot settings start_time / end_time (slots are offered only between them). Kept as JusGo sent them, so a
-- court's hours on PlaynX (playing_area_hours) can be worked out again whenever any of the three changes.
CREATE TABLE IF NOT EXISTS jusgo_hours (
  id              uuid PRIMARY KEY,           -- a PlaynX venue id or playing area id
  kind            text NOT NULL CHECK (kind IN ('venue', 'area')),
  operating_hours jsonb,                      -- JusGo's operating_hours list; NULL: never sent
  slot_start      time,                       -- slot_configuration.start_time (areas only); NULL: no limit
  slot_end        time,                       -- slot_configuration.end_time (areas only); NULL: no limit
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_hours ENABLE ROW LEVEL SECURITY;

-- every change JusGo sends (webhook or GET /v1/changes), kept 7 days, so what arrived can be checked when something does not show
CREATE TABLE IF NOT EXISTS jusgo_change_log (
  id          bigserial PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now(),
  source      text NOT NULL CHECK (source IN ('webhook', 'poll')),
  type        text,
  body        jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS jusgo_change_log_received ON jusgo_change_log (received_at);
ALTER TABLE jusgo_change_log ENABLE ROW LEVEL SECURITY;
