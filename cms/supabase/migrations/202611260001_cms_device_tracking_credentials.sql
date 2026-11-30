-- Additive: independent device tracking credentials (survive CMS OTP logout).
-- Nest service-role writes. No GPS coordinate tables duplicated.
-- Apply to the CMS Supabase project (same project as cms_vehicles / cms_vehicle_location).

CREATE TABLE IF NOT EXISTS cms_device_tracking_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES cms_vehicles (id) ON DELETE CASCADE,
  auto_number text NOT NULL,
  device_id text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  created_by_operator_id text,
  CONSTRAINT cms_device_tracking_credentials_device_unique UNIQUE (vehicle_id, device_id)
);

CREATE INDEX IF NOT EXISTS cms_device_tracking_credentials_hash_idx
  ON cms_device_tracking_credentials (token_hash)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS cms_device_tracking_credentials_vehicle_idx
  ON cms_device_tracking_credentials (vehicle_id)
  WHERE revoked_at IS NULL;

COMMENT ON TABLE cms_device_tracking_credentials IS
  'Opaque device tracking tokens for native FGS. Independent of CMS OTP sessions.';

ALTER TABLE cms_device_tracking_credentials ENABLE ROW LEVEL SECURITY;

-- Deny PostgREST authenticated/anon clients. Nest uses service_role (bypasses RLS).
DROP POLICY IF EXISTS cms_device_tracking_credentials_deny_all ON cms_device_tracking_credentials;
CREATE POLICY cms_device_tracking_credentials_deny_all
  ON cms_device_tracking_credentials
  FOR ALL TO authenticated
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS cms_device_tracking_credentials_deny_anon ON cms_device_tracking_credentials;
CREATE POLICY cms_device_tracking_credentials_deny_anon
  ON cms_device_tracking_credentials
  FOR ALL TO anon
  USING (false)
  WITH CHECK (false);

GRANT SELECT, INSERT, UPDATE, DELETE ON cms_device_tracking_credentials TO service_role;
