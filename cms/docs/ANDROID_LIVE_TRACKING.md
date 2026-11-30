# Zomato/Swiggy-style Live Vehicle Tracking (Android + Admin)

> **Canonical native FGS doc:** [NATIVE_FOREGROUND_GPS.md](./NATIVE_FOREGROUND_GPS.md)  
> Kotlin foreground service + EncryptedSharedPreferences session handoff (v0.2).

## Existing architecture (reused)

| Layer | What already existed |
|-------|----------------------|
| CMS PWA GPS | `frontend/src/lib/silentGps.ts` — `watchPosition` + interval posts after OTP |
| Native bridge | Capacitor app `com.niyoads.autodisplay` + plugin `plugins/niyoads-silent-gps` |
| Android FGS | `LocationForegroundService` — fused location + persistent notification |
| Nest ingest | `POST /api/location` (session Bearer) → Admin `POST /api/cms/gps` (`CMS_GPS_INGEST_KEY`) |
| Admin store | `cms_admin_vehicle_gps` + `cms_admin_vehicle_gps_history` |
| Admin Live | Leaflet auto markers, heading rotation, `animateMarkerTo`, route polyline, 1s poll |

**Important:** A normal browser/PWA **cannot** guarantee GPS after the tab is swiped away. Continuous background tracking requires the **Capacitor Android app** (foreground location service).

## What this upgrade adds

- Durable **offline GPS queue** on Android (`GpsOfflineQueue`) + browser `localStorage` buffer
- **`trackingSessionId`** end-to-end so routes are not joined across trips
- Notification **Stop tracking** action
- Optional **ACCESS_BACKGROUND_LOCATION** request (Allow all the time)
- Admin Live: Moving / Stationary / Stale / GPS unavailable, follow-camera toggle, session + route point details
- Display UI **Stop tracking** (explicit consent to end)
- Additive SQL: `admin/sql/202611250004_cms_admin_gps_tracking_session.sql`

## Permissions (Android)

1. `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION` — required  
2. `ACCESS_BACKGROUND_LOCATION` — requested after fine (Android 10+); improves lock-screen continuity; not all OEMs honour it equally  
3. `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_LOCATION` — required for FGS  
4. `POST_NOTIFICATIONS` — Android 13+  
5. `RECEIVE_BOOT_COMPLETED` — restart FGS after reboot **only if** a prior signed-in tracking session was saved  

Tracking starts **only after OTP login** and location consent. Logout / Stop tracking clears the session token from the service.

**Never** ship Supabase service-role keys in the Android app. The app only holds the CMS Nest session bearer and posts to Nest.

## Build & install

From `cms/`:

```bash
# 1. Point the native app at your Nest API (LAN IP or HTTPS)
#    frontend/.env or CI env:
#    VITE_NATIVE_API_URL=http://192.168.x.x:4100

npm run build:android
npm run android:open
```

In Android Studio: Run on a **physical device**. Emulators are not valid proof for background GPS.

Apply Admin SQL (Supabase SQL editor):

1. `admin/sql/202611250003_cms_admin_gps_heading_history.sql` (if not already)  
2. `admin/sql/202611250004_cms_admin_gps_tracking_session.sql`

Restart Admin after pulling code so `cms-gps.js` loads session fields.

## How PWA + native integrate

1. Operator OTP → Nest session saved in WebView  
2. Display mounts → `startSilentGps` → `NiyoAdsSilentGps.start` (token, API base, deviceId, sessionId)  
3. Android FGS collects fused GPS, posts to Nest `/api/location`  
4. Nest validates session vehicle and forwards to Admin ingest  
5. Admin Live polls `/api/live` (~1s), animates markers, grows session route  
6. Stop tracking / logout → FGS stops, Admin marks `tracking_active=false`

Web/PWA without the APK still works **while the page is open**; it does **not** claim closed-app tracking.

## Manufacturer / battery limits

Xiaomi, Oppo, Vivo, Realme, Huawei often kill background services unless the user:

- Disables battery optimisation for Auto AdTech Display  
- Allows auto-start / “run in background”  
- Keeps the location notification visible  

Android may still pause updates in Doze. Treat OEM restrictions as a remaining limitation; verify on the exact driver phone models.

## Real-device test matrix (must be filled on hardware)

Do **not** mark scenarios Pass without a physical Android device.

| Scenario | GPS collecting? | Saved? | Supabase/Admin? | Marker moves? | Route grows? | History kept? |
|----------|-----------------|--------|-----------------|---------------|--------------|---------------|
| A. CMS open/visible | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ |
| B. Minimised / other app | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ |
| C. Screen locked | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ |
| D. App swiped away | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ |
| E. Offline then restore | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ | _untested_ |

Also drive a short safe route and confirm the polyline matches the real path (no simulated GPS).

## Remaining limitations

- Browser-only CMS: no reliable tracking after tab close  
- Aggressive OEM battery managers may still stop FGS  
- Admin uses polling (not Supabase Realtime subscription) — ~1s lag is intentional and stable  
- History session filtering needs migration `202611250004` applied; older points without session ids use a 30‑minute gap heuristic  
