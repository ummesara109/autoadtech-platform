# Phase 8 — Admin live map (Flutter GPS)

No WebSocket/Centrifugo was added. The existing Admin **1s HTTP poll** of `GET /api/live` is sufficient for Flutter GPS cadence (~5s).

## Data path (already in production architecture)

```
Flutter Android FGS / iOS Core Location
  → POST /api/location  (Bearer trk.*)
  → Nest LocationService → cms_vehicle_location
  → AdminGpsClient → POST /api/cms/gps  (x-cms-ingest-key)
  → cms_admin_vehicle_gps
  → Admin Live Monitoring polls GET /api/live every 1s
  → Leaflet markers animate (~1.2s) without manual refresh
```

`source` stays `device_gps`. Platform detail is in `locationSource`:

| locationSource | Meaning |
|----------------|---------|
| `android_fgs` | Flutter Android foreground service |
| `ios_core_location` | Flutter iOS Core Location |
| `browser` | CMS PWA browser geolocation |
| `native_tracking` | Tracking-token upload without client tag |

Admin UI labels these in the vehicle detail panel and map tooltip.

## What Admin already does

- Auto-updates markers without page refresh
- Smooth marker animation between fixes
- Vehicle registration (auto number)
- Last updated + speed + heading
- Multiple vehicles simultaneously
- Live / Stale / Offline from freshness (`CMS_GPS_ONLINE_MS`, default 90s)
- Recovers after Admin network blips (next poll)
- Fetches latest known location when Live view opens

GPS updates do **not** mark a device “online” for ad-player heartbeat — statuses stay separate.

## Env required (server)

| Variable | Where |
|----------|--------|
| `ADMIN_GPS_URL` | Nest |
| `CMS_GPS_INGEST_KEY` | Nest + Admin |
| `CMS_GPS_ONLINE_MS` | Admin (optional, default 90000) |

## Real-device verification checklist

Do not mark Pass unless performed on hardware with Nest + Admin running.

1. Start Flutter tracking (Enable & Start Tracking)
2. Open Admin → Live Monitoring
3. Confirm vehicle appears with Live badge and correct auto number
4. Move the phone — marker moves without manual refresh
5. Detail panel shows Location source = Flutter Android or Flutter iOS
6. Minimize Flutter / lock screen — Admin keeps updating (OS permitting)
7. Disconnect phone network — buffer; reconnect — Admin receives buffered points with original timestamps
8. Stop Vehicle Tracking — Admin goes Stale then Offline; no new fixes

## Scalability note

Designed toward large fleets; **do not claim 10,000 simultaneous trackers** until load-tested. Polling is Admin-side; upload rate limiting remains Nest throttles (`120/min` per client on `/api/location`).
