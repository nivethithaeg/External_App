-- The rest of JusGo's Partner API: PlaynX bookings held, confirmed and cancelled on JusGo by its API; the venue owner told in JusGo that a
-- change was saved; a change that could not be saved tried again; and what JusGo says about PlaynX's own bookings.

-- each PlaynX booking sent to JusGo by the API. No foreign key: a booking deleted outright must still be cancelled on JusGo.
CREATE TABLE IF NOT EXISTS jusgo_sent_bookings (
  booking_id       uuid PRIMARY KEY,
  request_id       uuid NOT NULL,             -- saved before the call; a retry sends the same one, so JusGo never makes a second booking
  jusgo_booking_id text,
  jusgo_court_id   text NOT NULL,
  area_id          uuid NOT NULL,
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL,
  state            text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'held', 'confirmed', 'closed', 'off')), -- off: not sent by the API (the booking feed carries it)
  retire_id        text,                      -- the JusGo booking of the old time, still to be cancelled (a moved booking is cancelled and made again)
  old_ids          text[] NOT NULL DEFAULT '{}',
  attempts         int NOT NULL DEFAULT 0,
  next_try_at      timestamptz NOT NULL DEFAULT now(),
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jusgo_sent_bookings_due ON jusgo_sent_bookings (next_try_at);
CREATE INDEX IF NOT EXISTS jusgo_sent_bookings_jusgo ON jusgo_sent_bookings (jusgo_booking_id);
CREATE INDEX IF NOT EXISTS jusgo_sent_bookings_area ON jusgo_sent_bookings (area_id, starts_at);
ALTER TABLE jusgo_sent_bookings ENABLE ROW LEVEL SECURITY;

-- answers waiting to go to POST /v1/changes/applied
CREATE TABLE IF NOT EXISTS jusgo_applied_queue (
  event_id    text PRIMARY KEY,
  status      text NOT NULL CHECK (status IN ('applied', 'failed')),
  message     text,
  attempts    int NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_applied_queue ENABLE ROW LEVEL SECURITY;

-- changes from JusGo that could not be saved, tried again with a growing wait
CREATE TABLE IF NOT EXISTS jusgo_failed_changes (
  event_id    text PRIMARY KEY,
  change      jsonb NOT NULL,
  attempts    int NOT NULL DEFAULT 1,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_failed_changes ENABLE ROW LEVEL SECURITY;

-- what the venue owner changed on JusGo on a PlaynX booking (customer, price, payment, played / no-show)
CREATE TABLE IF NOT EXISTS jusgo_booking_details (
  booking_id       uuid PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  jusgo_booking_id text,
  customer_name    text,
  customer_mobile  text,
  customer_city    text,
  total_price      numeric(12,2),
  payment          jsonb,
  status           text,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE jusgo_booking_details ENABLE ROW LEVEL SECURITY;

-- small facts to remember between restarts (when changes were last read, the catalog last sent)
CREATE TABLE IF NOT EXISTS jusgo_state (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE jusgo_state ENABLE ROW LEVEL SECURITY;

-- special days as JusGo sent them, for a venue and for a court: the two count together, the court's first
ALTER TABLE jusgo_hours ADD COLUMN IF NOT EXISTS hour_exceptions jsonb;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS contact_name text;
ALTER TABLE playing_areas ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE playing_areas ADD COLUMN IF NOT EXISTS buffer_minutes int;
