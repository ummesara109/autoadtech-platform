-- Additive: ingest ordering metadata for CMS → Admin GPS.
-- Admin Supabase only. Non-destructive. Do not truncate.
-- Fixes: "Could not find the 'last_ingest_at' column of 'cms_admin_vehicle_gps'"

ALTER TABLE cms_admin_vehicle_gps
  ADD COLUMN IF NOT EXISTS last_ingest_at timestamptz;

ALTER TABLE cms_admin_vehicle_gps
  ADD COLUMN IF NOT EXISTS stream_seq bigint;

COMMENT ON COLUMN cms_admin_vehicle_gps.last_ingest_at IS
  'Server-observed ingest time (or Nest lastUpdated). Used to reject stale out-of-order posts.';

COMMENT ON COLUMN cms_admin_vehicle_gps.stream_seq IS
  'Optional monotonic sequence from Nest/Flutter for out-of-order GPS protection.';
