-- Additive: heading on live GPS + append-only travel history for Admin Live routes.
-- Admin Supabase only. Non-destructive. Do not truncate.

ALTER TABLE cms_admin_vehicle_gps
  ADD COLUMN IF NOT EXISTS heading_deg double precision;

COMMENT ON COLUMN cms_admin_vehicle_gps.heading_deg IS
  'GPS course over ground in degrees (0–360). Null when unavailable.';

CREATE TABLE IF NOT EXISTS cms_admin_vehicle_gps_history (
  id bigserial PRIMARY KEY,
  auto_number_norm text NOT NULL,
  admin_vehicle_id text,
  admin_device_id text,
  device_id text,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  accuracy_m double precision,
  speed_kmh double precision,
  heading_deg double precision,
  recorded_at timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'device_gps'
    CHECK (source = 'device_gps'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cms_admin_vehicle_gps_history_auto_time_idx
  ON cms_admin_vehicle_gps_history (auto_number_norm, recorded_at DESC);

CREATE INDEX IF NOT EXISTS cms_admin_vehicle_gps_history_vehicle_time_idx
  ON cms_admin_vehicle_gps_history (admin_vehicle_id, recorded_at DESC)
  WHERE admin_vehicle_id IS NOT NULL;

COMMENT ON TABLE cms_admin_vehicle_gps_history IS
  'Append-only GPS samples for travelled-route polylines. Display interpolation is separate.';
