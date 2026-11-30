-- Verified device playback facts for advertiser / admin analytics.
-- Additive only: does not drop or rewrite existing CMS or campaign rows.
-- Apply after campaign_device_assignments and CMS queue/history migrations.

CREATE TABLE IF NOT EXISTS campaign_playback_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_item_id uuid NOT NULL REFERENCES cms_ad_queue (id) ON DELETE CASCADE,
  campaign_id text NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  assignment_id uuid REFERENCES campaign_device_assignments (id) ON DELETE SET NULL,
  admin_device_pk text,
  device_id text,
  vehicle_no text,
  cms_vehicle_id uuid REFERENCES cms_vehicles (id) ON DELETE SET NULL,
  screen_id uuid REFERENCES cms_screens (id) ON DELETE SET NULL,
  history_id uuid REFERENCES cms_playback_history (id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  duration_sec integer CHECK (duration_sec IS NULL OR duration_sec >= 0),
  outcome text NOT NULL
    CHECK (outcome IN ('playing', 'completed', 'failed', 'interrupted')),
  source text NOT NULL DEFAULT 'cms_queue'
    CHECK (source IN ('cms_queue', 'cms_history', 'reconcile')),
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaign_playback_facts_queue_unique UNIQUE (queue_item_id)
);

CREATE INDEX IF NOT EXISTS campaign_playback_facts_campaign_idx
  ON campaign_playback_facts (campaign_id, started_at DESC);
CREATE INDEX IF NOT EXISTS campaign_playback_facts_outcome_idx
  ON campaign_playback_facts (outcome, started_at DESC);
CREATE INDEX IF NOT EXISTS campaign_playback_facts_device_idx
  ON campaign_playback_facts (device_id, started_at DESC);

-- Soft uniqueness for history rows that carry a queue item (ignore legacy nulls).
CREATE UNIQUE INDEX IF NOT EXISTS cms_playback_history_queue_item_uidx
  ON cms_playback_history (queue_item_id)
  WHERE queue_item_id IS NOT NULL;

ALTER TABLE campaign_playback_facts ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE campaign_playback_facts IS
  'Idempotent verified device playback facts. One row per CMS queue item that actually started. Queued-only ads are never stored here. Not audience impressions.';
