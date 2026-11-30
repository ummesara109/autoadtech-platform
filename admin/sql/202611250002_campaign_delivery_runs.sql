-- Scheduler execution lock + audit log for GET /api/campaign-delivery/run.
-- Additive only. Prevents overlapping serverless cron executions from double-allocating.

CREATE TABLE IF NOT EXISTS campaign_delivery_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL
    CHECK (status IN ('running', 'completed', 'failed', 'skipped')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  locked_until timestamptz NOT NULL,
  summary jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS campaign_delivery_runs_lock_idx
  ON campaign_delivery_runs (status, locked_until DESC);

CREATE INDEX IF NOT EXISTS campaign_delivery_runs_started_idx
  ON campaign_delivery_runs (started_at DESC);

ALTER TABLE campaign_delivery_runs ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE campaign_delivery_runs IS
  'Campaign delivery cron executions. A running row with locked_until in the future blocks overlapping workers.';
