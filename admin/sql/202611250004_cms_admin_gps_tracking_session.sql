-- Additive: tracking session id for Zomato/Swiggy-style route history grouping.
-- Admin Supabase only. Non-destructive. Do not truncate.

ALTER TABLE cms_admin_vehicle_gps
  ADD COLUMN IF NOT EXISTS tracking_session_id text;

ALTER TABLE cms_admin_vehicle_gps
  ADD COLUMN IF NOT EXISTS location_source text;

COMMENT ON COLUMN cms_admin_vehicle_gps.tracking_session_id IS
  'UUID for one continuous tracking run (OTP start → stop). Used to avoid joining unrelated routes.';

COMMENT ON COLUMN cms_admin_vehicle_gps.location_source IS
  'Client tag such as android_fgs or browser. Ingest source remains device_gps.';

ALTER TABLE cms_admin_vehicle_gps_history
  ADD COLUMN IF NOT EXISTS tracking_session_id text;

ALTER TABLE cms_admin_vehicle_gps_history
  ADD COLUMN IF NOT EXISTS location_source text;

CREATE INDEX IF NOT EXISTS cms_admin_vehicle_gps_history_session_time_idx
  ON cms_admin_vehicle_gps_history (tracking_session_id, recorded_at ASC)
  WHERE tracking_session_id IS NOT NULL;

COMMENT ON COLUMN cms_admin_vehicle_gps_history.tracking_session_id IS
  'Groups append-only GPS samples into a single travelled-route session.';
