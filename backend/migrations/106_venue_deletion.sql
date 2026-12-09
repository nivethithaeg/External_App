-- Deleting a venue needs admin approval, as for a playing area (081). The venue is never removed from the database: its playing areas,
-- bookings and payments stay. pending: the owner asked; it is hidden from customers and closed for booking. deleted: approved; it stays
-- closed and is gone from the owner's lists. status_before_delete: the status to go back to when the request is cancelled or turned down.
ALTER TABLE venues
  ADD COLUMN IF NOT EXISTS deletion_status       text CHECK (deletion_status IN ('pending','deleted')),
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_reason       text,
  ADD COLUMN IF NOT EXISTS deletion_note         text,   -- the admin's reason when a request is turned down
  ADD COLUMN IF NOT EXISTS deleted_at            timestamptz,
  ADD COLUMN IF NOT EXISTS status_before_delete  text;
