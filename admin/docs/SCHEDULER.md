# Campaign delivery scheduler

The Admin app already exposes:

```http
GET /api/campaign-delivery/run
Authorization: Bearer <CRON_SECRET>
```

This endpoint runs the existing `campaign-delivery` workflow: CMS queue reconciliation, playback aggregation, Scheduled→Active / expiry→Completed, failed assignment retries, and CMS cancel for expired windows (Asia/Kolkata).

## Environment variables (Admin server only)

| Variable | Purpose |
|----------|---------|
| `CRON_SECRET` | Shared bearer secret for the scheduler (long random string) |
| `CMS_QUEUE_API_URL` | CMS API base ending in `/api` |
| `CMS_INTERNAL_KEY` | Same key configured on CMS |
| `SUPABASE_URL` | Shared project URL |
| `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY` | Server-side only |

Never put `CRON_SECRET` in `VITE_*` or frontend code.

## Database migration

Apply once in Supabase SQL editor:

`admin/sql/202611250002_campaign_delivery_runs.sql`

This table provides overlapping-run protection for serverless instances.

## Option A — External cron (works on Vercel Hobby)

1. Deploy Admin and set `CRON_SECRET` in the host environment.
2. Create a cron job (cron-job.org, GitHub Actions, Railway cron, etc.) every **5 minutes**:
   - URL: `https://<your-admin-host>/api/campaign-delivery/run`
   - Method: `GET`
   - Header: `Authorization: Bearer <CRON_SECRET>`
3. Confirm responses return JSON with `executionId` and `status`.

### Local helper

```bash
cd admin
CRON_SECRET=dev-secret ADMIN_URL=http://127.0.0.1:3000 node scripts/run-campaign-delivery-cron.mjs --once
```

Omit `--once` to loop every five minutes locally.

## Option B — Vercel Cron (Pro plan)

Hobby plans reject `crons` in `vercel.json`. On **Pro**:

1. Merge `vercel.cron.pro.example.json` into `vercel.json` (path `/api/campaign-delivery/run`, schedule `*/5 * * * *`).
2. Set `CRON_SECRET` in the Vercel project.
3. Redeploy.
4. Vercel sends `Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET` is set (configure per Vercel docs for your account).

If your Vercel version only injects `x-vercel-cron`, keep an external bearer cron instead — this codebase authenticates with `Authorization: Bearer <CRON_SECRET>` only.

## Verify

1. Trigger once with curl:

```bash
curl -sS -H "Authorization: Bearer $CRON_SECRET" \
  "$ADMIN_URL/api/campaign-delivery/run"
```

2. Expect fields such as `campaignsChecked`, `campaignsActivated`, `campaignsExpired`, `successfulAssignments`, `errors`.
3. Wrong/missing secret → `401` or `503`.
4. Create a Scheduled campaign whose IST window is live → next run should enqueue / activate when devices are assigned.
5. After end time → assignments cancel, targets release, status moves to Completed when lifecycle rules apply.
6. Check Admin server logs for `campaign-delivery-cron` JSON lines.
7. Inspect `campaign_delivery_runs` in Supabase for execution history.

## Safety guarantees

- Overlapping runs: second caller gets `status: "skipped"` while a lock is held.
- Rejected / completed / failed campaigns are not re-queued.
- Temporary CMS failures retry with exponential backoff (max 8 attempts).
- Playback upsert is idempotent on `queue_item_id`.
