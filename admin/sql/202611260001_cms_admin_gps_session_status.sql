-- Additive: CMS session status independent of GPS tracking_active.
-- Apply on the Admin Supabase project (same DB as cms_admin_vehicle_gps).
-- Memory/local JSON already store these fields; this persists them across restarts.

ALTER TABLE cms_admin_vehicle_gps
  ADD COLUMN IF NOT EXISTS cms_session_active boolean,
  ADD COLUMN IF NOT EXISTS cms_session_updated_at timestamptz;

COMMENT ON COLUMN cms_admin_vehicle_gps.cms_session_active IS
  'CMS OTP session active; independent of vehicle GPS tracking_active';

COMMENT ON COLUMN cms_admin_vehicle_gps.cms_session_updated_at IS
  'When cms_session_active was last set by Nest session-logout or OTP GPS ingest';
