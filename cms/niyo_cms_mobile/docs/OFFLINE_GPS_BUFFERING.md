# Phase 9 — Offline GPS buffering

## Behaviour

While tracking is active and the OS still delivers location updates:

1. GPS fixes are collected with the **original** device `recordedAt`
2. If Nest upload fails (offline / 5xx / timeout), the fix is **queued** on device
3. Queue is **FIFO** and **deduped** (same recordedAt + lat/lng)
4. When connectivity returns, the queue is **flushed in order**
5. UI / notification shows **Network Unavailable** and **Pending Uploads**
6. Buffered data is **not** silently discarded (except oldest-over-cap)

## Storage

| Item | Detail |
|------|--------|
| Location | App-private support directory JSONL file |
| Filename | `niyoads_gps_offline_v1.jsonl` |
| Cap | 2000 points (oldest dropped with status notice) |
| Migration | Legacy SharedPreferences list migrated once |

Coordinates are not invented. Tracking tokens stay in secure storage separately.

## Platform reconnect

| Platform | Flush triggers |
|----------|----------------|
| Android FGS | Connectivity change in task isolate + after successful upload + UI isolate `sendDataToTask(flush)` |
| iOS | `connectivity_plus` listener + after successful upload |

## Status surfaces

- In-app strip: `Network Unavailable · Pending Uploads: N`
- Android notification: `Network unavailable · N pending upload(s)`
- After reconnect flush: pending count decreases; Admin receives original timestamps

## Test E checklist (real device)

1. Start tracking  
2. Disable internet  
3. Move phone (several fixes)  
4. Confirm Pending Uploads > 0  
5. Re-enable internet  
6. Confirm pending → 0 and Admin shows points with original times  
