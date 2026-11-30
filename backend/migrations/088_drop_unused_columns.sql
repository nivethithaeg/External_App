-- Columns and tables that nothing in PlaynX reads any more. A full backup of the database was taken before this ran.

ALTER TABLE payments DROP COLUMN IF EXISTS covers_all;
ALTER TABLE owner_customers DROP COLUMN IF EXISTS hidden_at;
ALTER TABLE staff_permission_catalog DROP COLUMN IF EXISTS is_staff_admin;
ALTER TABLE staff_permissions DROP COLUMN IF EXISTS granted_at;          -- same as created_at
ALTER TABLE webhook_events DROP COLUMN IF EXISTS received_at;
ALTER TABLE jusgo_webhook_deliveries DROP COLUMN IF EXISTS received_at;
ALTER TABLE owner_profile_change_requests
  DROP COLUMN IF EXISTS document_bucket, DROP COLUMN IF EXISTS document_path, DROP COLUMN IF EXISTS document_name,
  DROP COLUMN IF EXISTS document_mime, DROP COLUMN IF EXISTS document_size;

-- owner_onboarding.account_details was a copy of other columns that its trigger kept filled; the trigger keeps its other jobs.
CREATE OR REPLACE FUNCTION owner_onboarding_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
    IF NEW.status IN ('approved', 'rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN NEW.reviewed_at := now(); END IF;
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE owner_onboarding DROP COLUMN IF EXISTS account_details;

-- booking_events was written on every booking status change but never shown anywhere.
DROP TRIGGER IF EXISTS bookings_record_events ON bookings;
DROP FUNCTION IF EXISTS booking_events_record();
DROP TABLE IF EXISTS booking_events;
